## What and why

<!-- One or two sentences. Link the build-plan item or plan file. -->

## Existing code removed or refactored

<!-- Each removal, rename or rewrite of code that was there before, and who asked for it. "None" if none. -->

## Checks run locally

| Check | Result |
| --- | --- |
| `{{CMD_LINT}}` | |
{{#if TYPESCRIPT}}
| `{{CMD_TYPECHECK}}` | |
{{/if}}
| `{{CMD_TEST_CHANGED}}` | |
| `{{RUNTIME}} scripts/checks/docs-check.mjs` | |
| `{{RUNTIME}} scripts/checks/test-proof.mjs` (changed tests fail without the change) | |
| Runtime verification | <!-- what you exercised as a user, where; screenshots --> |

Skipped checks and why:

## Docs updated

- [ ] `context/progress-tracker.md` / `context/build-plan.md`
- [ ] Rule docs (`architecture`, `code-standards`, app `AGENTS.md`) if a boundary or rule changed

Add `do-not-merge` once after opening if any check above is unverified; remove it only after every relevant check passed on the final commit.
