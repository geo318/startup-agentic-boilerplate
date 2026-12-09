# agent-guard

Hooks for Claude Code that check what a coding agent runs and what it calls done. Part of
[Agentic Boilerplate](https://github.com/geo318/startup-agentic-boilerplate).

```text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install agent-guard@agentic-boilerplate
```

## What it checks

**Before a tool runs** (PreToolUse on Bash, Edit and Write):

| Rule | Decision |
| --- | --- |
| `git commit --no-verify` / `-n`, `git push --no-verify` | deny |
| An edit that contains a real-looking credential (private key, AWS, GitHub, OpenAI/Anthropic, Stripe, Slack, Google keys) | deny |
| Reading a real `.env` file with `cat`, `grep`, `source` and the like | deny |
| A force push | ask |
| A push to the default branch | ask |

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
  "testCommands": ["pnpm vitest run"]
}
```

Every key is optional. Set a command to `""` to turn that check off.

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
