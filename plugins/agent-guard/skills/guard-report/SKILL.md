---
name: guard-report
description: Show what the agent-guard hooks blocked, asked about, or would have blocked in observe mode, counted per rule, and say whether the project is ready to switch to strict mode. Use when asked what the guard caught, whether to turn on strict mode, or which rules never fire.
---

# Guard report

1. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" report` from the project root and show the
   table as it prints. Each row is a rule, its decision (`deny`, `ask` or `block`), the mode it
   ran in, how often it fired and when it last fired.
2. Read it for the user in two or three sentences:
   - Rows in `observe` mode are what strict mode would have stopped. If the last week shows none
     that were false alarms, recommend strict mode: `/plugin configure agent-guard` and set
     mode to `strict`, or commit `.claude/agent-guard.json` with `{ "mode": "strict" }` so the
     whole team gets it.
   - A rule that has not fired in 60 days is noise; say so.
   - `No guard decisions logged yet.` means nothing tripped. That is a fine result, not an error.
3. Do not change any setting yourself. The user decides the mode.

If `${CLAUDE_PLUGIN_ROOT}` is empty, this skill was installed without the agent-guard plugin, so
there are no hooks and no log to report. Say so, and give the two commands that install it:
`/plugin marketplace add geo318/startup-agentic-boilerplate`, then
`/plugin install agent-guard@agentic-boilerplate`. For past sessions,
`npx @geo318/agentic-boilerplate audit` needs no plugin.
