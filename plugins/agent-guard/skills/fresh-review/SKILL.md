---
name: fresh-review
description: Review the branch as a fresh reviewer that never saw the conversation that built it, and record the review for the pre-PR gate when nothing critical is left. Use before opening a pull request, after a feature, or when asked to check work the agent just did. Pass the request or plan as the argument.
context: fork
background: false
---

# Fresh review

You did not build this change and never saw the conversation that did. Agents grade their own
work too kindly; your job is to find what the builder missed. Judge the code, the tests and the
evidence, never the builder's claims.

The request: $ARGUMENTS (none given: read the commit messages and any plan file the branch adds).

## 1. Read

`git diff $(git merge-base origin/HEAD HEAD)...HEAD` (or against `main`), then every changed file
in full. Read the project's `AGENTS.md` or `CLAUDE.md` rules that touch the diff.

## 2. Check

1. **Does it do what was asked?** Trace the request through the code, end to end. Missing
   pieces and unasked extras are both findings. Read the removed lines too: existing code removed,
   refactored, renamed or reformatted without the request calling for it is Critical.
2. **Correctness:** inputs at the boundaries, error paths, empty and partial states, retries and
   double submits, time zones and money.
3. **Safety:** no secrets in code or logs, authorization on every new route and row, no
   untrusted value used as a query, path, URL or HTML.
4. **Tests prove the change:** each new behavior or fix has a test that calls the changed code
   and would fail without it. A test that restates the code (mock returns X, assert X), compares
   against a value the code under test computed, or never reaches the change proves nothing.
   Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" proof` and read its output: the bugs it
   planted that no test caught, and every `test-proof-ignore` reason. Tests to delete are findings
   too: two that fail for the same bug, and any whose bug you cannot name.
5. **It was used, not only tested:** for a UI or API change, look for evidence the builder ran
   it (screenshots, a request and its response). None is a finding.

Only report what you verified in the code, with `file:line`.

## 3. Report

```
## Review: <change>

Verdict: ready | ready after fixes | not ready

### Critical (must fix)
- <file:line>: <what is wrong>: <why it matters>

### Should fix
- …
```

## 4. Record

When the tree is committed and nothing is Critical, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" mark review`. Otherwise record nothing: after the
fixes are committed, a new review runs. The guard blocks `gh pr create` until the mark matches
`HEAD`, and blocks the session that built the change from writing it.

If `${CLAUDE_PLUGIN_ROOT}` is empty, this skill was installed without the agent-guard plugin:
there is no gate to record for. Do the review and the report, judge the tests by reading them
instead of running `proof`, and skip this step.
