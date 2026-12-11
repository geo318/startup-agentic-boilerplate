# scorecard

Scores an existing repo 1 to 10 per area with evidence (security, tests, layering, SOLID/DRY/YAGNI, structure, docs), plans the fewest fixes to 9 and 10, and ratchets the numbers in CI.

This plugin ships one skill from [Agentic Boilerplate](https://github.com/geo318/startup-agentic-boilerplate). Claude loads it when a request
matches its description, or you can call it by name.

> Score an existing repository from 1 to 10 on security, tests, architecture and layering (BLL, DAL), design principles (SOLID, DRY, YAGNI), folder and file structure, correctness, static checks, dependencies, delivery and docs, each with evidence. Writes the scorecard, the smallest plan of fixes to get every area out of trouble, then to 9 and to 10, and a ratchet file of measured numbers that CI keeps from getting worse. Fixes no code. Use when adopting an existing codebase that has no scorecard yet, after finishing a plan phase, or when asked how healthy the repo is or for a score.

## Install

```text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install scorecard@agentic-boilerplate
```

Or install everything at once with `/plugin install agentic-boilerplate@agentic-boilerplate`.

## What it runs

The skill is instructions only. It reads your code and runs your project's own commands when you
ask it to. It sends nothing anywhere and collects no data. Its bundled `scripts/ratchet.mjs` runs the measuring commands written in your scorecard file and compares the numbers; the skill copies it into your project when you approve the plan.

## License

MIT. Source: [project-setup/templates/.agents/skills/scorecard](https://github.com/geo318/startup-agentic-boilerplate/tree/main/project-setup/templates/.agents/skills/scorecard).
