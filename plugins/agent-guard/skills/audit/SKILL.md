---
name: audit
description: Count what the agent-guard hooks would have caught in the Claude Code sessions already on this machine - hand-backs with no passing test run, --no-verify, .env reads, secrets in edits, force pushes and one-way doors. Use when asked what the agent got away with, whether the guard is worth turning on, or for numbers to share.
---

# Audit past sessions

1. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/audit.mjs"` and show the report as it prints. It
   reads the session logs in `~/.claude/projects`, changes nothing and uses no network. If
   `${CLAUDE_PLUGIN_ROOT}` is empty, this skill was installed without the plugin: run
   `npx @geo318/agentic-boilerplate audit` instead, which is the same script.
   - `--days 90` widens the window (default 30).
   - `--project .` narrows it to the current project.
   - `--json` prints the same counts with no paths or commands, safe to paste elsewhere.
2. Read it for the user in two or three sentences:
   - "Handing back without proof" counts turns where the agent edited source code and stopped
     with no passing test run after its last edit. The three kinds mean different things: no run
     at all, a run whose result was hidden (piped through `tail` with no pass summary left in view, backgrounded), and a failing
     run. The line about the agent's last message is the one to point at: it said the tests pass
     with no run to show for it.
   - The guard table lists commands and edits the hooks deny or ask about, and how many of them
     ran.
   - The numbers lean low: unclear turns are left out and listed under "Not counted". Do not
     round them up or call them exact.
3. If the counts are not zero, say what turns them into live checks: the hooks in this plugin,
   which start in observe mode. Do not change the mode yourself.
4. Share nothing on the user's behalf. If they want to share the totals, give them the `--json`
   output and the link the report prints.
