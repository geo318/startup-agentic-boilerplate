# navigation

Instant, calm in-app navigation: one loading step, no layout shift, measured frame by frame.

This plugin ships one skill from [Agentic Boilerplate](https://github.com/geo318/startup-agentic-boilerplate). Claude loads it when a request
matches its description, or you can call it by name.

> Make in-app navigation instant and calm — a click paints the destination's own loading state at once, one loading step at most, nothing moves after the first paint, reads start on intent and page code is loaded ahead, with a short settle-in transition; measured frame by frame. Use when a click shows two loading screens, a plain or wrong frame before the page, a skeleton on every revisit, content that jumps after load, a full reload inside the app, when adding routes, links, loading boundaries or lazy pages, or when asked for smoother or "instant" navigation.

## Install

```text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install navigation@agentic-boilerplate
```

Or install everything at once with `/plugin install agentic-boilerplate@agentic-boilerplate`.

## What it runs

The skill is instructions only. It reads your code and runs your project's own commands when you
ask it to. It sends nothing anywhere and collects no data. Its bundled `scripts/measure.mjs` drives a local Chromium through Playwright, which you install in your project; it opens only the URLs in the flows file you give it.

## License

MIT. Source: [project-setup/templates/.agents/skills/navigation](https://github.com/geo318/startup-agentic-boilerplate/tree/main/project-setup/templates/.agents/skills/navigation).
