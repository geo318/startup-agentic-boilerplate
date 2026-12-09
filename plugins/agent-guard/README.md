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

## Weekly summary

Once a week, at the start of a session, the plugin shows one sentence from that log, with one
ask for a star or feedback:

```text
agent-guard, last 7 days: sent the agent back 3 times (untested-edit 2, lint 1); denied 2
commands or edits (no-verify 2); asked before 1 risky action (force-push 1).
```

Each count is hook decisions: one send-back that failed lint and typecheck counts once, and
both rules show in the brackets. The first one comes a week after install, and a week with nothing logged shows nothing.
`node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" summary` prints it on demand (`--days 30` for a
longer window). To turn the weekly note off, add `"off": ["weekly-summary"]` to
`.claude/agent-guard.json`.

## Without the plugin

`npx skills add geo318/startup-agentic-boilerplate` installs the skills on their own, for any
agent the [skills CLI](https://github.com/vercel-labs/skills) supports. The hooks do not come
with them, so the three skills of this plugin say what to do instead: `audit` falls back to
`npx @geo318/agentic-boilerplate audit`, `fresh-review` reviews without recording a mark, and
`guard-report` points back here.

## Audit past sessions

`/agent-guard:audit` counts what these hooks would have caught in the Claude Code sessions
already on your machine: turns that ended after a source edit with no passing test run (no run,
a hidden result, or a failing run, and how often the last message still said the tests pass),
plus every command or edit the guard denies or asks about. It reads `~/.claude/projects`,
changes nothing and uses no network. The numbers lean low: unclear turns are left out and
listed as not counted.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/audit.mjs" --days 90 --project . --json
```

Without the plugin, `npx @geo318/agentic-boilerplate audit` runs the same script.

## What it runs and stores

- `audit` reads Claude Code's session logs and prints counts. It writes nothing.
- `git` read commands, plus `git add` and `git write-tree` into a private index file in the git
  directory, to fingerprint the working tree. Your real index is untouched.
- Your own lint and typecheck commands, in the project root.
- It appends one line per decision (time, rule, decision, mode) to `agent-guard.log` in the git
  directory. Commands, file contents and paths are not logged.
- The weekly summary keeps the time it was last shown in `agent-guard.summary`, next to the log.

It makes no network requests and sends nothing anywhere. It needs Node 22 or later.

Projects set up with `project-setup` already carry their own copy of these hooks in
`scripts/checks/`. The plugin sees that and stays out of the way, so it never runs twice.

## License

MIT
