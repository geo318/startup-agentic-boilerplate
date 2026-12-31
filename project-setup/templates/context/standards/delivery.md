# Delivery

Read before committing, pushing, opening a PR, or marking work complete.

## Commits and pushes

- Never push to `{{DEFAULT_BRANCH}}` by default. After local commits, summarize the commits, test
  status, and target branch. Push when authorized in the current conversation; otherwise ask once
  after the changes are verified. Substantial work goes through a branch and PR.
- Keep commits atomic: one independently reviewable concern with its tests. Split contracts,
  transport wiring, UI behavior, and background work when they can be reviewed separately.
  Documentation travels with the behavior it documents.
- Leave code the task did not ask about as it is. A cleanup you think is worth doing is a
  suggestion in your final message, then its own commit once the user agrees.
{{#if AGENT_HOOKS}}
  The Stop hook compares the session's edits with its starting point and sends the agent back when
  existing code was removed or rewritten and the final message does not name it.
{{/if}}
- Never bypass hooks with `--no-verify`. Fix the name or the history instead.
{{#if CLAUDE_CODE}}
- In Claude Code, `scripts/checks/agent-guard.mjs` enforces these rules: it blocks `--no-verify`,
  credentials in edits, and reads of real `.env` files, and asks before a push to
  `{{DEFAULT_BRANCH}}` or a force push. `{{RUNTIME}} scripts/checks/agent-guard.mjs --report` counts
  what it caught; delete a rule that has not fired in 60 days. Once a week it shows one sentence
  on what it and the Stop hook caught (`--summary` on demand; `"off": ["weekly-summary"]` in
  `.claude/agent-guard.json` turns that off).
{{/if}}
{{#if CODEX}}
- In Codex, `.codex/hooks.json` runs the same guard and Stop checks (trust them once with
  `/hooks`). A Codex hook cannot ask: at a one-way door, a push to `{{DEFAULT_BRANCH}}` or a force
  push the guard denies the command, and you hand it to the person to run.
{{/if}}
{{#if GITHUB}}
- Turn on GitHub secret scanning with push protection (Settings → Code security) so a credential
  is rejected at push, not found later.
{{/if}}

## Git conventions

Enforced locally by {{#if OWN_HOOKS}}the project's existing git hooks{{else}}`.githooks/` (installed by `{{RUNTIME}} scripts/git/conventions.mjs install-hooks`){{/if}}{{#if GITHUB}} and
in CI on every PR{{/if}}.

- **Branches:** `<type>/<kebab-case-description>`. Types: `feat`, `fix`, `docs`, `refactor`,
  `perf`, `test`, `build`, `ci`, `chore`, `revert`, `hotfix`, `release`. `dependabot/*` is
  reserved. No usernames, agent names, or generic names like `changes`.
- **Commit subjects and PR titles:** Conventional Commits — `<type>(optional-scope): summary`.
  Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
  Summary starts lowercase, no trailing period, whole subject ≤ 72 characters. `!` before the
  colon marks a breaking change, explained in the body.
- Check before pushing: `{{RUNTIME}} scripts/git/conventions.mjs current`.

When the pre-commit guard flags a deletion, a large reduction, weaker tests or a change to
the hooks, inspect `git diff --cached`. Preserve unrelated edits. Leave approval of intentional
removals to the user. Never supply the approval yourself or bypass the hook.

## Worktrees

For independent tasks or parallel work, use one branch and worktree per task/PR. The
[worktree skill](../../.agents/skills/worktree/SKILL.md) has the procedure and the reasons.

```bash
{{RUNTIME}} scripts/git/worktree.mjs add feat/<task>   # new branch in .worktrees/<task>, installed
{{RUNTIME}} scripts/git/worktree.mjs setup             # in a worktree made another way, or a swept one
```

- Keep worktrees inside the repo under `.worktrees/` (gitignored). Never create them outside the repo dir.
- Each worktree has its own dependencies. Never link `node_modules` or `.venv` to another checkout,
  and run nothing before setup: both run the main checkout's code, so test results prove nothing.
- A new branch does not track `origin/{{DEFAULT_BRANCH}}`, or `git push` suggests pushing to it.
- Commit unfinished work instead of using `git stash`: all worktrees share one stash list.
- Use separate ports when running multiple dev servers{{#if HAS_DB}}, and a separate database for a new migration{{/if}}.
- `.worktreeinclude` names the ignored files a new worktree gets a copy of. Keep secrets out of Git.
- Do not modify or remove another person's worktree. After merge, check for uncommitted and unpushed
  work, and for ignored files worth keeping, before using `git worktree remove <path>` and
  `git branch -d <branch>`. Never force cleanup to bypass those checks.

Dependencies and builds are the bulk of a worktree. An install also deletes them from worktrees
untouched for 24 hours (`scripts/git/sweep.mjs --auto`, run by `prepare`), so set an old worktree
up again before resuming it, or `git worktree lock` it to keep them. The same step deletes old Docker
images tagged or labelled with a commit of this repository; tag images built here `<name>:<commit>`
and label them `org.opencontainers.image.revision=<commit>`, so it can tell they are ours, and give one you must keep a name of its own. Remove your own worktree as soon as its PR is merged. Do not turn off that step or, with
Turborepo, the `cacheMaxAge` and `cacheMaxSize` limits in `turbo.json`.

Occasional cleanup: at the start of a task, or when `git worktree list` shows more than a few, run
`git worktree prune` and remove worktrees whose branch is merged or deleted upstream (same checks as
above). Leave unmerged or dirty ones alone and mention them.

{{#if GITHUB}}
## Pull requests

Stacking one PR onto another branch: use `gh stack` (`init`, `add`, `submit`, `sync`; see
`gh stack --help`), not hand-managed base branches or manual retargeting. It is a GitHub CLI
extension (CLI 2.90+): `gh extension install github/gh-stack`. If it is not installed, ask before
installing it; without it, open the dependent PR against its parent branch.

1. **Before opening:** run the [verification checks](../../AGENTS.md#verification-before-handoff) and list each result in the PR body,
   including anything skipped and why ([PR template](../../.github/pull_request_template.md)).
   Run `/review`, and `/security-audit` when the branch touches routes, auth, middleware,
   migrations, uploads or webhooks{{#if CLAUDE_CODE}}. Each runs as a fresh subagent and records its
   own mark on the committed `HEAD`; the session that built the change cannot. A code change also
   needs `{{RUNTIME}} scripts/checks/test-proof.mjs --mark`{{#if HAS_UI}}, and a UI change a passing
   `{{RUNTIME}} scripts/verify/run.mjs` (`/verify`){{/if}}. The guard blocks `gh pr create` and
   `gh stack submit` until every mark matches `HEAD`. A docs-only branch needs none{{/if}}.
   Publishing, deploying, merging, deleting data, sending and paying are one-way doors: they
   always need an explicit yes{{#if CLAUDE_CODE}}, and the guard asks before each except a merge,
   where it cautions the agent once{{/if}}.
{{#unless LEAN}}
   **Evidence comment:** `{{RUNTIME}} scripts/checks/evidence.mjs publish` carries the marks on
   `HEAD` and the `/verify` screenshots to the **Evidence** workflow's comment on the PR.
{{#if AGENT_HOOKS}}
   The guard runs it when the agent pushes or opens the PR, with the remote that push goes to,
   and never for a dry run. After a push from a terminal, or a mark recorded after the push, run
   it yourself (`--remote <name>` when the push did not go to `origin`) and re-run the workflow.
{{/if}}
{{#unless AGENT_HOOKS}}
   Run it after the checks pass and before the PR opens (`--remote <name>` when the push does
   not go to `origin`); nothing runs it for you.
{{/unless}}
   A comment that says the evidence is behind means the head commit is unproven.
{{/unless}}
2. **Opening:** once the PR is open, add `do-not-merge` once if a check was not run, failed, or its
   output was not read. Do not re-add it on later pushes while it is still set; re-add it only if it
   was already removed and a later push adds code you have not verified. The **Merge gate**
   workflow fails while it is set.
3. **Review fixes:** commit them and run `/review` again on the new `HEAD`{{#if CLAUDE_CODE}} (a review mark
   is valid only for the head it reviewed){{/if}}. Do not post a trigger for a PR-side reviewer
   (`@codex review`, `@claude review`): it would repeat the fresh review on the same diff. An
   integration configured on the repository still reviews on its own triggers.
4. **Merging:** remove `do-not-merge` only after every relevant check passed on the final head
   commit. If asked to merge while it is set, say which checks are missing instead.

{{/if}}
## Documentation hygiene

When work lands or a milestone completes, update the docs in the same change set:

- `context/progress-tracker.md` — a dated entry: what shipped, the evidence, and what remains
  unverified. Use the status words local / merged / deployed / verified precisely.
- `context/build-plan.md` — remove or rewrite what is no longer open; add new gaps and blockers.
- `context/architecture.md`, `context/code-standards.md`, `context/library-docs.md` — when the
  change alters a boundary, a rule, or required library guidance. Update any app `AGENTS.md` that
  summarizes the changed rule.
{{#if HAS_UI}}
- `context/ui-registry.md` — through `/imprint` after any new UI component.
{{/if}}
- `.agents/skills-index.md` — regenerate with `{{RUNTIME}} scripts/skills/index.mjs` whenever a
  skill is added, removed, or its description changes. Never edit it by hand; docs-check fails
  while it is stale.

Before calling a feature done, scan the touched area for stale "TODO", "mock", "placeholder", or
outdated blocker notes; fix the ones this change made stale and list the others. Then run
`{{RUNTIME}} scripts/checks/docs-check.mjs`. It fails on a doc that names a file or package script
git knows was removed (`scripts/checks/stale-context.mjs`): fix the doc, or put
`<!-- stale-ok -->` on the line when the mention is meant.
