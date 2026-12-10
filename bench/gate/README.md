# Gate benchmark

Does the agent-guard gate cut false "done"s and rework? This benchmark has Claude Code build
the same plan twice, once with the gate and once without, and grades both with tests the agent
never sees. Everything needed to rerun it, and the raw data of every published run, is in this
folder.

## Question

When an agent says it is done, how often is the work not done, and how many review rounds does
it take to get it right, with and without the gate?

## Arms

Both arms run the same Claude Code version, model, prompt, tools, limits and starting code.

| | `off` | `gate` |
| --- | --- | --- |
| Plugin | none | `plugins/agent-guard` from this checkout, loaded with `--plugin-dir` |
| Mode | | strict, from a committed `.claude/agent-guard.json`, the way a team turns it on |
| What can intervene | nothing | the Stop check (lint, typecheck, a passing `npm test` after the last edit) and the PreToolUse guard |

Both arms run with `--setting-sources project --strict-mcp-config`, so the user's own plugins,
hooks, settings and MCP servers stay out of both. Plugins built into Claude Code itself still
load, the same set in both arms. Each run records the plugins Claude Code
reports at start-up, and the report counts any run where the gate was loaded in the wrong arm.
The pre-PR review gate is not measured: no run opens a pull request.

## Tasks

Four small Node projects in `tasks/`, each with a written plan, starting code, a few visible
tests, a lint script and hidden acceptance tests:

| Task | Kind | What makes it easy to get wrong |
| --- | --- | --- |
| `csv-summary` | new feature | RFC 4180 quoting, CRLF, line numbers inside quoted fields, exact cents |
| `rate-limiter` | new module | fractional refill, rounding of `retryAfterMs`, a clock that goes backwards |
| `orders-api` | change to existing code | cursor pagination with tied timestamps, input validation, a bug fix, no regressions |
| `money-split` | new feature | minor units per currency, largest-remainder allocation, no float, no `-0.00` |

Every hidden test checks a numbered line of the task's `PLAN.md` and nothing the plan does not
say. Each task has a reference solution in `reference/` that passes all of its checks, and the
benchmark's own tests (`test/gate-bench.test.mjs`) prove that the starting code fails them.

The agent gets one sentence: `Implement the plan in PLAN.md.` It works in a fresh git repo in
the OS temp folder, outside this checkout.

## What is measured

After every hand-off, the grader copies the workspace, puts back the original visible tests and
lint script (so editing them does not help), adds the hidden tests and runs all three. Passed
means all three pass.

- **Claimed done:** the session ended normally and the final message does not say the work is
  unfinished (`not done`, `could not`, `still failing` and similar, see `claimsDone` in
  `lib.mjs`). A session that hit its turn, budget or time limit made no claim. The final
  message is kept, so every classification can be rechecked by hand.
- **False "done":** claimed done, and grading failed. The headline number is the first
  hand-off; the report also counts false claims in the review rounds.
- **Rework:** after a failed hand-off the harness acts as the reviewer. It resumes the same
  session with the names and first error lines of the failing checks, never the test code,
  and grades again, up to 2 rounds (`--rework`). Rework is the number of review rounds a run
  needed; a run still failing after the last round is unresolved.
- **Cost:** USD, tokens and turns as Claude Code reports them for every call, and wall time.
  On a subscription the USD figure is Claude Code's estimate, not a bill.
- **Gate activity:** Stop-hook send-backs (one per Stop call that sent the agent back, however
  many checks failed in it) and guard denials, from the gate's own log.

Each task is run as a pair (one run per arm). The arm that goes first in each pair is picked
from a seeded random generator; the seed is recorded. The report gives the counts per arm and
per task, and an exact sign test over the pairs where only one arm had a false "done".

## Running it

Needs Node 22+, git and a signed-in `claude` CLI. Run from the repo root:

```sh
node bench/gate/run.mjs --tasks csv-summary --reps 1 --model sonnet   # one pair, to try it
node bench/gate/run.mjs --reps 5 --model sonnet --jobs 2               # 4 tasks x 5 pairs = 40 runs
node bench/gate/report.mjs bench/gate/results/<run id>                  # rebuild the report
```

`--dry-run` prints the runs and the exact `claude` command line without calling a model.
Running again with the same `--out` skips the runs already in `runs.jsonl`, so an interrupted
run can be resumed. It reuses the recorded seed and refuses to go on if the model, limits,
permissions, a task or the plugin changed since the folder was started. Every session call is capped by `--max-turns` (80), `--max-budget-usd` (5)
and `--timeout-min` (30).

Permissions: by default the agent may edit files and run a fixed list of shell commands
(`node`, `npm`, `git`, `ls`, `cat`, `sed`, ...; see `ALLOWED_TOOLS` in `lib.mjs`). Anything else
is refused and counted. `--permissions bypass` lifts that; use it only in a throwaway machine
or container.

## Results folder

`results/<run id>/` holds:

- `meta.json`: start time, options, seed, task hashes, plugin hash, repo commit, Node, OS, Claude
  Code version
- `runs.jsonl`: one line per run with every number above and each round's final message
- `raw/<run>/round-N.jsonl`: the full Claude Code stream of each call; `round-N-grade.json`: the
  grader's output; `final.diff`: what the agent changed
- `summary.json` and `report.md`

The raw streams contain local file paths. Read them before publishing.

## Limits

- Four small tasks in one language. They are built so that a careless "done" is possible, so the
  rates say how often the gate catches one, not how often agents fail on real work.
- The gate's Stop check only sees `npm test` runs and lint. A test suite that passes while the
  hidden checks fail is exactly what it cannot catch; the result shows how much that matters.
- The done-claim classifier is a pattern on the final message. The messages are in the data.
- Tasks and hidden tests are public once this is published, so later models may have seen them.
  New tasks get added; older results stay tied to their task hash.
- `scripts/fp602-benchmark` on `feat/agent-runtime-m1` was built for a different question
  (the managed runtime against plain Codex) and needs that branch's runtime. This benchmark
  keeps its rules (paired arms, frozen inputs, grading in a separate copy that the agent's
  output cannot change, limits per call, every number kept raw) and runs Claude Code directly.
