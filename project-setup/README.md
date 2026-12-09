# project-setup

A skill that turns a product plan, or an existing JavaScript or TypeScript codebase, into a
repository coding agents can build in: `AGENTS.md` and scoped rules, routed context docs, a build
plan, executable checks, git hooks, CI and Claude Code hooks. Structure is rendered by a script
with no dependencies; the agent writes only the prose that needs judgement, from your plan.

Run it with `/project-setup ./plan.md`. In an existing repo it detects the stack and adopts it
instead of overwriting.

## Install

As a Claude Code plugin:

```text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install project-setup@agentic-boilerplate
```

As an npm package, for Codex and other agents:

```bash
npm i -D @geo318/agentic-boilerplate
npx agentic-boilerplate install .
```

## What it runs

Node scripts in `scripts/` that read your repo and write files into it after you confirm the
summary. It asks before it installs anything.

Anonymous usage count: the first time it runs on a machine, on a project's first render and on
each applied sync, `scripts/usage-count.mjs` downloads one small file from this repository's
`counters` GitHub release (github.com, redirected to githubusercontent.com). The request carries
no query, body or identifier; GitHub's public download count is the whole record. It shows a
one-time notice first and records that it did in `~/.config/agentic-boilerplate/`. It is off in
CI, in test runs, with `DO_NOT_TRACK=1`, `AGENTIC_BOILERPLATE_TELEMETRY_DISABLED=1` or
`AGENTIC_BOILERPLATE_COUNT=0`, and for one run with `--no-count`. Full documentation:
[github.com/geo318/startup-agentic-boilerplate](https://github.com/geo318/startup-agentic-boilerplate).

MIT licensed.
