# security-audit

Audits untrusted input and exposure: injection, uploads, sessions, headers, config and advisories.

This plugin ships one skill from [Agentic Boilerplate](https://github.com/geo318/startup-agentic-boilerplate). Claude loads it when a request
matches its description, or you can call it by name.

> Audit how the app handles untrusted input and what it exposes - SQL and HTML injection, request validation, uploads, AI output, outbound fetches, sessions and CSRF, response headers and script policy, exposed development surface, production config guards, regex cost and dependency advisories. Produces a checklist with evidence, then findings by severity; fixes nothing unless asked. Use before a release, after adding an input, upload, AI output or outbound fetch, or when asked whether the app is safe.

## Install

```text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install security-audit@agentic-boilerplate
```

Or install everything at once with `/plugin install agentic-boilerplate@agentic-boilerplate`.

## What it runs

The skill is instructions only. It reads your code and runs your project's own commands when you
ask it to. It sends nothing anywhere and collects no data.

## License

MIT. Source: [project-setup/templates/.agents/skills/security-audit](https://github.com/geo318/startup-agentic-boilerplate/tree/main/project-setup/templates/.agents/skills/security-audit).
