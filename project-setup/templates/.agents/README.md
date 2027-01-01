# Project agent skills

Canonical skill directory for {{PROJECT_NAME}}. {{#if CLAUDE_CODE}}`.claude/skills/<name>` entries are symlinks into
here, so Claude Code and other agents read the same files. {{/if}}Upstream skills are recorded in
`skills-lock.json` by the skills CLI; project-adapted copies say so in their own header.

Root rules in [AGENTS.md](../AGENTS.md) and the [context entry points](../context/README.md) take
precedence over generic skill guidance.

## Load only what the task needs

Pick the skill from this index, read its `SKILL.md`, then follow only the references the current
operation needs. Never load every skill in a category or every reference a skill links.

For skills outside these common workflows, use the [complete skill catalog](skills-index.md).

{{#if HAS_UI}}
For visual design planning, redesigns, and Stitch screen briefs, use
[design-taste](skills/design-taste/SKILL.md). Its long reference is **not** for routine UI edits.

For any loading state, skeleton or placeholder, use [skeleton](skills/skeleton/SKILL.md): the page
itself with its values missing, each region loading on its own. For links, routes, loading
boundaries and lazy pages, use [navigation](skills/navigation/SKILL.md): one loading step per
click, nothing moving after the first paint.
{{/if}}
{{#if NEXTJS}}
For slow pages, Web Vitals regressions, or adding analytics, chat, ads, or heavy visuals to a public
page, use [page-load](skills/page-load/SKILL.md).
{{/if}}
## Workflow

See [root workflow guidance](../AGENTS.md#workflow-skills) for when to use project skills.
The [generated catalog](skills-index.md) lists their descriptions and entrypoints.

[Architecture](skills/architecture/SKILL.md) guides application code from the first implementation:
layer boundaries, SOLID, repositories, and source ownership. It also supports audits and refactors;
`architect` remains the planning workflow.

[Pin](skills/pin/SKILL.md) comes before a change to code that has no tests: it records what the
code does today in `pinned` tests, and `scripts/checks/pin-check.mjs` measures how much they pin.

[Strict tests](skills/strict-tests/SKILL.md) comes before writing or changing any test: few tests, red
first, each catching a real bug; `scripts/checks/test-proof.mjs` plants bugs to measure them.

[Worktree](skills/worktree/SKILL.md) makes and sets up a Git worktree for parallel work, so that it
runs its own code; `scripts/git/worktree.mjs` does the steps.

[Sweep](skills/sweep/SKILL.md) cleans up leftover processes, stale caches, and unused worktrees on request.

[Docker slim image](skills/docker-slim-image/SKILL.md) makes a production image as small as it can be
while the app still runs, measuring each step. Use it before writing or changing a Dockerfile.

[Regex builder](skills/regex-builder/SKILL.md) writes a new pattern with a builder library instead of a raw
regex: `ts-regex-builder`, `pregex`, or the language's own. Use it before adding or changing a regex.

[Security audit](skills/security-audit/SKILL.md) checks inputs, outputs, headers, exposed routes and
dependencies against the [security boundaries](../context/architecture/security.md): a checklist
with evidence, then findings. Load its fixes reference only when asked to fix.

[Scorecard](skills/scorecard/SKILL.md) scores the whole repository 1 to 10 per area with evidence,
plans the fewest fixes to 9 and 10, and writes `context/plans/scorecard.json`, whose numbers
its `scripts/ratchet.mjs` keeps from getting worse in CI.
{{#if HAS_DB}}

[Data access audit](skills/data-access-audit/SKILL.md) counts what each request costs: statements,
transactions, N+1 and repeated queries, reads that write{{#if HAS_UI}}, and browser requests after
hydration{{/if}}, against the [request-cost rules](../context/standards/database.md#request-cost). Load its
fixes reference only when asked to fix.
{{/if}}

## Libraries and domains

<!-- FILL: one bullet per installed library/domain skill, grouped by area (Tooling, Web, API & data, Mobile, AI, Payments & jobs): "`name` (upstream `owner/repo` or "project"): when to load it". -->

## Pruned on purpose

<!-- FILL: skills deliberately not installed because they conflict with the stack (e.g. "Prisma skills: project uses Drizzle"). Write "None." if nothing was pruned. -->
