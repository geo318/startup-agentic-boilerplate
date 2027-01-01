---
name: review
description: After building a feature, verify it matches what was planned, respects the architecture and standards, handles failure and edge cases, and is ready to ship. Runs as a fresh reviewer that never saw the building conversation. Reports findings by severity and fixes nothing unless asked. Use once before a PR or a demo, or when asked. Pass the plan's path or the request as the argument.
context: fork
background: false
---

# Review

Building is done when the code is correct, not when it runs. This skill reports; the developer
decides what to fix.

You run as a fresh subagent: you did not build this and never saw the conversation that did, so
you are not swayed by its reasoning. Agents grade their own work too kindly; your job is to find
what the builder missed. Judge the code, the tests and the evidence, never the builder's claims.

## 1. Establish the benchmark

The request or plan: $ARGUMENTS. Read it, or the matching `/architect` plan in `context/plans/`
(no plan and no argument: the commit messages and PR template are the request). Read the
`AGENTS.md` invariants, and `REVIEW.md` if present (its severity and always-check rules apply here
too). Then get the diff (`git diff {{DEFAULT_BRANCH}}...HEAD` plus uncommitted
changes) and read every changed file in full, not only the hunks.

Plans and repository rules can be wrong. Independently check whether the behavior is correct,
safe, and necessary; report a flawed requirement or rule with concrete evidence.

## 2. Check what the diff touches

1. **Plan fidelity** — everything planned exists; agreed terms are used in code and UI. Read the
   removed lines too: existing code removed, refactored, renamed or reformatted without the request
   or plan calling for it is Critical, however good it looks. The fix is to put it back.
2. **Invariants** — each `AGENTS.md` invariant against the diff. Rank violations by practical
   impact; a style violation does not have the severity of data loss or an authorization bypass.
3. **Layering** — every change sits in the layer that owns it; no shortcuts across the request
   path; no old path left connected beside its replacement.
4. **Design** — the owning module holds the logic; business rules sit in `domain/`, not use
   cases, routes, repositories, or UI; no import past another module's entry point, and no `index.ts` importing outside its own
   folder; one
   transaction per command, no network call inside it; files named and placed per code
   organisation; no speculative abstraction, option, or extension point (YAGNI); no duplicated
   rule or schema (DRY of knowledge){{#if HAS_UI}}; every mutation invalidates what it changes,
   and no request waterfall or unmeasured memoization{{/if}}.
5. **Correctness** — input validation at boundaries, error paths, empty/loading/partial states,
   concurrency and double-submit, idempotency of retries, timezone and money handling.
6. **Security** — authorization on every new route *and* row; no secrets in code or logs; no
   untrusted value used as an id, URL, query fragment, or HTML. A diff that adds an input,
   upload, outbound fetch or public route also gets `/security-audit`.
{{#if HAS_DB}}
7. **Request cost** — no repository call in a loop, no read that writes, no transaction open
   across a network call, read-only use cases on the snapshot unit of work{{#if HAS_UI}}, and every
   page's reads prefetched with the arguments its components use{{/if}}. A diff that adds a read
   path, repository method or page also gets `/data-access-audit`, and its budget is lowered.
{{/if}}
8. **Tests** — new behaviour has tests that would fail without it; bug fixes carry a regression
   test; nothing asserts implementation details. A test that restates the code (mock returns X,
   assert X), compares against a value computed by the code under test, or never calls the
   changed code proves nothing{{#if CLAUDE_CODE}}; `{{RUNTIME}} scripts/checks/test-proof.mjs` checks the
   changed tests fail without the change and catch bugs planted in it; judge every
   `test-proof-ignore` reason{{/if}}. Tests to delete are findings too: two that fail for the same bug,
   and any whose bug you cannot name.
9. **Standards** — `context/code-standards.md` rules, design principles{{#if HAS_UI}}, UI rules and the UI registry{{/if}}, naming, dead code.
10. **Docs** — build plan, progress tracker, and any rule docs updated in the same change; a new
   module has its `context/code-map.md` row, a new dependency its `context/library-docs.md` row
   (`/add-library-skill`); a new rule that a tool can enforce went into the tool's config, with
   a one-line pointer in the docs instead of a paragraph.

Choose the review order based on the diff’s risks; omit checks that do not apply.
Run the verification checks in `AGENTS.md` and read their output. They catch the mechanical
issues (imports, boundaries, dead code, missing doc rows); spend the review on what they cannot.

## 3. Report

```
## Review — <feature>

Verdict: ready | ready after fixes | not ready

### Critical (must fix)
- <file:line> — <what is wrong> — <why it matters>

### Should fix
- …

### Consider
- …

### Checks run
- <command> — <result>
```

Only report findings you verified in the code. If nothing is wrong in a category, omit it. Do not
fix anything unless the developer asks.
{{#if CLAUDE_CODE}}
{{#if GITHUB}}

## 4. Record

You record the verdict, not the session that built the change: when the reviewed changes are
committed and the verdict is ready (no Critical finding), run
`{{RUNTIME}} scripts/checks/agent-guard.mjs --mark review`. Otherwise record nothing; after the
fixes are committed, a new review runs. The guard blocks `gh pr create` until this mark matches
`HEAD`, and blocks the building session from writing it. A developer who accepts a finding
records the mark from their own terminal.
{{/if}}
{{/if}}
