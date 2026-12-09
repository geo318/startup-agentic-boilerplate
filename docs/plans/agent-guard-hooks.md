# Implementation plan — agent guard hooks

Status: implemented on `feat/agent-guard-hooks`. Deviations from the plan:

- `AGENTS.md` is unchanged: it sits at its token budget, and its "run the checks even without a
  completion hook" line is still true. The guard is documented in delivery.md instead.
- Marks are written by `agent-guard.mjs --mark review|security-audit`. It is allowlisted, and it
  refuses a dirty tree, because the gate compares the mark with `HEAD`. The forked
  `/security-audit` ends its report with the command, and the requesting session runs it.
- Found in review and added:
  - the guard and the Stop hook use the payload `cwd`, so worktrees work;
  - the log lives in the common git dir;
  - docs-only branches skip the gate, so the docs-audit routine can open its PR;
  - `gh stack submit` is gated too;
  - piped test runs do not count;
  - the Stop hook caches its last green tree;
  - the `.env` denies cover nested apps.
- `bun audit` has no production-only flag, so in bun projects dev dependencies count too.
- The rendered scripts are formatted to pass Biome in every variant. That also fixed two lean
  formatting issues in the Stop hook that predate this work.

### What we are building

Generated projects get deterministic Claude Code hooks for the rules that are written down but
not enforced today:
- the Stop hook runs lint and typecheck, and checks the session transcript for a passing test
  run after the last code edit;
- a new PreToolUse guard blocks `--no-verify`, secrets in edits, and reads of real `.env` files;
  it asks before a push to the default branch, a force push, or a publish;
- a pre-PR gate requires `/review` (and `/security-audit` when the diff touches risky paths)
  before `gh pr create`.

Lint stops skipped tests, CI audits production dependencies, and the AI docs gain eval rules.
Everything stays in Node, with no new dependency and no new template variable, so `--sync` keeps
working for existing projects. Other agents still rely on git hooks and CI.

Source: our hook and check gaps, plus a hooks tutorial (four guard hooks, one contract, observe
then strict, transcript-verified Stop, eval calibration, human-only release gate).

### Decisions made

- **Test lock:** lint rules only (`noSkippedTests`; `noFocusedTests` already in `recommended`).
  An existing assertion changed alongside its code must be justified in the PR (REVIEW.md
  always-check). No hook prompts, because agents are required to add regression tests.
- **Stop test evidence:** read the transcript (user's choice). Its line format is undocumented,
  but the observed shape is stable:
  - an assistant line holds `message.content[]` items with `type: "tool_use"`, `id`, `name`, and
    `input.command` / `input.file_path`;
  - a user line holds `message.content[]` items with `type: "tool_result"`, `tool_use_id`, and
    `is_error`.

  The check **fails open**: if the transcript is missing or unparseable, it skips the test check
  (pre-push and CI still run). If the format breaks, the fallback is to run `CMD_TEST_CHANGED`
  in Stop.
- **Per-project settings:** constants at the top of `scripts/checks/agent-guard.mjs`, rendered
  from flags and edited in place. No contract JSON.
- **Rollout:** strict by default; `MODE = "observe"` when `ADOPT` (deny becomes log-only; ask
  stays ask). Every decision is logged, so a team can flip to strict after a clean week.
- **Push to the default branch** becomes "ask", not deny: delivery.md allows it once the user
  authorizes, and `conventions.mjs current` exempts the default branch, so P3 is unenforced
  today.
- **Markers live under `git rev-parse --git-path`**, so they work in worktrees and are never
  committed. A review marker is valid only for the `HEAD` it reviewed, which matches the existing
  "re-review after fixes" rule.

### Layer map

| Layer | Responsibility |
| --- | --- |
| `templates/.claude/settings.json` | Registers the Stop and PreToolUse hooks; native `ask`/`deny` rules |
| `templates/scripts/checks/agent-stop.mjs` | Checks before handoff |
| `templates/scripts/checks/agent-guard.mjs` (new) | Per-tool-call decisions, log, `--report` |
| `templates/scripts/checks/deps-audit.mjs` (new) | Lockfile-detected production advisory audit for CI |
| Skills and docs | Write review markers; document what is enforced where |
| `test/` | One rendered-template test file per hook |

### Contracts and failure behaviour

- **Guard input:** `tool_name` plus `tool_input.command` (Bash), `tool_input.file_path`, and
  `content` (Write) or `new_string` (Edit).
- **Guard output:** `hookSpecificOutput.permissionDecision` = `deny` | `ask` plus a reason.
  Anything it cannot parse → allow (exit 0).
- **Stop:** exit 2 with up to 30 lines per failure, as today; it keeps the `stop_hook_active`
  guard. The hook gets an explicit `"timeout": 300` in settings, because lint and typecheck can be
  slow.
- **Log:** one JSONL line per non-allow decision in `.git/agent-guard.log`
  (`{time, rule, decision, mode}`). `agent-guard.mjs --report` prints counts per rule; prune rules
  that have not fired in 60 days.

### Steps

1. **Stop hook: lint, typecheck, test evidence.**
   - `run()` takes a command string with `shell: true` (`CMD_*` values are strings).
   - Add `CMD_LINT` (under `ADOPT` it is already `lint:changed`). Add `CMD_TYPECHECK` when
     `TYPESCRIPT` and not `ADOPT`, because legacy type errors would bounce every turn.
   - When code files changed, read `transcript_path`. Find the last Edit/Write to a non-doc file,
     then require a later Bash call with a command segment that starts with `CMD_TEST_CHANGED`
     or `CMD_TEST` (quoted text and env assignments ignored, so `echo "npm test"` does not count)
     and whose result has `is_error !== true`.
   - Add `// ponytail:` comments: edits made through Bash (`sed`, heredoc) are not seen, and the
     transcript format is undocumented.
   - Tests in `test/stop-hook.test.mjs`, with a fixture transcript:
     - edit and no test → 2;
     - edit, then a passing test → 0;
     - edit, then a failing test → 2;
     - a test run before the edit → 2;
     - no transcript → 0;
     - lint stub failing → 2;
     - lean and non-TypeScript render no unused helpers.
2. **Guard hook.** New `templates/scripts/checks/agent-guard.mjs`, gated on `CLAUDE_CODE` in
   `manifest.json`, registered as PreToolUse with matcher `Bash|Edit|Write`.
   - **deny** `git commit` with `--no-verify` or a short-flag cluster containing `n`, and
     `git push --no-verify`. Keep each quoted string as one unquoted token, so a message that
     mentions the flag passes and `cat ".env"` or `git push origin "main"` is still caught.
   - **deny** Write `content` or Edit `new_string` matching: a private-key header, `AKIA…`,
     `ghp_`/`github_pat_`, `sk-ant-`/`sk-` live keys, `sk_live_`, `xox[abprs]-`. Test samples are
     built by string concatenation, so no file in the repo contains a real-looking key.
   - **deny** Bash that reads real env files (`cat`, `less`, `head`, `tail`, `grep`, `source`, or
     `.` followed by `.env`, `.env.local` or `.env.*.local`); `.env.example` stays allowed.
   - **ask** `git push` that targets the default branch (explicit refspec, or no refspec while on
     it) or uses `--force`/`-f`/`--force-with-lease`.
   - In `settings.json`:
     - native `ask` for `npm|pnpm|bun publish`, `gh release create`, `git reset --hard`,
       `git clean`, `rm -rf`;
     - native `deny` for `Read`/`Edit` of `./.env`, `./.env.local`, `./.env.*.local`,
       `./.env.production`;
     - the file must stay valid JSON for every flag combination.
   - `MODE`, the log, and `--report` as described under Contracts.
   - Tests: a new `test/agent-guard.test.mjs`, a table of payloads → decisions, plus observe mode
     and `--report`.
3. **Pre-PR review gate** (rendered only when `GITHUB` and not `LEAN`, because lean ships no
   `/review` or `/security-audit`).
   - The guard denies `gh pr create` unless the `agent-review` marker equals `HEAD`.
   - If the branch diff touches `RISKY_PATHS`, it also requires the `agent-security-audit`
     marker. The default is `/(^|\/)(routes?|api|auth|middleware|migrations?|uploads?|webhooks?)(\/|\.)/`,
     edited in place per project.
   - The final step of `review/SKILL.md` and `security-audit/SKILL.md` writes the marker:
     `git rev-parse HEAD > "$(git rev-parse --git-path agent-review)"`.
   - Add one line to delivery.md → Pull requests.
   - Tests: no marker → deny; stale marker → deny; fresh marker → allow; risky diff without the
     audit marker → deny; the lean render contains no gate.
4. **Lint against test tampering.**
   - Add `suspicious.noSkippedTests: "error"` to `templates/biome.json`. First verify that the
     rule names, and that `noFocusedTests`/`noDebugger` are recommended, against the pinned 2.5.15
     schema.
   - `OWN_LINTER`: add a note to adopt.md only.
   - testing.md: add the line "fix the code, not the assertion".
   - REVIEW.md always-check: "a changed existing assertion is justified in the PR".
5. **Fork the security audit.** Add `context: fork` to `security-audit/SKILL.md`: it reads many
   files and returns one report.
   - Not `/review`: it needs the architect plan from the conversation, which a fork does not get.
   - Test that `scripts/skills/index.mjs` ignores the extra key.
6. **Dependency advisories and secret scanning.**
   - New `templates/scripts/checks/deps-audit.mjs` picks the audit command from the lockfile:
     `pnpm audit --prod`, `bun audit`, or `npm audit --omit=dev`, at `--audit-level=high`. It
     exits 0 when there is no `package.json`. No new variable.
   - Add a CI step in `templates/.github/workflows/ci.yml`.
   - delivery.md: turn on GitHub secret-scanning push protection (a repo setting, not code).
   - Test: lockfile detection.
7. **AI evals** (`HAS_AI`, docs only, in `context/architecture/ai.md`):
   - an LLM judge is calibrated against human labels, and both numbers are reported (score, and
     agreement with humans);
   - eval cases run in CI on any prompt, model or tool change;
   - every AI incident becomes an eval case.
8. **Docs sync.**
   - invariants-catalog "Enforced by" column: D7 → guard plus push protection; O4 → deps-audit
     CI; P3 → guard ask plus hooks plus CI.
   - `project-setup/SKILL.md`: files table rows for the guard and deps-audit, and line 23.
   - `templates/AGENTS.md`: the "even without a completion hook" line names what Claude enforces
     by hook.
   - CHANGELOG. Run `node --test 'test/*.test.mjs'` on Node 22 and 24.

### Skipped, and when to add

| Skipped | Add when |
| --- | --- |
| UserPromptSubmit reminder | The guard log shows the same rule firing repeatedly |
| PostToolUse secret scan | Never; PreToolUse catches the secret before the write |
| LLM `prompt`/`agent` hooks at Stop | Never per turn; Claude Code Review already reviews the PR |
| `noConsole` | Projects use a logger and want console banned |
| Codex hooks | Codex users ask; git hooks and CI cover them now |
| Python hooks | Never; Node is already required everywhere |
| `sandbox` setting | Recommend at user level in the README if asked |

### Assumptions

- **`MultiEdit`** is not in the current tool list, so the matcher is `Bash|Edit|Write`. Verify it
  with a stdin-dump hook before step 2 ships.
- **Shell parsing** in the guard is a heuristic (quoted strings kept as one token, split on `&&`, `;`, `|` outside quotes). It catches
  ordinary commands, not deliberate obfuscation; git hooks and CI are the backstop.
