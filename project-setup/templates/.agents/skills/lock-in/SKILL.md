---
name: lock-in
description: Turn a correction into a check that fails on its own the next time, instead of another line in AGENTS.md. Picks the cheapest deterministic form (a test, a lint or boundary rule, a guard rule, a docs-check), proves it red on the wrong version and green on the fix. Use when the developer corrects the agent, when the same mistake comes back, after /recover finds a local bug, or with "lock this in".
---

# Lock in

A line in AGENTS.md is something an agent can read and still skip. A check runs every time and
says pass or fail. Every correction should leave one behind.

## 1. Say what went wrong, as a check

Write one sentence: "This fails when …". It names something observable: a value a user sees, a
command that ran, an import, a file that changed. If you cannot write it, ask the developer what
"right" looks like before building anything.

## 2. Pick the cheapest form that catches it

Take the first that fits:

| What went wrong | Form | Where |
| --- | --- | --- |
| A behavior a user or caller sees | A test that uses it the way they do, with hand-worked expected values | next to the code{{#if HAS_UI}}; a screen flow goes in `scripts/verify/` (`/verify`){{/if}} |
| An import, a call or a pattern in code | A lint or boundary rule | the linter config{{#if TYPESCRIPT}}, `.fallowrc.json` for boundaries{{/if}} |
{{#if CLAUDE_CODE}}
| A command the agent ran, or a file it edited | A guard rule (`command`, `path` or `tool` pattern, `ask` or `deny`) | `.claude/agent-guard.json` → `rules` |
{{/if}}
| A doc that went stale or a missing doc row | A docs-check rule | `scripts/checks/docs-check.mjs` |
| Anything else | A small script that exits non-zero, run in CI | `scripts/checks/`, plus a CI step |

A comment in the code is not a check.

## 3. Prove it

1. Run it against the wrong version (revert the fix, or reproduce the mistake): it must fail,
   and its message must say what is wrong in words the next agent can act on.
2. Run it against the fix: it must pass.
3. For a test, commit and run `{{RUNTIME}} scripts/checks/test-proof.mjs`: it repeats both runs
   from a clean worktree.

## 4. Record

- If AGENTS.md already states the rule, end its line with what enforces it, so the line and the
  check do not drift. Do not add a new AGENTS.md line for something the check now enforces.
- Report: the sentence from step 1, the check, and both runs (red, then green).
