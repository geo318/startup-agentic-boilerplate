# agent-guard

Hooks for Claude Code that check what a coding agent runs and what it calls done. Part of
[Agentic Boilerplate](https://github.com/geo318/startup-agentic-boilerplate).

```text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install agent-guard@agentic-boilerplate
```

## What it checks

**Before a tool runs** (PreToolUse on Bash, Edit, Write and MCP tools):

| Rule | Decision |
| --- | --- |
| `git commit --no-verify` / `-n`, `git push --no-verify` | deny |
| An edit that contains a real-looking credential (private key, AWS, GitHub, OpenAI/Anthropic, Stripe, Slack, Google keys) | deny |
| Reading a real `.env` file with `cat`, `grep`, `source` and the like | deny |
| Writing a review or proof mark by hand, or recording a review from the session that built the change | deny |
| `gh pr create` on a code change without a fresh review and the test proof for `HEAD` | deny |
| A force push | ask |
| A push to the default branch | ask |
| One-way doors: package publish, deploys and infra applies, `gh pr merge`, recursive deletes outside build folders, dropping or resetting a data store, deleting a remote branch, sending mail or chat messages, payment APIs | ask |
| MCP tools that send, delete, publish, merge or pay (`send_message`, `trash_file`, …) | ask |

**Before a PR** a fresh reviewer and the tests have to agree the change is done:

- `/agent-guard:fresh-review` runs as a subagent that never saw the conversation that built the
  change, and records its review only when nothing critical is left.
- `node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" proof --mark` runs the changed test files in a
  scratch worktree, then again with the branch's source changes taken out. At least one test
  has to fail without the change; a test that passes either way proves nothing.

**Before the agent hands back** (Stop): on a changed working tree or branch, it runs the
project's lint and typecheck, and reads the session transcript for a passing, unpiped test run
after the last code edit. A tree that is unchanged since the last green run is skipped.

Commands come from `package.json` scripts (`lint`, `typecheck`, `test`, `test:changed`) with the
package manager picked from the lockfile. A project without those scripts gets only the checks
it has.

## Modes

The plugin starts in **observe** mode: nothing is blocked. You see a short note when a rule
would have blocked, and every decision is logged. Asks still ask. Run `/agent-guard:guard-report`
to see the counts, then switch to **strict** when the log looks right:

- for yourself: `/plugin configure agent-guard@agentic-boilerplate`, set `mode` to `strict`
- for the whole team: commit `.claude/agent-guard.json`

```json
{
  "mode": "strict",
  "defaultBranch": "main",
  "lint": "pnpm lint",
  "typecheck": "pnpm typecheck",
  "test": "pnpm test",
  "testCommands": ["pnpm vitest run"],
  "proofCommand": "pnpm vitest run {files}",
  "rules": [
    { "name": "no-prod-db", "command": "--db-url\\s+\\S*prod", "decision": "deny",
      "reason": "Never touch the production database from a session." }
  ],
  "off": ["one-way-delete"]
}
```

Every key is optional. Set a command to `""` to turn that check off. A rule matches `command` (a
Bash command), `path` (a file an edit writes) or `tool` (a tool name) as a regular expression,
and asks or denies. When you correct the agent about a command it ran or a file it touched, add
a rule here instead of another line in `CLAUDE.md`. `off` takes rule names as the report prints
them, such as `one-way-delete` or `pr-without-review`.

## What it runs and stores

- `git` read commands, plus `git add` and `git write-tree` into a private index file in the git
  directory, to fingerprint the working tree. Your real index is untouched.
- Your own lint and typecheck commands, in the project root.
- It appends one line per decision (time, rule, decision, mode) to `agent-guard.log` in the git
  directory. Commands, file contents and paths are not logged.

It makes no network requests and sends nothing anywhere. It needs Node 22 or later.

Projects set up with `project-setup` already carry their own copy of these hooks in
`scripts/checks/`. The plugin sees that and stays out of the way, so it never runs twice.

## License

MIT
