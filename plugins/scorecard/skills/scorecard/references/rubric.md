# Scorecard rubric

## Contents

- [How to read a band](#how-to-read-a-band)
- [SEC: Security](#sec-security)
- [TST: Tests](#tst-tests)
- [ARC: Architecture and layering](#arc-architecture-and-layering)
- [DES: Design principles](#des-design-principles)
- [STR: Structure and naming](#str-structure-and-naming)
- [COR: Correctness and error handling](#cor-correctness-and-error-handling)
- [STA: Static checks and code health](#sta-static-checks-and-code-health)
- [DEP: Dependencies](#dep-dependencies)
- [DEL: Delivery and CI](#del-delivery-and-ci)
- [DOC: Docs and agent context](#doc-docs-and-agent-context)
- [PRF: Performance and request cost](#prf-performance-and-request-cost)
- [Report template](#report-template)

## How to read a band

An area scores the highest band whose criteria all hold. Each band includes every band below
it. A cap is a ceiling set by a single fact, and it overrides the bands. Numbers such as
duplication percentages are as the project's tool reports them; say which tool. Where a
threshold does not fit the stack, say what you used instead and why.

| Score | Band | Meaning |
| --- | --- | --- |
| 1–2 | Hell | Dangerous or broken now. Every change is a gamble. |
| 3–4 | Fragile | Works by luck. Problems are known to no one or ignored. |
| 5–6 | Workable | The basics exist. Gaps are known but nothing enforces the rules. |
| 7–8 | Solid | Rules are followed and mostly enforced by tools. |
| 9 | Exemplary | Everything that can be checked is checked in CI. Only polish is left. |
| 10 | Done | Nothing reasonable is left to add, and the checks prove it. |

## SEC: Security

**Measure:** the `security-audit` skill's checklist when that skill is
installed, otherwise its rows here: SQL and HTML sinks, URL and redirect schemes, request
bounds, uploads, outbound fetches, sessions and CSRF, headers, exposed dev surface, production
config. Run the dependency audit for the lockfile (`npm audit --omit=dev`, `pnpm audit --prod`,
`pip-audit`, `govulncheck`, `cargo audit`). Scan for secrets in tracked files and in history
(`gitleaks detect` when installed, else a search for key shapes). Check whether `.env` is tracked.

**Caps:** a live secret in tracked files or history: 2. A reachable critical or high advisory,
injection, or authorization bypass: 4.

| Score | Holds when |
| --- | --- |
| 1–2 | Secrets are committed, or injection or auth bypass is reachable, or writes need no auth. |
| 3–4 | Known reachable vulnerabilities or advisories. Validation is ad hoc. |
| 5–6 | Nothing known is reachable. Most inputs are validated. Advisories are triaged by hand. |
| 7–8 | Every checklist row passes or does not apply. The dependency audit runs in CI. Push protection or a hook blocks secrets. |
| 9 | Plus headers and a script policy. One SQL layer and one fetch guard, enforced by lint or tests. Uploads and AI output are validated, with tests. |
| 10 | Each security rule has a test that fails without it. No row is "not covered". |

## TST: Tests

**Measure:** run the suite twice and record pass or fail, time, and any test that changed
result. Count test files against source modules. List the critical paths (auth, money, data
writes, the main user flow) and the tests that cover each. Measure what the tests notice: use
`pin-check` where present, otherwise five hand mutations in critical modules, counting how many
turn a test red. Find skipped or focused tests (`.skip`, `.only`, `xit`, `@pytest.mark.skip`,
`t.Skip`, `#[ignore]`, `@Disabled`). Report coverage only when the project already measures it.
Read the last ten fix commits: does each carry a test?

**Caps:** no tests: 1. The suite cannot run or is red on the default branch: 3. Fewer than half
the mutations caught: 5. Skipped or focused tests on the default branch: 6.

| Score | Holds when |
| --- | --- |
| 1–2 | No tests, or the suite cannot run. |
| 3–4 | Runs but red or flaky, or tests only trivia while critical paths are untested. |
| 5–6 | Green. Critical paths have some tests. At least half the mutations are caught. Many tests assert mocks or implementation details. |
| 7–8 | Each critical path is tested at the right level (integration for data access, end to end for the main flow). Three in four mutations are caught. Tests run in CI on every PR. Nothing is skipped. |
| 9 | Nine in ten mutations caught in critical modules. The suite is deterministic and fast enough to run on every push. Fixes carry regression tests. |
| 10 | A gate proves a changed test fails without the change. No flaky result in three runs. Every invariant has a test or check. |

## ARC: Architecture and layering

Presentation, business logic (BLL: use cases and domain rules) and data access (DAL:
repositories and adapters). The `architecture` skill holds the
responsibility table when it is installed.

**Measure:** trace one read and one write from entry point to storage, naming each file's
layer. Search for ORM, SQL, HTTP-client and vendor-SDK imports outside their adapters, and for
business rules in routes, handlers or UI. Count import cycles between modules (fallow, madge,
dependency-cruiser, `go vet`, import-linter). Check whether lint or boundary rules enforce any
of it.

**Caps:** business rules in UI or routes and queries in handlers, across most features: 3.
Import cycles between modules: 6.

| Score | Holds when |
| --- | --- |
| 1–2 | No layers. Any file queries, calls out and renders. A change ripples everywhere. |
| 3–4 | Layers exist by name and are crossed routinely: routes query, UI holds rules. |
| 5–6 | One request path is mostly followed, with a few shortcuts. Nothing enforces it. |
| 7–8 | Dependencies point inward. Persistence and SDKs live only in adapters. Modules talk through public entries. No cycles. |
| 9 | Boundaries are enforced by tooling in CI, with zero violations. |
| 10 | Plus each module's owner is in a code map, transactions open in use cases, and workers reuse the use cases. |

## DES: Design principles

SOLID, DRY (one home for each piece of knowledge, not "no repeated lines"), YAGNI, KISS.

**Measure:** duplication percentage and the largest clones (fallow, jscpd, pylint
`duplicate-code`, PMD CPD). Count unused files, exports and dependencies (fallow, knip,
vulture, staticcheck, `cargo udeps`). Find god modules: files over 500 lines that change for
several reasons. Find abstractions with one implementation that are not at an I/O boundary
(factories, base classes, registries, options nobody sets). Find a rule, schema or constant
defined in more than one place, and check whether the copies agree.

**Caps:** duplication over 10%: 4. A business rule with two copies that already disagree: 4.

| Score | Holds when |
| --- | --- |
| 1–2 | Copy and paste is the reuse mechanism. God files. Dead code everywhere. |
| 3–4 | Duplication 5–10%. Several god modules. Speculative layers with one user. |
| 5–6 | Duplication 3–5%. Some dead code. A few single-responsibility breaks. |
| 7–8 | Duplication under 3%. No unused exports or files. Abstractions only at real seams (two implementations or an I/O boundary). |
| 9 | Duplication under 2%. Dead code and duplication checked on new code in CI. Each rule and schema has one home. |
| 10 | New duplication, dead code and complexity are held at zero by CI. |

## STR: Structure and naming

The folder and file layout. The architecture skill's `references/layouts.md` has layouts
that hold.

**Measure:** the tree to depth three. Is code grouped by feature or ownership, or by technical
type only? Find the twenty largest files (`git ls-files | xargs wc -l | sort -n | tail -20`).
Find dumping grounds (`utils`, `helpers`, `common`, `misc`, `shared` with unrelated contents),
mixed naming styles, test placement, root config sprawl, and committed generated or vendored
files. Pick one feature and check whether you can find all of it from the tree alone.

**Caps:** a feature's files spread over more than three unrelated top-level folders, for most
features: 4.

| Score | Holds when |
| --- | --- |
| 1–2 | A flat dump or random nesting. Dead folders. Naming varies by file. |
| 3–4 | Grouped only by technical type (`controllers/`, `services/`, `utils/` for everything). Large dumping grounds. Mixed naming. |
| 5–6 | Mostly one consistent scheme. A few dumping grounds. Some files over 500 lines. |
| 7–8 | Grouped by ownership. Naming is consistent. Tests are placed by one policy. No dumping grounds. Few files over 400 lines. |
| 9 | File naming and placement rules are enforced by lint. A code map matches the tree. |
| 10 | Where a new feature goes is clear from the docs alone, and the checks hold it there. |

## COR: Correctness and error handling

**Measure:** schema validation at every trust boundary (requests, webhooks, queue messages,
env, external responses). Swallowed errors (`catch {}`, `except: pass`, ignored error returns,
promises with no handler). Errors that lose their cause. Type strictness (TS `strict`, mypy or
pyright strict) and a count of escapes (`any`, `as`, `!`, `ts-ignore`, `type: ignore`,
`nolint`, `unsafe`). Retries and webhooks: are they idempotent? Do failures reach logs or an
error tracker with context? Money stored as integers, time in UTC.

**Caps:** swallowed errors on write paths: 4. A typed language with the checker off or not
strict: 6.

| Score | Holds when |
| --- | --- |
| 1–2 | Bad input crashes it. Errors are swallowed. No types. |
| 3–4 | Validation is sporadic. Many escapes. Failures are invisible in production. |
| 5–6 | Most entry points validate. The type checker is on. Errors are logged. |
| 7–8 | Every boundary is validated with schemas. Types are strict with few escapes. Errors are mapped in one place. Failures are observable with context. |
| 9 | Escapes are counted and ratcheted. Retries are idempotent, with tests. |
| 10 | No unexplained escape. The failure modes are tested. |

## STA: Static checks and code health

**Measure:** lint errors and warnings across the whole repo, not only changed files. Typecheck
errors. Is a formatter configured, and is it clean? Count functions over the complexity limit
(cognitive 30 or cyclomatic 15, by the project's tool), lint suppressions, and
`TODO`/`FIXME`/`HACK` comments. Do lint and typecheck run in CI, in a pre-push hook, or at the
agent's stop?

**Caps:** no linter: 3. Lint or typecheck red on the default branch: 4.

| Score | Holds when |
| --- | --- |
| 1–2 | No linter or formatter, or thousands of errors. |
| 3–4 | A linter exists but is red. Suppressions everywhere. |
| 5–6 | Green with a loose config, or strict with a known baseline of errors. Formatter on. |
| 7–8 | A strict config, green. Few complexity hotspots. Runs in CI and before push. |
| 9 | Suppressions and complexity are ratcheted. Changed files are linted as a gate. |
| 10 | No suppression without a written reason. A complexity budget is enforced. |

## DEP: Dependencies

Hygiene. Whether an advisory is reachable is scored under SEC.

**Measure:** is a lockfile committed? List outdated majors (`npm outdated`, `pip list
--outdated`, `go list -m -u all`). Find unused dependencies. Find two libraries doing one job
(two HTTP clients, two date libraries, two test runners). Find runtime dependencies that belong
in dev. Is an update bot (Dependabot, Renovate) configured? Find packages that are deprecated or
have no release in years.

**Caps:** an application with no lockfile: 4.

| Score | Holds when |
| --- | --- |
| 1–2 | No lockfile. Several majors behind. Deprecated packages in the core. |
| 3–4 | A lockfile, but unused and duplicate libraries pile up. No one updates. |
| 5–6 | Updates happen by hand. A few unused or duplicate libraries. |
| 7–8 | An update bot. No unused dependencies. One library per job. |
| 9 | Unused-dependency and audit checks in CI. Majors at most one behind. |
| 10 | Each dependency's reason is recorded (for example `context/library-docs.md`). |

## DEL: Delivery and CI

**Measure:** does CI run on pull requests, and which of lint, typecheck, test and build does it
run? Required checks and branch protection (`gh api repos/{owner}/{repo}/branches/<default>/protection`
when `gh` is signed in, else "not covered"). Git hooks. Follow the README's setup on a clean
checkout: does one command install and run it? Is the build reproducible from the lockfile?
Are deploy and rollback written down? How long does CI take?

**Caps:** no CI: 3. CI that does not run the tests: 5.

| Score | Holds when |
| --- | --- |
| 1–2 | No CI. Setup is tribal knowledge. |
| 3–4 | CI runs part of the checks or is often red. Setup needs help. |
| 5–6 | CI runs lint and tests on PRs. Setup works from the README. |
| 7–8 | Required checks protect the default branch. Hooks run before push. Builds are reproducible. |
| 9 | The ratchet and the docs check run in CI. Agent hooks (stop checks, a command guard) are on when agents work here. |
| 10 | Preview deploys or PR evidence. Rollback is written down and has been tried. |

## DOC: Docs and agent context

**Measure:** does the README say what it is, how to run it and how to test it, and does it work
as written? Does an `AGENTS.md`/`CLAUDE.md` exist, short and accurate? Find stale references:
run `scripts/checks/docs-check.mjs` where present, otherwise `npx @geo318/agentic-boilerplate stale`.
Are architecture decisions recorded? Is there a code map that says where things live?

**Caps:** README setup steps that fail: 4.

| Score | Holds when |
| --- | --- |
| 1–2 | No README worth the name. No agent instructions. |
| 3–4 | Docs exist but are wrong or stale in places that matter. |
| 5–6 | README setup works. Agent instructions exist. Some stale references. |
| 7–8 | Accurate docs, a code map, decisions recorded, agent instructions short. |
| 9 | A docs or stale-reference check runs in CI. |
| 10 | Every rule in the docs names what enforces it. |

## PRF: Performance and request cost

Optional. Drop it when there is no database, API or UI.

**Measure:** the `data-access-audit` skill for statements per
request, N+1 and transactions, and the `page-load` skill for Web Vitals and
bundle size, when those skills are installed. Otherwise count queries for the two busiest
endpoints with the ORM's query log, and read the bundle analyser's output.

**Caps:** a query in a loop over request data on a main path: 5.

| Score | Holds when |
| --- | --- |
| 1–2 | Main pages or endpoints time out or take seconds under no load. |
| 3–4 | N+1 queries and waterfalls on main paths. |
| 5–6 | Main paths are acceptable. Nothing is measured. |
| 7–8 | Hot paths are measured. No N+1. Budgets are written down. |
| 9 | Round-trip or bundle budgets fail CI when exceeded. |
| 10 | Every key read has a budget, lowered whenever it improves. |

## Report template

````markdown
# Scorecard

Commit `<sha>` on <date>. Overall **<n>/10 (<band>)**<, provisional: <areas> not covered>.

| Area | Score | Cap applied | Main evidence |
| --- | --- | --- | --- |
| SEC Security | <n> | <cap or -> | <one line> |
| … | | | |

## Findings

### <ID> <area>: <score>
- <points lost>: <what is wrong> - <file:line or command → result> - <fix that wins it back>

## Plan

### Phase 1: out of hell (every area at 5 or more)
| # | Step | Files | Effort | Lifts | Proven by | Leaves invariant |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Run `ratchet.mjs --base origin/<default>` in CI | CI workflow | S | floor for all | CI red on a planted regression | Ratchet |

### Phase 2: to 9 (overall 9+, no area under 8)
### Phase 3: to 10 (or why 9 is the place to stop)

## Invariants

| ID | Rule | Enforced by | Since |
| --- | --- | --- | --- |
| INV-1 | Measured numbers never get worse, and no metric is dropped or loosened | `ratchet.mjs --base` + `scorecard.json` in CI | <date> |

Review-only rules (no tool can check them): <list, or none>.

## Not covered
- <area or check>: <why>

## Runs

| Date | Commit | Overall | SEC | TST | ARC | DES | STR | COR | STA | DEP | DEL | DOC | PRF |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
````
