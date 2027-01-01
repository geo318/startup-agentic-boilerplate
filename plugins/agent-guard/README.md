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
| One-way doors: package publish, deploys and infra applies, file and directory deletes outside disposable build output, dropping or resetting a data store, deleting a remote branch, sending mail or chat messages, payment APIs | ask |
| `git reset --hard`, `git clean`, `git stash drop`, edits to hook settings, removed blocks and lost assertions (`preserve-work`) | ask |
| Merging a PR; `git checkout`, `switch`, `restore`, `rm` or `branch -D` that can discard work; overwriting an existing file from the shell | caution: refused once with what to check, then the same command goes through. You are not prompted |
| MCP tools that send, delete, publish or pay (`send_message`, `trash_file`, …) | ask |

**Before a PR** a fresh reviewer and the tests have to agree the change is done:

- `/agent-guard:fresh-review` runs as a subagent that never saw the conversation that built the
  change, and records its review only when nothing critical is left. Where the skill cannot
  fork (`claude -p`), a session that edited nothing may record it too.
- `node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" proof --mark` runs the changed test files in a
  scratch worktree, then again with the branch's source changes taken out. At least one test
  has to fail without the change; a test that passes either way proves nothing, and each file
  that does is named. Each language's tests run with its own runner (pytest, `go test`,
  `cargo test`, rspec/minitest, Gradle/Maven, PHPUnit, `dotnet test`, `mix test`, `dart test`;
  JS/TS through `proofCommand`), and `--dry-run` shows how.
  It then plants up to 30 small bugs in the lines the branch changed, one at a time (a limit off
  by one, `&&` for `||`, a call left out, nothing returned), and the tests have to catch 80% of
  them (`--bugs`, `--min`). Every missed one is listed, and a new test file that catches none
  fails the proof. A bug an older test of the same file catches counts as caught, so nothing has
  to be tested twice. `test-proof-ignore: <why>` in a comment leaves a line out.

**Before writing tests**, `/agent-guard:strict-tests` has the agent list the bugs to catch from the
requirement, write one test at a time and see it fail first, work out expected values by hand, and
delete the tests that catch nothing.

**Before changing code that has no tests**, `/agent-guard:pin` has the agent record what the
code does today in tests named `*.pinned.*`, commit them alone, and measure them:
`node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" pin <source file>` runs the pins twice, then
changes the code under them one small step at a time in a scratch worktree (a comparison
flipped, `&&` for `||`, a number off by one) and lists every change the pins did not notice.
The test proof expects `pinned` tests to pass with and without the change, so a refactor with
its pins gets through the gate.

**Before the agent hands back** (Stop): on a changed working tree or branch, it runs the
project's lint and typecheck, and reads the session transcript for a passing test run after the
last code edit. A piped run (`npm test 2>&1 | tail`) hides the exit status, so it counts only
when the visible output shows the runner's own summary with nothing failing. It also reads the
branch's diff for tests that were skipped (`test.skip`, `xit`, `{ skip: true }`,
`@pytest.mark.skip`, `t.Skip`, `#[ignore]`, `@Disabled`, `markTestSkipped`, `Skip = "…"`,
`@tag :skip`, …), focused (`.only`) or deleted, in any language, the usual ways to make a red suite green without
fixing anything. It counts the checks left in each changed test file too: removing or commenting
out assertions, or swapping them for `expect(true).toBe(true)`, is reported as "2 of 3 assertions
gone", unless other tests in the change gained as many. An assertion made looser in place is not
seen. Each one is reported once: the agent restores it or says why it stays. `"off": ["weakened-tests"]`
turns that off.

New tests that cannot fail go back too (`weak-tests`, JS/TS and Python): a value compared with
itself, `expect(true).toBe(true)`, a test with no check, one that only checks that something is
defined, has a type or was called, and a snapshot of whatever came out. Each is reported once.
`"off": ["weak-tests"]` turns that off.

It also stops silent changes (`silent-change`). It compares the files this session's own tool calls
touched with how they were at the session's start. A deleted or moved file, a function, class, type
or top-level constant that is gone, or 20 or more existing lines removed or rewritten has to be
named in the agent's final message. What is not named goes back to the agent once: put it back if
nobody asked for it, or say it. You are never prompted. It cannot tell whether you asked, does not
see files a script wrote, and stays quiet about small rewrites. `"off": ["silent-change"]` turns it
off.

A tree that is unchanged since the last green run is skipped.

Commands come from `package.json` scripts (`lint`, `typecheck`, `test`, `test:changed`) with the
package manager picked from the lockfile. A project without those scripts gets only the checks
it has.

The first guarded tool call records the tracked working tree in Git without changing the stash list. Stop compares it with current files, including committed changes. Deleted or emptied files and net reductions of at least 20 lines and half the file prompt review. SubagentStop checks each worker against its own starting point. The guard never restores files automatically. It cannot attribute concurrent edits, catch every shell script or judge whether a feature still works.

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
them, such as `one-way-delete` or `pr-without-review`. `"evidence": true` is the one key not
shown: it turns on the [evidence comment](#evidence-comment-on-the-pr).

## Evidence comment on the PR

Off until you turn it on. With `"evidence": true` in `.claude/agent-guard.json`, the guard
carries the marks recorded for `HEAD` (the fresh review and the test proof) to your git remote
when the agent pushes or opens a PR: one commit on `refs/agent-evidence/<sha>`, which is no
branch and never merges. It goes to the remote the push goes to, never for a dry run and never
for a command the guard refuses. This is the plugin's only network use, and it talks to your
own remote only. After a push from a terminal, publish by hand:

```bash
npx @geo318/agentic-boilerplate evidence publish --only review,proof
```

A workflow in your repository then shows the reviewer what was recorded, in one comment that it
keeps up to date. It says so when the newest evidence is for an older commit:

```yaml
name: Evidence
on:
  pull_request:
    types: [opened, reopened, synchronize, ready_for_review]
permissions:
  contents: read
  pull-requests: write
jobs:
  comment:
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: geo318/startup-agentic-boilerplate/actions/evidence@main
        # with:
        #   require: review,proof   # fail the job when the head commit lacks one
```

Pin the action to a commit SHA if you want it fixed. Marks are recorded on the author's
machine, so the comment informs a reviewer; what CI ran itself is in the PR's checks.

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
- The Stop hook keeps the session it last sent back in `agent-guard-stop.sent`, so it checks
  every turn of a `/goal` and never sends the work back twice in a row.
- Only with `"evidence": true`: one `git push` of the marks to your own remote (see above).

Out of the box it makes no network requests and sends nothing anywhere. It needs Node 22 or
later.

Projects set up with `project-setup` already carry their own copy of these hooks in
`scripts/checks/`. The plugin sees that and stays out of the way, so it never runs twice.

## License

MIT
