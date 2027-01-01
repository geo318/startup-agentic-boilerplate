# Skills

Installed skills are listed in [the generated index](skills-index.md). Read only guidance relevant to the task.
Official library documentation is sufficient unless an installed skill adds useful project guidance.

[Strict tests](skills/strict-tests/SKILL.md) comes before writing or changing any test: few tests, red first, each catching a real bug.

[Worktree](skills/worktree/SKILL.md) makes and sets up a Git worktree for parallel work, so that it runs its own code.

[Sweep](skills/sweep/SKILL.md) cleans up leftover processes, stale caches, and unused worktrees on request.

[Regex builder](skills/regex-builder/SKILL.md) writes a new pattern with a builder library instead of a raw
regex: `ts-regex-builder`, `pregex`, or the language's own. Use it before adding or changing a regex.

[Remember](skills/remember/SKILL.md) restores saved context at session start and saves a handoff on request.

[Scorecard](skills/scorecard/SKILL.md) scores the repository 1 to 10 per area and plans the fewest fixes; its `scripts/ratchet.mjs` keeps its measured numbers from getting worse in CI.
{{#if HAS_UI}}
[Design taste](skills/design-taste/SKILL.md) is optional for visual design plans; load the detailed reference only then.
{{/if}}
