# Testing

```bash
{{CMD_TEST}}
{{CMD_TEST_CHANGED}}
{{#if HAS_E2E}}
{{CMD_E2E}}
{{/if}}
```

<!-- FILL: the test runner(s) and any other test commands the stack defines (unit vs integration split, coverage). -->

## Conventions

- Colocate tests with the source: `name.unit.test.ts` for pure/unit tests,
  `name.integration.test.ts` for tests that need a database or network. No `__tests__` trees.
- Each test states one situation and asserts what a caller or user observes, not how the code is
  structured internally.
- Mock at architectural boundaries (the feature hook, the repository port, the HTTP client), not
  deep inside modules. Prefer dependency injection over module mocking.
- A bug fix lands with a test that fails without the fix, and new behavior with a test that fails
  without it. `scripts/checks/test-proof.mjs` takes the source change out and checks that, then
  plants bugs in the changed lines. It runs each language's tests with its own runner (JS/TS, pytest, Go, Rust, Ruby, JVM, PHP, .NET,
  Elixir, Dart; `--dry-run` shows how) and names code it cannot run; `--command` overrides.
- Code with no tests gets pins before it is changed (`/pin`): tests named `*.pinned.*` that
  record what it does today, committed alone. `scripts/checks/pin-check.mjs <source file>`
  changes the code under them and lists what they miss. The proof expects pins to pass with and
  without the change.
- A red test is fixed in the code, not by editing, skipping or deleting its assertion. When the
  expected behaviour really changed, the PR says so.{{#if TYPESCRIPT}}{{#unless OWN_LINTER}} Lint fails on `.skip` and `.only`
  (`noSkippedTests`, `noFocusedTests`).{{/unless}}{{/if}}
{{#if TYPESCRIPT}}
- Architecture rules live in config, not tests: boundary zones in `.fallowrc.json`, banned imports
  and globals in {{#if OWN_LINTER}}`oxlint.config.ts`{{else}}`biome.json`{{/if}} overrides. An exception is an inline
  `fallow-ignore-next-line` or {{#if OWN_LINTER}}`oxlint-disable-next-line`{{else}}`biome-ignore`{{/if}} comment with its reason, approved by the user —
  debt to shrink, never an example.
{{else}}
- Architecture rules that matter (import boundaries, forbidden calls) are enforced by a lint rule
  or a test, not prose. An exception carries a written reason and the user's approval — debt to
  shrink, never an example.
{{/if}}

## Few tests, each able to fail

A test earns its place when a realistic bug turns it red. Name that bug before writing it; if you
cannot, skip it. [strict-tests](../../.agents/skills/strict-tests/SKILL.md) has the steps: list the
bugs from the requirement, one test at a time, red first, then measure.

**Running them:** do not run e2e or integration tests before opening a PR unless explicitly asked;
run only the affected unit tests locally.

**Write a test when:**

- **A bug was fixed.** Reproduce it first and watch it fail. Fix the class of bug, not only the
  instance (test the sibling callers too).
- **An invariant exists.** Each invariant in `AGENTS.md` that code can break (tenant scoping,
  authorization, money in minor units, idempotent jobs) has one test that tries to violate it.
- **Logic branches or has edge cases:** parsing, state transitions, permissions, money, dates,
  retries. Cover the limits and the error path, not three happy-path variants.
- **A contract crosses a boundary:** a repository against the real database, an adapter against
  its port, a webhook or API payload shape. Integration tests, not mocks, prove these.
- **A user-critical flow spans layers** (sign-up, checkout, the main job of the product): one e2e
  per flow, happy path plus the single failure that costs the most. Not one per component.

**Rules:**

- The expected value is worked out by hand from the requirement. Never computed by the code under
  test, its helpers or the same formula, and never pasted back from a run.
- The input gives another answer when the likely bug is there.
- Your own modules run for real. Nothing is asserted about a mock except what was sent out
  through it.
- One test per behavior; a table of cases when only the data differs. Two tests that fail for the
  same bug are one too many.
- No test of a constant, type, default, getter, pass-through, wording, config or the framework,
  none that only checks that something exists or was called, and no snapshot of large output.
- Pick the lowest layer that can fail for the reason you care about.
- Deterministic: inject clocks, ids, and randomness. No sleeps, no order dependence, no live
  network or third-party calls outside a deliberately marked live script.

**What checks this:** {{#if AGENT_HOOKS}}the Stop hook sends back new tests that cannot fail (`weak-tests`) and tests
made weaker (`weakened-tests`). {{/if}}`test-proof.mjs` plants up to 30 small bugs in the lines the branch
changed; the tests have to catch 80%, and a new test file that catches none has to go. A changed
line that holds no bug to catch gets `test-proof-ignore: <why>` in a comment on it or above it.

## What counts as verified

Unit tests prove logic. They do not prove that a route is mounted at the path you think, that a
page renders, or that a migration applied. For those, exercise the running system and record what
you observed.
