# Roadmap: users before features

Status: agreed, 2026-12-09. Owner: @geo318.

## Direction

Ship the guard and the gate as a one-command Claude Code plugin that starts in watch-only mode.
Get 10 outside users and real catch data before building anything bigger. `project-setup` stays
as the full setup, and a readiness score stays a free side feature.

- **Goal:** 1,000 GitHub stars by mid-June 2027. From 1 star and no audience that is a stretch.
  300 stars with 30 outside users who kept it is still a useful result.
- **The bet:** a stop hook that blocks "done" is already a commodity, so features alone will not
  win. An easy install, published catch data, the pre-PR gate and skills that measure their own
  result can.
- **Order of work:** every milestone ends with a count of outside users, not only a list of
  things built. If a gate is missed, building stops and the next two weeks go to users and
  distribution only.

## Why this direction

Checked on 2026-12-09:

- **The in-loop gate is not an open gap.** GitHub's `stop-hook` topic lists 38 repos, and the
  largest has 12 stars. One of them already ships a Stop hook, CLI, receipts, a GitHub Action
  and 12 agents, with almost no stars. Claude Code's own `/goal` re-checks a condition after
  every turn. Readiness scorers are just as crowded (Factory, Kodus, `agentready`), and the
  `agent-ready` name is taken.
- **There are almost no outside users yet.** npm shows 1,108 downloads for Nov 8 to Dec 7, and
  538 of them fell on the two release days. The rest is about 20 a day, a level mirrors, bots
  and our own CI can produce. 1 star, 0 forks, no issue or PR from anyone else.
- **What breaks out installs in one command and makes one sharp claim.** TDD Guard (2.4k stars)
  and Superpowers (329k stars) are both `/plugin install`.
- **One-time boilerplate sales are fading**, so the boilerplate is not the product to sell.

## Two audiences, one claim

The claim: agents work from true context and cannot hand off unproven work.

| | New projects | Existing codebases |
| --- | --- | --- |
| Problem | Starting right, so the agent does not invent structure | Letting agents into old code without breaking it |
| Entry point | `project-setup` from a plan | Adopt mode: fits around the repo, judges only changed code, guard starts watch-only |
| What they give back | Stars, word of mouth, installs | Pilots, case studies, paid setup and support |
| Where to reach them | Show HN, r/ClaudeAI, plugin and skill listings | Direct outreach, the pilots, the benchmark post |

One headline and one README, with two "start here" paths. Until other languages are covered we
say "existing JavaScript and TypeScript codebases". For large repos the adopt flow recommends an
optional code-graph MCP server (default `codebase-memory-mcp`, MIT) and does not build one.

## Milestones

Each milestone ends at a gate. Dates are targets for one person.

### M1: Validate (Dec 10 to Dec 27, 2026)

- [x] Merge `feat/agent-guard-hooks`: PreToolUse guard, pre-PR review gate, test evidence in the
      Stop hook, watch-only mode, `--report` (PR #25).
- [x] Release it to npm (0.1.12).
- [x] Count real installs anonymously, with an opt-out and a public total (PR #26). Counting
      starts with the next npm release.
- [ ] Pick the name, so the repo and the package are renamed once.
- [ ] Run the guard in watch-only mode on our own repos for two weeks and keep the `--report`
      numbers.
- [x] Prototype `audit`: read past Claude Code session logs and report how often the agent
      claimed "done" with no passing test run, tried `--no-verify`, or read `.env`
      (`npx @geo318/agentic-boilerplate audit`, `/agent-guard:audit`).
- [ ] Run `audit` on our own machines and on two testers' machines, and fix what it miscounts
      before the numbers are published.
- [ ] Recruit 10 outside testers one by one: people who post about agents faking "done" on
      r/ClaudeAI, in Claude Code discussions, and authors of stop-hook posts.
- [ ] Archive `feat/agent-runtime-m1`; keep its benchmark harness (`scripts/fp602-benchmark`).
- [ ] Benchmark: the same plan built with and without the gate, with the method and raw data
      published. Pulled forward from M4; runs start Dec 10 (`bench/gate`).
- [x] Add `FUNDING.yml` for GitHub Sponsors and Buy Me a Coffee (PR #27).
- [ ] Enroll in GitHub Sponsors and confirm the Buy Me a Coffee page, so the links resolve.
- [ ] Turn on Discussions and GitHub Releases.

**Gate:** 10 outside people installed it, and 5 of them said what it caught or why they
removed it.

### M2: Plugin and front door (Dec 28, 2026 to Jan 31, 2027)

- [x] Hooks read one config file at run time, so nothing has to be rendered into the project
      (the plugin's `gate.mjs` reads `.claude/agent-guard.json` and `package.json`).
- [x] Package the guard and the Stop evidence check as a Claude Code plugin, watch-only by
      default, and publish this repo as a plugin marketplace (PR #28).
- [x] Add the pre-PR review gate to the plugin, with a fresh-review skill and the test proof.
- [x] The five verification rules: test proof (tests fail without the change), fresh reviewer
      that records its own mark, one-way doors ask, `/verify` with a feature map, `/lock-in`.
- [ ] Submit the plugins to the official directory (needs an icon).
- [ ] Release `audit`: after the miscount fixes from M1, with our own numbers in the README.
- [x] Make `navigation`, `skeleton`, `page-load`, `data-access-audit` and `security-audit`
      installable on their own as plugins (PR #28).
- [x] Confirm the same skills install with `npx skills add`, and fix the layout if they do not
      (9 skills found; the guard's three say what to do without the plugin).
- [x] Rewrite the README around the gate, with two start paths: new project and existing
      codebase (PR #27).
- [x] A short GIF in the README: a scripted session against the real plugin (`scripts/demo.mjs`).
- [ ] Add our own catch numbers and an example repo to the README.
- [x] Print a weekly catch summary from the guard log, with one ask for a star or feedback.
- [x] Add a Windows CI job. It found real bugs, now fixed: the guard did not read Windows
      paths, `install` needed Developer Mode for its links, and `deps-audit`, `token-audit` and
      the plugin build broke on `.cmd` files and backslashes.

**Gate:** 100 stars, 10 outside users still have it on after two weeks, wrong blocks under 5%.
If this gate is missed twice, treat the project as a portfolio piece and a source of consulting
leads, and stop adding features.

### M3: Launch and the PR side (Feb 1 to Mar 14, 2027)

- [x] GitHub Action that checks the evidence for the PR's head commit and posts one comment for
      the reviewer, with the `/verify` screenshots. Scaffolded projects only so far.
- [x] Evidence comment for plugin users: opt-in publish from the plugin (`"evidence": true`)
      and a reusable action (`actions/evidence`), which this repository runs on its own PRs.
- [ ] Try the evidence comment on a real pull request with screenshots (public and private).
- [x] Monthly update PR: bumps the package, runs `sync`, carries the changelog. Never
      auto-merged.
- [ ] Run the monthly update workflow in a real project (it is covered by tests on its parts,
      and has not opened a pull request on GitHub yet).
- [x] Codex adapter: the `Stop` hook and the guard, through `.codex/hooks.json`.
- [ ] Run the Codex adapter inside Codex and fix what its real payloads break.
- [x] A "use with" page and preset for Superpowers, Spec Kit and `/goal`
      ([docs/use-with.md](use-with.md), `agentic-boilerplate with <tool>`). Found on the way:
      under `/goal` the Stop hook skipped its checks after the first turn; fixed.
- [ ] Run each pairing for real (Superpowers, Spec Kit, a `/goal` session) and fix what differs.
- [x] Recommend an optional code-graph MCP server in the adopt flow for large repos.
- [ ] Launch post built on audit data from us and the testers, with their consent: Show HN,
      r/ClaudeAI, newsletters.
- [x] The comparison itself: six stop-hook gates through the same fifteen sessions, ours
      included ([bench/compare](../bench/compare/RESULTS.md)). It found a hole in ours
      (`npm test || true` counted as a pass; fixed) and one case we still lose (skipped tests).
- [ ] Publish the comparison post built on those results.
- [x] Stop on tests the session skipped, focused or deleted, the case the comparison showed
      we lost (`weakened-tests`, reported once per finding). Since then also on checks taken out of
      a test that is still there.
- [ ] Three free setup pilots on other people's existing codebases, written up as case studies.

**Gate:** 400 stars, 30 outside users kept it, 3 pilots done.

### M4: Proof and depth (Mar 15 to Jun 13, 2027)

- [x] Stale-context checks: paths and commands named in docs exist, and docs much older than the
      code they describe are flagged. Built early, in December 2026: `stale-context.mjs` inside
      `docs-check`, and `npx agentic-boilerplate stale` for any git repository. Run by us on eight
      public repositories (four real stale references, four kinds of false alarm fixed). Not yet
      run by an outside user.
- [x] A skill that writes tests pinning down current behavior before an agent changes old code.
      Built early, in December 2026: `/pin` with `pin-check.mjs`, which changes the code under
      the pins and counts what they notice; in the templates and in the agent-guard plugin.
      Tried by us on one old library (minimist: 7 quick pins noticed 30 of 40 changes, its own
      suite 38 of 40). Not yet used by an agent on a real task.
- [ ] One new skill or check a month, each with a script that measures its result.
- [ ] Paid setup offer backed by the case studies, and a support line in the README.
- [ ] Pick the next build from user requests: architecture checks, more agents or team features.
- [ ] Decide on a team tier.

**Gate:** 1,000 stars (stretch), 3 case studies, first paid work.

## Keeping users

1. **A weekly catch summary** from the guard log: "Last week: 3 handoffs sent back, 2
   `--no-verify` attempts blocked, 1 `.env` read denied."
2. **The PR evidence comment**, seen by the reviewer on every agent PR.
3. **A monthly update PR** with the changelog in its body.
4. **A docs-fix PR when docs drift**, from the existing docs-audit routine.
5. **A monthly release** with one new skill or check and a short post.

No telemetry beyond the anonymous counts: one empty request, no data, opt out with
`DO_NOT_TRACK=1`.

## Making money

The plugin, the CLI, the Action and every check stay MIT. Nothing is sold before there are case
studies.

1. **Paid setup**, after three free pilots: "Guard and gate your repo in a week". Pilots in M3,
   paid in M4.
2. **Paid support for teams**: a support line and priority fixes. M4.
3. **Team tier**: one policy across an org's repos and PR evidence across repos. Only when
   retained teams ask for it.
4. **Paid packs**: stack-specific skill and check sets, if pilots keep asking for one stack.
5. **GitHub Sponsors and Buy Me a Coffee**: set up in M1, expected to bring close to nothing
   below a few thousand stars.

## Metrics

| Metric | 2026-12-09 | Mid-June 2027 | Where to read it |
| --- | --- | --- | --- |
| GitHub stars | 1 | 1,000 stretch, 300 base | Repo |
| Outside users who kept it two weeks or more | 0 known | 50 | Testers, Discussions, issues |
| Issues and discussions from other people | 0 | 30 | Repo |
| npm downloads on non-release days | About 20 a day | 100 a day | npm |
| Counted installs, setups and syncs | Not counted yet | Tracked, no target yet | `agentic-boilerplate stats` |
| Wrong blocks | Not measured | Under 5% | `--report` log and tester reports |
| Outside contributors with merged PRs | 0 | 5 | Repo |

## Risks

- **The agents build it in.** `/goal` already re-checks a condition every turn. Be the
  deterministic layer their hooks call, and own the data on what agents get wrong.
- **The idea is a commodity.** Anyone can write a 50-line stop hook. The lead comes from install
  ease, low wrong-block rates and published proof.
- **A launch falls flat.** Three separate angles (audit data, benchmark, self-measuring skills)
  give three tries.
- **Wrong blocks and slow hooks.** Either one gets the plugin removed. Watch-only first, a time
  budget, and a one-line way to turn off each check.
- **Trust.** Hooks run on developers' machines. Keep npm provenance, keep zero dependencies,
  never auto-merge updates.
- **One person's time.** Nothing in a milestone starts before the previous gate passes.

## Non-goals

- Another spec or planning framework. We work beside Spec Kit, OpenSpec, BMAD and Superpowers.
- Another rule-sync tool. We write AGENTS.md and leave per-tool output to rulesync or Ruler.
- A readiness score as the product, or a hosted dashboard before teams ask for one.
- Our own code graph or import-graph parser.
- Checks that depend on an LLM to pass or fail. The LLM can explain or fix, not judge CI.
- Architecture enforcement (`arch.yml`), a check plugin API and adapters beyond Codex, until
  users ask. The earlier design for these is in this file's git history.

## Open decisions

- The name. `agent-ready` is taken. On npm on 2026-12-09, `stopgate`, `verigate` and
  `gatekeep-ai` were unclaimed; a scoped name under `@geo318/` always works.
- One repo that publishes both the plugin and the npm package, or two.
- Who the first 10 testers are.
