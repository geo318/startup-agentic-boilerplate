# Roadmap: from boilerplate to the check layer for coding agents

Status: draft, December 2026. Owner: @geo318.

## Why change direction

`@geo318/agentic-boilerplate` sets up a repo once. That makes it hard to grow:
about 1,000 npm downloads a month, no dependent packages, no outside contributors.

The neighbouring lanes are crowded:

- **Spec-driven planning** (plan → spec → tasks): GitHub Spec Kit, OpenSpec, BMAD-METHOD,
  Task Master, Kiro. Our `project-setup` from a plan sits here, and we would lose.
- **Rule sync across agents** (one source → CLAUDE.md, Cursor rules, Copilot files): rulesync,
  Ruler, AgentsMesh.

Almost nobody owns the step after those: **checking, on every commit, that an agent's context
is still true and that its work respects the architecture.** We already have the start of
this in `docs-check`, the Claude Code stop hook and the merge gate. That is the product.

## Positioning

> **agent-ready**: Lighthouse for coding-agent repos. Score any repo, keep its agent context
> true, and enforce its architecture, with failures sent back to the agent.

- Works on any repo, including ones set up with Spec Kit, BMAD, Ruler or a hand-written
  CLAUDE.md. No buy-in to our template.
- Runs continuously (CLI, git hook, GitHub Action, Claude Code stop hook), not once.
- Deterministic checks first. The LLM is used only where a rule cannot decide.
- Declare, don't dictate: we enforce the architecture the team declares. Presets are only
  starting points.
- The current `project-setup` skill becomes `agent-ready fix`: the way to raise a low score.

## Product shape

| Command | What it does |
| --- | --- |
| `npx agent-ready .` | Score the repo from 0 to 100 with a per-category breakdown and a fix list |
| `agent-ready check` | Same checks, exit code for CI and hooks, machine-readable output for agents |
| `agent-ready fix` | Run the existing `project-setup` flow to add or repair what's missing |
| `agent-ready where "<thing>"` | Answer "where does this code go?" from the architecture file (CLI and MCP tool) |
| `agent-ready arch infer` | Propose an architecture file for an existing repo from its import graph |
| `agent-ready badge` | Print the README badge for the current score |

### Score categories

1. **Context present**: AGENTS.md or CLAUDE.md, a code map, a test command, a dev loop.
2. **Context true**: links resolve, paths and commands named in docs exist, no placeholders,
   dependencies documented, docs not much older than the code they describe.
3. **Proof of done**: hooks installed, CI runs tests, merge gate, stop hook wired up.
4. **Architecture held**: declared boundaries respected, no deep imports, files in the right
   place, no god files, no cycles.
5. **Budgets**: always-loaded context within token budgets (from `token-audit.mjs`).

### Architecture file

One declarative file drives guidance before code is written, enforcement after, and drift
reports over time.

```yaml
# agent-ready.arch.yml
modules:
  billing: { path: src/modules/billing, public: index.ts }
  auth:    { path: src/modules/auth,    public: index.ts }
  shared:  { path: src/shared }
layers: [app, modules, shared]          # imports only flow downward
rules:
  - billing may import: [auth, shared]
  - no deep imports past a module's public file
placement:
  "db query":     modules/*/repo.ts
  "React hook":   modules/*/ui/hooks/
  "Elysia route": app/routes/
limits: { file_lines: 300, fn_complexity: 15 }
```

From it we generate:

1. **Guidance**: the "where do I change X?" map and scoped AGENTS.md rules.
2. **Enforcement**: import-graph checks (built on dependency-cruiser or similar, not a new
   parser), placement checks and size limits. In Claude Code, the stop hook returns each
   violation with a concrete fix hint.
3. **Drift**: new folders that belong to no module, new dependencies between modules, a
   growing `shared/`. Suggest updating either the code or the file.

## Milestones

Each milestone ends with something shippable and a check on whether to keep going.

### M0: Extract the checks (weeks 1–2)

- [ ] New package `agent-ready` (unscoped name is free on npm as of 2026-12-04) in this repo
      as a workspace, sharing code with `project-setup`.
- [ ] Move the logic in `project-setup/templates/scripts/checks/docs-check.mjs` into the
      package so it runs on any repo, not only on rendered templates.
- [ ] Scoring engine with the five categories, a human report and `--json` output.
- [ ] Works with no config on repos that only have CLAUDE.md or AGENTS.md.
- [ ] Fixture repos in `test/fixtures`: bare, Spec Kit, hand-written CLAUDE.md, our template.

**Exit:** `npx agent-ready .` runs on five real public repos and gives a score that matches
a human's judgement.

### M1: Public launch of the scorer (weeks 3–4)

- [ ] README badge (static first, then a dynamic endpoint).
- [ ] GitHub Action: score on every PR, comment the change, optional minimum score.
- [ ] `agent-ready fix` that hands off to the existing `project-setup` skill.
- [ ] Launch post: "We scored 50 popular repos for agent readiness", with the method published.
- [ ] Post to Hacker News, r/ClaudeAI, X; submit to awesome-claude-code and the Claude Code
      plugin marketplace.

**Exit (go/no-go):** within 30 days of launch, at least 300 repos have run it in CI or added
the badge. If not, stop new features and use the tool as a consulting lead generator.

### M2: Stale-context detection (weeks 5–7)

- [ ] Check that file paths, symbols and commands named in docs exist in the code.
- [ ] Staleness score from `git log`: a doc whose described code changed a lot since the doc
      was last edited.
- [ ] Code-map gaps: a new top-level module with no entry fails.
- [ ] Optional agent step: open a PR that fixes stale docs.

**Exit:** on our own apps, at least 80% of flagged issues are real (low false positives).

### M3: Architecture enforcement (weeks 8–12)

- [ ] `agent-ready.arch.yml` schema, validation and docs.
- [ ] Import-graph checks: layers, allowed module dependencies, deep imports, cycles.
- [ ] Placement and size checks.
- [ ] `agent-ready where` as a CLI command and an MCP tool.
- [ ] `agent-ready arch infer` for existing repos.
- [ ] Stop hook returns violations with fix hints.

**Exit:** run on two of our own Next.js + ElysiaJS apps and one outside repo; the agent fixes
most violations from the hint alone, without a human stepping in.

### M4: Presets and contributors (weeks 13–16)

- [ ] Plugin API for checks (`agent-ready-plugin-*`).
- [ ] Presets: Next.js app router, Elysia API, feature-sliced frontend, modular monolith,
      multi-tenant SaaS.
- [ ] CONTRIBUTING.md and 15+ "good first issue" checks.
- [ ] Architecture review skill: explains what a PR did to the structure.

**Exit:** first 5 outside contributors with merged PRs.

### M5: Proof (in parallel from M1)

- [ ] Benchmark: the same plan built by Claude Code in a bare repo vs. a repo scoring 90+.
      Measure test pass rate, rework and human interventions. Publish the method and raw data.

## Making money (hypotheses, in order)

1. **Consulting, now.** A fixed-price "make your repo agent-ready" service, with the score
   before and after as proof. The free tool and the badge generate leads.
2. **Career leverage.** Adoption and the benchmark count for more on a CV than any course.
3. **Paid team dashboard, only after the M1 gate passes.** Scores across all of an org's
   repos, trends, org-wide architecture policies, Slack alerts on drift. Priced per repo.
4. **Premium presets.** One-off purchase for full stack packs. Small, but quick to test.

The CLI, the GitHub Action and all checks stay MIT.

## Metrics

| Metric | Why it matters |
| --- | --- |
| Repos running it in CI | Real, continuous use |
| Badges in public READMEs | Spread without marketing |
| Dependent repos and packages | Ecosystem adoption |
| Outside contributors with merged PRs | Community health |
| False-positive rate on our own apps | Trust in the checks |

## Non-goals

- Another spec or planning framework. We integrate with Spec Kit, OpenSpec and BMAD.
- Another rule-sync tool. We write AGENTS.md and leave per-tool output to rulesync or Ruler.
- Our own import-graph parser.
- Checks that depend on an LLM to pass or fail. The LLM can explain or fix, not judge CI.

## Open questions

- Keep `@geo318/agentic-boilerplate` as the package for `fix`, or fold it into `agent-ready`?
- Dynamic badge hosting: GitHub Pages JSON, shields.io endpoint, or a small service?
- How should non-TypeScript repos be scored fairly in the architecture category?
