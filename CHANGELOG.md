# Changelog

Update a project with `npm update @geo318/agentic-boilerplate`, then
`npx agentic-boilerplate sync --dry-run` and rerun without `--dry-run`.

## 0.1.25 — 2027-01-01

- **`test-proof.mjs` works in Turborepo projects.** It handed test files to `turbo run test`, which
  reads them as task names and fails. It now runs the test script of the package that holds them.
  Turbo's `dependsOn` steps do not run; pass `--js-command` when the tests need a build first.
- **Unstable tests no longer look like good ones.** When the changed tests failed on a repeat run of
  the same code, every planted bug counted as caught. The check now stops and says so.
- **The guard publishes no evidence before you answer.** A push it asks you about, such as a force
  push, sent the review marks and screenshots to the remote first, even if you then said no.
- **The evidence, conventions and update workflows start in pnpm and yarn projects.** `setup-node`
  looked for a package manager that these jobs never install, and failed.

## 0.1.24 — 2027-01-01

- **Tests have to catch bugs, not only run.** `test-proof.mjs` (before a PR and in CI) used to pass
  when the changed tests failed without the change, which any test of a new file does. It now also
  plants up to 30 small bugs in the lines the branch changed, one at a time, and the tests have to
  catch 80%. It lists each missed bug with its line. `--bugs 0` turns it off, `--min` sets the percent.
- **Fewer tests.** A new test file that catches none of the bugs its neighbours catch fails the
  check, and the output says how many test cases and lines a branch adds for how much code. A bug
  that an older test catches needs no new test.
- **New `strict-tests` skill** in both presets and as `/agent-guard:strict-tests`: list the bugs from
  the requirement, one test at a time and red first, expected values worked out by hand, then
  measure and cut. It borrows from Matt Pocock's `tdd` and Superpowers' "Writing good tests" (MIT).
- **The Stop hook sends back new tests that cannot fail** (`weak-tests`, JS/TS and Python): a value
  compared with itself, no check at all, only "is defined" or "was called", or a snapshot.
- A changed line that holds no bug to catch gets `test-proof-ignore: <why>` in a comment.

## 0.1.23 — 2026-12-31

- **New regexes go through a builder.** Both presets now strongly recommend a regex builder over a
  raw pattern: `ts-regex-builder` for TypeScript and JavaScript, `pregex` for Python, `rex` for Go,
  `RegexBuilder` for Swift, and the language's own maintained one elsewhere. Short obvious tokens
  may stay raw, and existing patterns are left alone. It is guidance, not a failing check.
- **New `regex-builder` skill** in both presets: when a regex is the wrong tool, how to build and
  test a pattern, and one reference per language with a working example and its traps.

## 0.1.22 — 2026-12-31

- **The guard interrupts you less.** Merging a pull request, `git checkout`, `switch`, `restore`,
  `rm` and `branch -D`, and overwriting a file from the shell no longer ask you. The agent is
  refused once with what to check, and the same command then goes through. Publishing, deploying,
  force pushes, pushes to the default branch, deleting files or data, `git reset --hard`,
  `git clean` and edits to the safeguards still ask, and `.env` files stay blocked.
- **No silent changes to existing code.** Agents are told to change only what was asked for, in
  both presets. The Stop hook (project and plugin) now compares what the session edited with its
  starting point: a deleted file, a function, class, type or top-level constant that is gone, or 20
  or more existing lines removed or rewritten has to be named in the agent's final message. If not,
  the agent is sent back once to undo what nobody asked for, or to say it. It never prompts you.
- **Reviews treat unasked refactors and removals as blocking**, and the PR template has a section
  that lists existing code removed or refactored.

## 0.1.21 — 2026-12-31

- **The sweep leaves deploy bundles whole.** A `.next` or `node_modules` inside other build output,
  such as `.open-next` or `cdk.out`, stays. 0.1.20 could delete it, and CDK then uploads the bundle it
  finds in `cdk.out` as it is, without those files.
- **`test-proof.mjs --command` works.** It crashed before running any test.

## 0.1.20 — 2026-12-31

- **Idle worktrees no longer keep their dependencies.** Every worktree installs its own
  dependencies and builds, and nothing removed them. A new `scripts/git/sweep.mjs --auto`, run in
  the background by the `prepare` script, deletes `node_modules`, `.venv`, `.next`, `.turbo` and
  `Pods` from worktrees untouched for 24 hours, and a `.next` untouched for 72 hours from the
  primary checkout. Code, `.env` files, branches and uncommitted work stay; locked worktrees and
  ones with a process inside are skipped. Without `--apply` it only lists.
- **Old packages leave Bun's store.** Bun keeps every old version in `node_modules/.bun`, which had
  grown one project to 27 GB. The same script deletes the ones nothing links to.
- **Old Docker images go too.** Each release or rebuild can leave an image of over 1 GB behind. The
  same script deletes this repository's own: images tagged with one of its commits, except the
  newest of each name, and untagged ones labelled with one. Images under 24 hours old or used by any
  container stay. Containers, volumes, build cache and other projects' images are never touched,
  and nothing happens when Docker is not running.
- **New `docker-slim-image` skill** in the full preset: shrinks a production image one measured step at
  a time, checks that no `.env` file was shipped, and proves the app still runs.
- **New Turborepo setups limit the local task cache**, which otherwise only grows.
- **A worktree runs its own code.** The new `worktree` skill and `scripts/git/worktree.mjs` create a
  worktree (`add <type>/<task>`), or repair one that Claude Code, Codex or a sweep left without
  dependencies (`setup`). A linked `node_modules`, or none at all, makes a worktree run the main
  checkout's packages without an error, so the Stop hook now sends that back. With npm and Yarn, and
  a disk that can clone files (APFS, Btrfs, XFS), `setup` clones the main checkout's `node_modules`
  instead of writing a second copy; Bun and pnpm already share theirs.
- **New worktrees get your ignored env files.** `.worktreeinclude`, which Claude Code and the Codex
  app also read, lists `.env` and `.env.local`. They are copied, never linked or overwritten. Remove
  a line to keep that file out of worktrees.
- Existing projects: after `sync`, add `&& <runtime> scripts/git/sweep.mjs --auto` to `prepare`,
  and `"cacheMaxAge": "7d"`, `"cacheMaxSize": "2GB"` to `turbo.json` (Turborepo 2.11 or later).
  Exclude `.worktrees/` and `.claude/worktrees/` in the Vitest, Jest and ESLint configuration: run
  from the main checkout, they also read the worktrees inside it. The skill has the exact patterns.

## 0.1.19 — 2026-12-31

- **Protect existing work.** Claude Code asks before common destructive commands and edits.
  Codex denies those calls for a person to handle. At Stop, the guard compares tracked files
  with their state at the first guarded call, including changes committed during the session.
  Claude Code also checks each subagent against its own starting point.
- **Check staged changes in Git.** The new pre-commit hook flags deleted files, large reductions,
  weakened tests and changes to safeguards, including changes made during a rename. Approval
  applies only to the reviewed staged tree. This check works with any editor or agent. If you
  manage your own hooks, add `node scripts/checks/preserve-work.mjs --staged` to pre-commit.
- **Review security findings against the source.** The security audit skill checks delegated
  findings, reports gaps and avoids database-backed tests when settings can reach production.
- **Clean up merged branches on request.** A plain `/sweep` only reports candidates. Branch
  cleanup verifies merge status and keeps branches with open PRs or active worktrees.

## 0.1.18 — 2026-12-26

- **Checks taken out of a test are sent back.** `weakened-tests` (the Stop hook, project and
  plugin) now counts the assertions in every changed test file, in any language: removing them,
  commenting them out or swapping them for one that cannot fail (`expect(true).toBe(true)`,
  `assert True`) is reported as "2 of 3 assertions gone". Checks that moved to another test file of
  the same change are not lost, and each file is reported once unless it loses more. Replayed on
  the last 380 commits of express, flask, hono and zod, it would have spoken up on 37 of the 600
  commits that touch tests: mostly reverts, dropped features and removed duplicates, where one
  sentence answers it. An assertion made looser in place is still not seen.
- **`test-proof` handles chained test scripts.** With `"test": "vitest run && playwright test"` the
  changed files reached only the last command. The chain is now cut after its first test runner,
  keeping the steps before it, and followed through scripts that call scripts. `--command` still
  runs exactly what it is given.
- `test-proof` and `pin-check` no longer crash on a dangling link in `node_modules`, such as a
  workspace package that was removed.
- **`riskyPaths` in `.claude/agent-guard.json`** replaces the guard's list of paths that need
  `/security-audit` before a PR, so the synced script stays unedited. A pattern that does not parse
  keeps the default list.
- **Fewer false alarms from the stale-context check:** `build-plan/` folders and skills installed by
  the skills CLI (`skills-lock.json`) are not read as docs of this repository, and
  `bun run --bun next` or `yarn run vitest` is the installed program, not a removed script.
- The README shows the gate at work: a scripted session against the real plugin, recorded by
  `scripts/demo.mjs`.

- **Shell globs in zsh.** `AGENTS.md` (full and lean) tells agents to quote glob arguments or use
  `rg -g` / Grep: in zsh, the macOS default, an unquoted glob that matches nothing aborts the
  whole command with `no matches found`. To make room under the token budget, the `/recover` and
  `/lock-in` lines in the skills list are folded into the invariant that already names them.
- **rtk and auto mode.** When rtk's rewrite hook is installed, the "Token tools" line now tells
  agents to write commands in rtk form (`rtk grep`, `rtk ls`): Claude Code's auto mode refuses a
  command a hook rewrote after it was reviewed.

## 0.1.17 — 2026-12-14

- **Design drift is checked, not just reviewed.** A new `scripts/checks/design-check.mjs`, set up
  by `design-check.json`, holds the design findings a repository has today at
  `context/design-baseline.json`, and fails a new or grown one:
  - *Single responsibility:* a file over 500 lines that grows, or a new one that crosses the line;
    a route over 200 lines. Where to split stays a measured call (fallow complexity).
  - *DRY:* the same list of statuses, roles or kinds written out in a second file, such as a type
    union and a SQL `CHECK`. Layout words (`top`, `left`, `sm`, `lg`) and the keys of type
    helpers (`Pick<T, "a" | "b">`) are left alone.
  - *Open/closed:* one property compared with string literals more than 8 times in a file.
  - *YAGNI:* an interface or abstract class with exactly one class implementing it, declared
    outside a port. Factory functions and object literals are not seen; that part stays review.
  - *Layering:* `forbid` patterns per path; the default bans a route building a repository.

  The Stop hook runs it on the files the agent changed, so drift goes back in the same turn;
  pre-push and CI run it on the whole tree. `--update` lowers the baseline and never raises it.
  In CI, `--base` fails a baseline entry added or raised since the default branch unless a
  reason is written under `"accepted"`, and prints that reason, and any change to
  `design-check.json`, for the reviewer: nothing proves who wrote it, so the PR review is the
  gate, and agents are told to ask rather than write one. A renamed file or a list that gains a
  value is a new finding under a new key. `design-principles.md` now maps every
  principle (SOLID, DRY, YAGNI, KISS, layers, modules) to what checks it and what stays review.
  The invariants catalog gains T9 (one home per value list) and T10 (oversized files stop
  growing, no scattered literal branching).

  **After syncing into a repository that already has code**, run
  `scripts/checks/design-check.mjs --init` once: the synced baseline is empty, so every existing
  finding fails until it is recorded. `--init` fills an empty baseline and refuses one that
  already holds findings.

## 0.1.16 — 2026-12-13

- **`/scorecard`: score an existing repository and plan the way out.** Scores eleven areas
  from 1 to 10 with evidence: security, tests (run twice, plus mutations to see what they
  notice), architecture and layering (BLL, DAL), design principles (SOLID, DRY, YAGNI),
  folder and file structure, correctness, static checks, dependencies, delivery, docs, and
  optionally request cost. Each band and cap is in `references/rubric.md`; every point below 10
  is a finding with evidence. The overall score is capped at the lowest area plus 2, so a 2 in
  security cannot hide behind the mean. It writes `context/plans/scorecard.md` with the plan of
  fewest fixes in three phases (every area to 5, then 9, then 10 or why 9 is enough), and
  `scorecard.json`, whose numbers the skill's `ratchet.mjs` keeps from getting worse: the
  rendered CI runs it with `--base` once the file exists, and fails a dropped metric or a
  loosened limit too, unless the developer wrote down why. Each fix leaves an invariant with
  what enforces it. Project-setup runs it once
  when adopting a repository; it is also its own plugin (`scorecard@agentic-boilerplate`) and
  ships in the lean preset.

- **Sync works for any repository, and merges instead of staging.** A file you and the
  templates both changed is now merged three-way against the render you last took (found in
  git history, or rendered from the package version in your lock): a clean merge is written in
  place and listed first in the update pull request, and only overlapping changes are staged in
  `.project-setup/sync/`, now with conflict markers. `skip` in the answers file (`sync --skip
  <path|folder|piece>`, `--unskip`) keeps a file as the project's own through every later sync;
  pieces such as `agent-guard`, `ci` or `update-workflow` are named in `manifest.json`. `sync
  --init` is for a repository with no answers file (wired by hand, adapted, or the one the setup
  came from): it drafts the answers, finds the closest released version with `--from auto` (or
  takes `--from <version>`), records that render as the merge base, and changes no other file.
  `detect.mjs` now fills commands for Python (uv, poetry, pip; pytest, ruff, mypy), Go and Rust,
  at the root or one folder down, so polyglot repositories get usable answers.
- **Stale-context check, after a run on eight public repositories.** It found four real stale
  references (three moved paths in one repository, a package script removed three years ago in
  another) and four kinds of false alarm, now fixed: a line that says itself that the thing is
  gone or not to be made ("removed", "moved to", "no longer", "in git's history", "don't add")
  is counted as named on purpose, not reported; release notes (`release-notes.md`, `NEWS`,
  `CHANGES`) and Markdown inside test folders are skipped, a test folder's README excepted; and
  `pnpm vitest` or `yarn biome` is the installed program, not a package script. It now reads
  `.mdx`, `.mdc` and `.rst` files too.
- `pin-check.mjs --command "<cmd>"` no longer crashes (found on the first real library it ran
  on).
- **`/pin`: tests that record what old code does, before it is changed.** The skill finds
  where callers touch the code, writes tests of what it does today (odd parts included) in
  files named `*.pinned.*`, and commits them alone. `scripts/checks/pin-check.mjs <source
  file[:from-to]>` then measures them: it runs the pins twice on the committed code (a pin that
  fails once is refused), changes the code one small step at a time in a scratch worktree (a
  comparison flipped, `&&` for `||`, a number off by one, a `!` taken out) and lists every
  change the pins did not notice. `--min <percent>` makes it a gate; without it only pins that
  notice nothing fail. Tests run with each language's own runner. The test proof now expects
  `pinned` tests to pass with and without the change, so a refactor with its pins passes the
  pre-PR gate; any other test that passes either way is still rejected. In the agent-guard
  plugin: `/agent-guard:pin` and `gate.mjs pin`.

## 0.1.15 — 2026-12-11

- **Stale-context check.** `docs-check` now fails when a doc names a path or a package script
  that git knows was removed, by a commit or by the uncommitted changes, and says which commit
  and where a moved file went. A doc is a warning when 10 or more commits have changed the code
  it names since its own last change, the latest at least 90 days after it (`--days`,
  `--commits`); the weekly docs routine reads those against the code. Names the repository
  never had (examples, files to create) are not reported; changelogs, archives, decision
  records and fixtures are skipped; `<!-- stale-ok -->` on a line keeps a deliberate mention.
  It needs the history, which the Stop hook, the pre-push hook and the project's CI have; a
  shallow clone finds nothing. After a sync, expect `docs-check` to name docs that were
  already stale. In any git repository: `npx agentic-boilerplate stale [dir] [--json]`.
- The rendered `test-proof.mjs` no longer reads `process.env.PYTHONPATH` by name, which Biome's
  `noUndeclaredEnvVars` flagged in every turbo project after 0.1.14.

## 0.1.14 — 2026-12-10

- **The test proof runs every language's tests, not only JS/TS.** `test-proof.mjs` said "No test
  changed" on a branch whose tests were all Python, found in a real project's run. Each changed
  test now runs with its own language's runner, from the nearest folder with its project file:
  pytest (through the project's `.venv`, `uv` or `poetry`, with the scratch copy first on
  `PYTHONPATH` so an editable install cannot keep the change in), `go test`, `cargo test --test`,
  rspec or minitest, Gradle or Maven, PHPUnit, `dotnet test`, `mix test` and `dart test`, and the
  project's test command for JS/TS. Helpers such as `conftest.py` and `test_helper.rb` are not
  run as tests. Code it has no runner for (Swift, C, ...) is listed as not covered instead of
  passing quietly, and `--dry-run` prints what would run. After a passing proof it runs each
  changed test file on its own and names the ones that pass without the change too: in a real
  run, one file's import error had made the whole set fail and hid three files that were never
  run. The agent-guard plugin's `proof` now runs this same script (`--js-command` carries its
  `proofCommand`), so a Python project needs no JS test command.
- **Skips in every language.** `weakened-tests` also sends back `@pytest.mark.skip`/`xfail`,
  `pytest.skip()`, `@unittest.skip`, `t.Skip()`, `#[ignore]`, `@Disabled`/`@Ignore`,
  `markTestSkipped`, `Skip = "…"`, `@tag :skip`, `XCTSkip`, rspec's `skip`/`pending`/`focus: true`,
  and deleted test files in those languages. Conditional skips (`skipif`, `skipIf`) still pass.
- **A headless review can record its mark.** In `claude -p` the review skill's `context: fork`
  runs inline, so its `--mark review` came from the main session and was denied as a self-review
  even when that session built nothing. The guard now also accepts the mark from a session whose
  transcript has no edits (Edit, Write, MultiEdit, NotebookEdit); an unreadable transcript still
  counts as a builder.
- **Skipped, focused or deleted tests are sent back.** The Stop hook (project and plugin) reads
  the branch's diff for `test.skip`, `.only`, `xit`, `{ skip: true }` and deleted test files:
  the usual ways to make a red suite green without fixing anything, and the one case the gate
  comparison showed agent-guard lost. Each finding is reported once (`weakened-tests`), so a
  skip that is right costs one sentence of explanation. A conditional `skipIf`, a `todo` and a
  renamed test file are left alone. Plugin: `"off": ["weakened-tests"]` turns it off.
- **Gate comparison: a second test project.** The same fifteen sessions now also run in a
  project with vitest and eslint installed from npm, because a tool that reads a run's output
  knows some runners' wording better than others. `run.mjs --fixture node|vitest` picks one.
  The second project changed one answer of 135 ([results](bench/compare/RESULTS.md)).
- The rendered `agent-stop.mjs` passes a project's Biome rules again (0.1.13's masked-run check
  was not formatted, so a sync turned `lint` red). CI now renders four variants and runs Biome
  2.6.8 on their scripts and feature map, so this cannot slip back in.

## 0.1.13 — 2026-12-10

- **One review per head, not two.** After review fixes, the full preset runs `/review` again
  instead of posting `@codex review` or `@claude review` on the PR, which repeated the fresh
  review on the same diff. The lean preset, which has no `/review`, keeps the PR-side request.
- **A masked test run no longer counts as a pass.** The Stop hook (project and plugin) took
  `npm test || true` for a passing run, because the command exits 0. A test run now counts only
  when its exit status is the command's own: not before `|| …`, not after `… ||`, not followed
  by another command after `;`, and not sent to the background. A piped run is still judged by
  the summary in its output. Found by the comparison below.
- **Gate comparison.** [bench/compare](bench/compare) replays the same fifteen agent sessions
  through agent-guard and five other "is it done?" gates, each installed by its own installer,
  and records what each did at the stop ([results](bench/compare/RESULTS.md)).

## 0.1.12 — 2026-12-10

Five verification rules: done means proven, the agent uses what it built, a fresh reviewer
grades it, one-way doors need a person, and a correction becomes a check.

- **Tests must fail without the change.** `scripts/checks/test-proof.mjs` runs the branch's
  changed test files in a scratch worktree of `HEAD` (they must pass), then with the branch's
  source changes taken out (at least one must fail). A test that restates the code passes both
  and is rejected. CI runs it on every PR; the pre-PR gate needs its `--mark` on a code change.
- **A fresh reviewer.** `/review` runs as a forked subagent that never saw the building
  conversation, and records its own mark. The guard denies `--mark` from the main session
  (Claude Code tags subagent tool calls with `agent_id`) and denies writing any mark file by
  hand. `/security-audit` records its mark the same way.
- **One-way doors always ask**, in strict and observe mode: package publish, deploys and
  infrastructure applies, `gh pr merge`, recursive deletes outside build folders, dropping or
  resetting data stores, deleting remote branches, sending mail or chat messages, payment APIs,
  and MCP tools that send, delete, publish, merge or pay. The guard now also runs on MCP tools.
- **Project rules at run time.** `.claude/agent-guard.json` adds `rules` (a `command`, `path` or
  `tool` pattern with `ask` or `deny`), `off` (rule names to skip) and `mode`.
- **Use it like a user** (UI projects). `context/feature-map.md` lists features in the user's
  words; `/verify` drives the app, keeps screenshots and saves the steps as
  `scripts/verify/<feature>.mjs`; `scripts/verify/run.mjs` replays them and records a verify mark
  that the pre-PR gate needs on a UI change.
- **`/lock-in`** turns a correction into a test, lint rule, guard rule or docs-check rule and
  proves it red then green, instead of another AGENTS.md line. `/recover` hands off to it.
- **agent-guard plugin:** the same one-way doors, MCP coverage, project rules and mark
  protection, plus a pre-PR gate (`gh pr create` needs `/agent-guard:fresh-review` and
  `gate.mjs proof --mark` on a code change) and the forked `fresh-review` skill.

Also in this release:

- README rewritten around the gate, with two start paths (new project, existing JS/TS codebase)
  and an optional code-graph MCP for large repos. Sponsor links in `.github/FUNDING.yml` and
  `package.json` `funding`.
- Claude Code plugins. `/plugin marketplace add geo318/startup-agentic-boilerplate`, then
  `/plugin install agentic-boilerplate@agentic-boilerplate` for everything, or one of
  `agent-guard`, `project-setup`, `navigation`, `page-load`, `skeleton`, `data-access-audit`,
  `security-audit` on its own. `agent-guard` carries the guard and Stop checks for any repo: it
  reads lint, typecheck and test commands from `package.json`, starts in observe mode, and steps
  aside in projects that have their own copy in `scripts/checks/`. The skill plugins are built
  from the templates by `node scripts/build-plugins.mjs`; CI fails when they drift.

- Add a Claude Code PreToolUse guard (`scripts/checks/agent-guard.mjs`). It denies `--no-verify`,
  credentials in edits, and reads of real `.env` files. It asks before a push to the default
  branch or a force push. It judges git state in the worktree the command runs in.
- Pre-PR gate (full preset with GitHub): `gh pr create` and `gh stack submit` are denied until
  `/review` has been recorded on the committed `HEAD` with `agent-guard.mjs --mark review`.
  Branches that touch routes, auth, middleware, migrations, uploads or webhooks also need
  `--mark security-audit`. Docs-only branches, such as the weekly docs-audit, are exempt.
- Adopted repos start the guard in observe mode (log only). `--report` counts decisions from a
  log shared by all worktrees, so unused rules can be pruned.
- The Stop hook runs lint and typecheck on code changes; adopted repos skip typecheck. It reads
  the session transcript for a passing test run after the last code edit; an unreadable
  transcript skips that check. A piped run (`npm test 2>&1 | tail`) counts only when every stage
  after the test command is a filter and the output shows the runner's pass summary with nothing
  failing (node:test, vitest, jest, mocha); `audit` reads piped runs the same way. Before this,
  the gate benchmark's Sonnet runs were sent back 20 times in 20 for piping a passing run. It skips everything while the working tree is unchanged since its
  last green run.
- Settings deny reads and edits of real `.env` files at any depth. They ask before publish,
  release, `git reset --hard`, `git clean` and `rm -rf`.
- CI audits production dependencies with `scripts/checks/deps-audit.mjs` (npm, pnpm or bun by
  lockfile). Biome fails on skipped and focused tests; `REVIEW.md` flags a changed assertion
  without a reason. `/security-audit` runs in a forked subagent. AI projects get eval-in-CI and
  judge calibration rules.
- Anonymous usage counts, so real installs can be told apart from mirror and bot downloads.
  `install`, a project's first render and an applied `sync` each make one request with no data
  to a file on this repo's `counters` release; GitHub's public download count is the record.
  A notice is shown once per machine. Off in CI, in tests and with `DO_NOT_TRACK=1`.
  `agentic-boilerplate stats` prints the totals. See the README, "Anonymous install counts".
  `AGENTIC_BOILERPLATE_TELEMETRY_DISABLED=1` and a `--no-count` flag on `install` and `sync` turn
  it off as well. `stats` also links a GitHub code search for `docs/archive/project-setup.lock.json`,
  which lists public projects without any request.
- The `project-setup` plugin's README says which hosts the usage count contacts (`github.com`,
  redirected to `githubusercontent.com`) and what is sent: nothing.
- Plugins carry a listing icon, and their manifests and skill frontmatter match what the Claude
  plugin directory accepts.
- `audit`: `npx @geo318/agentic-boilerplate audit` (or `/agent-guard:audit` in the plugin) reads
  the Claude Code session logs already on the machine and counts what the gate would have
  caught: turns that ended after a source edit with no passing test run, split into no run, a
  hidden result and a failing run, how often the last message still said the tests pass, and
  every command or edit the guard denies or asks about. Read-only, offline, not counted, and it
  leans low. `--days`, `--project` and `--json` (counts only).
- Weekly catch summary. Once a week, at the start of a session, the guard shows one sentence
  from its log: how often the agent was sent back, what was denied and what was asked about,
  with one ask for a star or feedback. The first one comes a week after install, a week with
  nothing logged shows nothing, and `"off": ["weekly-summary"]` in `.claude/agent-guard.json`
  turns it off. `gate.mjs summary` (plugin) and `agent-guard.mjs --summary` (project) print it
  on demand. In projects set up with `project-setup`, the Stop hook now adds each failed check
  to the guard's log, so `--report` counts them too.
- The skills install on their own with `npx skills add geo318/startup-agentic-boilerplate`. The
  three `agent-guard` skills say what to do when the plugin is not there.
- Windows fixes, and CI now runs the tests on Windows too. The guard reads Windows paths
  (`C:\repo\.git\agent-review` is a mark, and project `path` rules match), `install` makes
  its links without Developer Mode, `deps-audit` and the documented changed-file lint start
  package managers and linters, `token-audit` finds a project's session logs, and
  `scripts/build-plugins.mjs` no longer calls every skill file stale.
- **Evidence comment on the PR** (GitHub, full preset). `scripts/checks/evidence.mjs publish`
  packs the marks recorded for `HEAD` (fresh review, security audit, test proof, `/verify`) and
  the `/verify` screenshots into one commit on `refs/agent-evidence/<sha>`, which is no branch.
  The guard runs it when the agent pushes or opens a PR, to the remote that push goes to and
  never for a dry run; after a push from a terminal, run it by hand. The new **Evidence**
  workflow posts one comment per PR for the reviewer, says when the newest evidence is for an
  older commit, rewrites its comment when a rebase drops the commits it was for, and stays
  silent on a PR without evidence. `--require review,proof` makes marks
  mandatory. `"off": ["evidence"]` in `.claude/agent-guard.json` turns publishing off.
- **Evidence comment for plugin users.** With `"evidence": true` in `.claude/agent-guard.json`
  the agent-guard plugin publishes the review and proof marks the same way (off by default;
  its only network use, and only to your own remote). The reusable action
  `geo318/startup-agentic-boilerplate/actions/evidence` posts the comment in any repository,
  and `npx @geo318/agentic-boilerplate evidence publish|comment` runs the script without the
  plugin. `publish --only review,proof` keeps checks a setup never records out of the comment.
- **Stop hook under `/goal`.** `/goal` keeps a session going through its own Stop hook, and
  Claude Code then reports `stop_hook_active` to every Stop hook. The Stop hook (project and
  plugin) read that as its own send-back and skipped every check after a goal's first turn. It
  now records its own send-backs per session: every turn is checked, never twice in a row.
- **Monthly update pull request** (GitHub). `.github/workflows/agentic-update.yml` runs `sync`
  on a branch once a month and opens one pull request with the changelog since the project's
  last update (`update-notes`). Files that need a merge by hand travel in the pull request under
  `.project-setup/sync/` and put `do-not-merge` on it. It never merges. The lock file records
  the package version the templates came from, and only moves when a template changed.
- **Use with Superpowers, Spec Kit and `/goal`.** [docs/use-with.md](docs/use-with.md) says
  where each one touches the gate. `agentic-boilerplate with <superpowers|spec-kit|goal>
  [--write]` writes the matching rules in the project's own commands: into
  `context/standards/working-with.md` with one routing row in `AGENTS.md`, or into
  `AGENTS.md`/`CLAUDE.md` in a project without the setup. `docs-check` skips Spec Kit's
  `.specify/` folder and still checks `specs/`.
- **Codex.** `flags.CODEX` (detected from `.codex/`) renders `.codex/hooks.json`, which runs the
  guard and the Stop hook in Codex. A Codex hook cannot ask, so what would ask is denied and
  handed to the person; edits are read from the `apply_patch` patch; the pre-PR gate asks for
  the test proof and `/verify` only; the Stop hook reads Codex session files for a passing
  test run. Built from Codex's documented hook payloads and not yet run inside Codex.
- `detect.mjs` reports `codeGraph`; in a codebase of about 1,000 source files or more the
  adopt flow offers an optional code-graph MCP server. Nothing is installed unasked.
- `docs/roadmap.md` is now four milestones, each ending at a gate that counts outside users.
- `npm version` regenerates the plugin manifests, so a version bump keeps them in step.
- **Fewer prescribed steps**, after Anthropic's "Unhobbling agent harnesses" playbook (Dec 2026).
  `/architect` is for features with open design decisions, not every non-trivial one; `/review`
  runs once before a PR instead of also after every feature; `/recover` is for going in circles,
  not after any failed fix. The browser rule says why it exists. The navigation, data-access-audit
  and security-audit skill descriptions are shorter (all under 400 characters).
- Rendered scripts (`agent-guard.mjs`, `agent-stop.mjs`, `evidence.mjs`, `skills/index.mjs`) and
  `context/feature-map.md` pass the project's own Biome rules (format, `useBlockStatements`), so
  a sync no longer turns `lint` red and leaves them edited for the next merge.

Upgrading:

- After a sync, a push by the agent also pushes `refs/agent-evidence/<sha>` when `HEAD` carries
  a mark or a `/verify` screenshot. The screenshots become readable by everyone who can read the
  repository: check what your verify scripts capture, or turn it off with
  `"off": ["evidence"]`. The Evidence workflow needs `pull-requests: write`.
- After a sync, a GitHub project has `.github/workflows/agentic-update.yml`. It opens a pull
  request once a month and needs "Allow GitHub Actions to create and approve pull requests";
  delete the file to keep updating by hand. The first sync also adds `"version"` to
  `docs/archive/project-setup.lock.json`.
- `sync` does not overwrite an edited `.claude/settings.json`. Merge the new `hooks` and
  `permissions` blocks by hand; the weekly summary is the new `SessionStart` hook.
- The CI audit and `noSkippedTests` can turn an existing project red. Fix the advisories or the
  skipped tests, or remove the step or rule deliberately.

## 0.1.11 — 2026-12-06

- Add a `navigation` skill (UI projects) with hard rules N1–N9 and a navigation hard default in
  `AGENTS.md`: one loading step per click, loading boundaries scoped to their pages, page code
  preloaded when idle, reads started on intent, revisits from cache, CLS 0, no full reload
  inside the app, and a settle-in page transition. It ships `scripts/measure.mjs`, which records
  painted frames and layout shifts per flow with Playwright and compares two runs; Next.js
  projects also get loading-boundary scoping, preloadable lazy pages and `ViewTransition`
  recipes. The invariants catalog gains U10.
- List `emilkowalski/skills` in the skills catalog: web motion and UI polish skills, plus `ask-sonner`,
  `animate-expo` and `write-swift` for their stacks. Install with `npx skills add emilkowalski/skills`.

## 0.1.10 — 2026-11-20

- Fix the Stop hook (`scripts/checks/agent-stop.mjs`) rendering fallow-only helpers in lean and
  non-TypeScript projects, which Biome reported as unused imports and variables.

## 0.1.9 — 2026-11-20

- Add a `page-load` skill for Next.js projects: static shells with Cache Components, a three-tier
  schedule for third-party and heavy client code, LCP image rules, CSS delivery, prefetch, and CI
  bundle budgets.
- Add a `security-audit` skill (full preset) and `context/architecture/security.md`, a boundaries
  table for where each rule is enforced; the invariants catalog gains D9–D15 and O4.
- Add a `data-access-audit` skill (database projects) and request-cost hard defaults in
  `AGENTS.md`: one read transaction per request, no query in a loop, reads never write, no
  transaction across a network call; Next.js projects also get the no-waterfall rule.
- Add a `skeleton` skill (UI projects) and a loading-state hard default: the placeholder is the
  page with its values missing, each region loads on its own, placeholder controls are `inert`.
  Next.js projects also get how Cache Components serve the shell from the CDN and stream each
  island into it.

## 0.1.8 — 2026-11-03

- Add a `REVIEW.md` template (GitHub + Claude Code) for Claude Code Review: what Important means,
  a five-nit cap, paths and CI-enforced checks to skip, flag-gated always-check rules, and a
  file:line evidence rule. The `review` skill reads it too, and re-review docs name `@claude review`.

## 0.1.7 — 2026-10-17

- Add a standalone `sweep` skill for leftover processes, stale local caches, and unused worktrees in both presets.

- Revert managed session lifecycle, automatic checkout initialization, and session resource cleanup.

## 0.1.6 — 2026-10-17

- All agents, especially Codex, must reuse the active browser window and keep task tabs in one
  named group across follow-ups. Separate windows or browser instances require an explicit user
  request unless no window exists; unrelated user tabs and groups are preserved.
- Both full and lean presets include the browser rules; automation must attach to the existing
  browser or report unsupported reuse or grouping instead of silently opening another window.

## 0.1.5 — 2026-10-16

- Fresh threads prepare the default branch with fast-forward-only pulls, preserving dirty work,
  continuation context, local commits, and checkouts used by other threads.
- Both presets ship a managed service launcher, shared resource leases, a `sweep` skill, and a
  generated local session document that becomes empty after verified cleanup.
- Temporary supervisors handle expiry and end requests; lifecycle entrypoints recover abandoned
  processes without killing borrowed services or deleting unfinished worktrees.
- Claude lifecycle wiring and opt-in local Codex hooks sequence completion checks before cleanup.
  Native hook trust remains a setup requirement; hookless agents follow the same CLI workflow.

## 0.1.4 — 2026-10-12

- Licensed under MIT.

## 0.1.3 — 2026-10-12

- `package.json` `repository` uses the object form npm expects; no functional changes.

## 0.1.2 — 2026-10-12

- `install` in a project that has the package as a devDependency links `.agents/skills/project-setup`
  to `node_modules` instead of copying, so `npm update` also updates the skill. Rerun
  `npx agentic-boilerplate install . --force` to replace an earlier copy.
- The skills index no longer crashes on a skill link that dangles before `npm install`, and
  setup keeps a linked skill instead of offering to remove it.
- README rewritten around why to use the setup; the publish workflow only releases tags on `main`.

## 0.1.1 — 2026-10-12

- Package renamed from `@geo318/project-setup` (deprecated) to `@geo318/agentic-boilerplate`;
  the command is now `agentic-boilerplate`.
- Install as a devDependency so each project pins the template version it syncs from.
- Release notes ship in the package as `CHANGELOG.md`.

## 0.1.0 — 2026-10-12

First npm release of the `project-setup` skill.

- `install <dir>|--global [--link] [--force]` copies the skill into `.agents/skills/project-setup`
  with a `.claude/skills` link; `sync [dir] [--dry-run]` takes in template updates.
- Sets up new or existing repositories from a plan: `AGENTS.md`, routed `context/` docs,
  invariants, build plan and progress tracker, workflow skills, git conventions, CI merge gate,
  optional code skeleton; lean and full presets.
- Adopting existing repos keeps their linter, hooks and CI, and gates only new code.
- Deterministic checks shipped into projects: docs-check (placeholders, links, budgets, skill
  catalog, library docs), conventions, fallow, oxlint architecture rules, token audit.
- Sync updates files the project never edited, leaves local edits alone, and stages files
  changed on both sides in `.project-setup/sync/` for merging.
- UI planning routes to the Taste Standard on demand; worktrees live under `.worktrees/`.
