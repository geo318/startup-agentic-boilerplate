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
summary. It asks before it installs anything. Full documentation:
[github.com/geo318/startup-agentic-boilerplate](https://github.com/geo318/startup-agentic-boilerplate).

MIT licensed.
