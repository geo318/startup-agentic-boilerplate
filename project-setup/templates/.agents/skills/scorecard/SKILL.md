---
name: scorecard
description: Score an existing repository from 1 to 10 on security, tests, architecture and layering (BLL, DAL), design principles (SOLID, DRY, YAGNI), folder and file structure, correctness, static checks, dependencies, delivery and docs, each with evidence. Writes the scorecard, the smallest plan of fixes to get every area out of trouble, then to 9 and to 10, and a ratchet file of measured numbers that CI keeps from getting worse. Fixes no code. Use when adopting an existing codebase that has no scorecard yet, after finishing a plan phase, or when asked how healthy the repo is or for a score.
context: fork
---

# Scorecard

A score backed by evidence, a plan made of the fewest fixes, and numbers that may only improve.
This skill measures and plans. It changes no source code: the plan's steps are carried out
later, one at a time, by whoever the developer asks.

Arguments: $ARGUMENTS. Empty means score every area. One or more area IDs (`TST`, `SEC`, …)
re-score only those areas, then update their rows and the plan.

## 1. Read before scoring

- Read the README, `AGENTS.md`/`CLAUDE.md`, `REVIEW.md`, and `context/` when it exists. The
  project's own rules count as a benchmark. They can also be wrong, so report a rule that is.
- Find the commands the project runs: package scripts, `Makefile`, `pyproject.toml`, CI
  workflows. Note which of lint, typecheck, test, build and audit exist.
- Write down the commit (`git rev-parse --short HEAD`) and the date. Every number belongs to
  that commit.
- A previous scorecard (step 5 says where) is the baseline. Read its scores, plan and ratchet
  file. When it is under 30 days old and the request did not ask for a fresh score, report it
  and what has changed since its commit, and stop there. Otherwise measure again and say
  what changed.

## 2. Measure

[The rubric](references/rubric.md) lists each area: what to measure, how to measure it, the
caps, and what each band means. Read it now. Measurement rules:

- Run the commands, then read the output. Run the test suite twice: a test that fails once in
  two runs is flaky. Use the project's own tools first, then the repo's checks if it has them
  (`scripts/checks/docs-check.mjs`, `deps-audit.mjs`, `pin-check.mjs`, fallow). A tool the
  project lacks may run once with `npx`/`uvx`. Never add it as a dependency.
- Search the whole repo for each signal. Never sample three files and generalise.
- Tests: break the code on purpose. Use `scripts/checks/pin-check.mjs` where it exists.
  Otherwise make five small hand mutations in the critical modules (flip a comparison, drop a
  branch, return early), and run the tests after each one. Mutate only in a scratch worktree
  (`git worktree add <temp dir> HEAD`), never in the working tree, which may hold someone's
  uncommitted work. Remove the worktree afterwards.
- Secrets: report the file and the kind of credential. Never print the value.
- Run nothing against production. Probes go to a local or test environment only.
- An area you could not check is "not covered", never a pass. An area that does not apply is
  dropped. Neither one counts as a 10.

## 3. Score

- Each area gets the highest band whose every criterion holds. Then the caps in the rubric
  apply, and a cap always wins.
- **Every point below 10 is a finding.** Each finding has evidence (a command and its result,
  or `file:line`) and the fix that would win the point back. The gap to 10 becomes the plan.
- Overall: the mean of the scored areas, capped at the lowest area plus 2. A mean hides a 2 in
  security; the cap stops that. With any area not covered, the overall is marked provisional.
- Bands: 1–2 hell, 3–4 fragile, 5–6 workable, 7–8 solid, 9 exemplary, 10 done. A 10 means you
  can name nothing reasonable left to do. It is rare and it needs proof.

## 4. Plan the fewest fixes

Order the steps by points gained per unit of effort. Three phases:

1. **Out of hell:** bring every area to at least 5. Stop the bleeding first: rotate a leaked
   secret, make a red default branch green, close a reachable advisory. Then lock the floor
   with the ratchet (step 5), then the rest.
2. **To 9:** overall 9 or more, with no area below 8.
3. **To 10:** for each area, either the steps to 10 or one line on why 9 is the right place to
   stop (cost against value). Polishing past the point of value is not the goal.

Rules for steps:

- Take the smallest change that moves the score. Configure a rule before fixing by hand,
  delete before adding, and use what the project already has before adding a tool.
- Code that has no tests gets `/pin` (tests that record what it does today) before any
  refactor. Moving code is a separate step from changing what it does.
- Each step names its files, an effort size (S = under an hour, M = under a day, L = more),
  the areas it lifts and by how much, the check that proves it, and the invariant it leaves.
- Each step is one branch and one pull request. It is small enough to review in one sitting.

## 5. Write it down

Write `context/plans/scorecard.md` and `context/plans/scorecard.json`. When the repo has no
`context/`, use `docs/plans/`. Plans folders are kept out of the stale-path check on purpose,
so findings that name files a fix later moves stay valid. The [report template](references/rubric.md#report-template)
fixes the layout. A re-run rewrites the body and adds one row to the Runs table, so the
history shows the scores moving.

`scorecard.json` is the ratchet: each number you measured that has a direction, with the
command that measures it. Examples: lint errors, type errors, type escapes (`any`,
`ts-ignore`, `type: ignore`), skipped tests, duplication percentage, unused exports,
advisories, files over the size limit, test count.

```json
{
  "metrics": [
    { "name": "lint errors", "run": "npx eslint . -f json | node -e \"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).reduce((n,f)=>n+f.errorCount,0)))\"", "max": 412 },
    { "name": "test files", "run": "git ls-files '*.test.*' '*_test.*' ':(glob)**/test_*' | wc -l", "min": 118 }
  ]
}
```

- `max` may not rise and `min` may not fall. Each command prints the number last. Its exit
  status is ignored, so a linter that exits 1 still reports its count.
- A command whose tool is missing must print no number. `missing-tool | wc -l` prints 0 and
  would lock in a false best. Count from the tool's own output (`--format json`, a summary
  line), or guard the pipe: `command -v tool >/dev/null && tool … | wc -l`. Try each command
  with the tool name misspelled once.
- Check the file with this skill's own copy: `node <this skill's folder>/scripts/ratchet.mjs
  --file <path>`. It must pass on this commit. Copy nothing into the project yet.
- Enforcement is a CI step: `node <ratchet.mjs> --base origin/<default branch>`. Projects set up
  with project-setup already have that step, and it calls `.agents/skills/scorecard/scripts/ratchet.mjs`;
  it turns on once the file exists. Anywhere else, wiring it is phase 1's first step, done
  when the developer approves the plan. A skill installed outside the repo is copied to
  `scripts/checks/ratchet.mjs` then. Until it is wired, the numbers are written down but not
  enforced.

## 6. Invariants

An invariant is a rule that something checks on every change. A rule that nothing checks is a
wish. List one in the scorecard's Invariants table only with what enforces it:

- **The floor:** `ratchet.mjs --base` in CI. Nothing measured gets worse, and no metric is
  dropped or loosened to make it pass. Only the developer may loosen a limit, by adding
  `"loosened": "<reason>"` to that metric, or drop one, by adding `"removed": { "<name>":
  "<reason>" }` to the file. CI prints the reason for the reviewer, and accepts only one that
  is new since the base, so an old reason never excuses a later change. You never write
  those keys. Where `.claude/agent-guard.json` exists, offer a rule that asks before an agent
  edits the scorecard file (`"path": "scorecard\\.json$"`, `"decision": "ask"`).
- **The rule:** each plan step that fixes a class of problem leaves a check that fails the
  next time, made with `/lock-in` and proved red on the old code and green on the fix. Examples:
  a lint or boundary rule, a test, a guard rule, a CI step.
- When the project has `AGENTS.md`, add one bullet per new invariant, ending with what
  enforces it. Never add a bullet for a rule that has no check.
- A rule no tool can check (naming quality, the right abstraction) goes to `REVIEW.md` or the
  review checklist as review-only. It never goes in the Invariants table.
- After a step lands, run `ratchet.mjs --update` in the same pull request. That locks the
  improvement in, so the next pull request cannot give it back.

## 7. Report

Reply with the overall score and band, a one-line table of areas, the three steps worth the
most, what was not covered, and the path of the scorecard. Fix nothing. After each plan phase,
run `/scorecard` again to confirm the scores moved and the invariants held.
