# agentic-boilerplate

Installs every plugin from [Agentic Boilerplate](https://github.com/geo318/startup-agentic-boilerplate) with one command. It has no code of its
own: it depends on the plugins below, and Claude Code installs them with it.

- `project-setup`
- `agent-guard`
- `navigation`
- `page-load`
- `skeleton`
- `data-access-audit`
- `security-audit`

```text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install agentic-boilerplate@agentic-boilerplate
```

The agent-guard hooks start in observe mode: they show what they would block and block nothing
until you switch them to strict. Each plugin's README says what it runs. None of them sends data
anywhere.

MIT licensed.
