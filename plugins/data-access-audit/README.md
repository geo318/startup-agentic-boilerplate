# data-access-audit

Measures what each request costs: queries, round trips, N+1, waterfalls and cold starts.

This plugin ships one skill from [Agentic Boilerplate](https://github.com/geo318/startup-agentic-boilerplate). Claude loads it when a request
matches its description, or you can call it by name.

> Measure what each request costs (statements, round trips, transactions, N+1, reads that write, connections held across network calls, browser waterfalls, cold-start imports) and report findings by cost; fixes nothing unless asked. Use when pages are slow, before a release, after adding a read path, repository method or page, or when asked about N+1 or waterfalls.

## Install

```text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install data-access-audit@agentic-boilerplate
```

Or install everything at once with `/plugin install agentic-boilerplate@agentic-boilerplate`.

## What it runs

The skill is instructions only. It reads your code and runs your project's own commands when you
ask it to. It sends nothing anywhere and collects no data.

## License

MIT. Source: [project-setup/templates/.agents/skills/data-access-audit](https://github.com/geo318/startup-agentic-boilerplate/tree/main/project-setup/templates/.agents/skills/data-access-audit).
