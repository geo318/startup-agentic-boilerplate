---
name: strict-tests
description: Write few tests that fail on real bugs, one at a time and red first, with expected values taken from the requirement instead of the code. Use before writing, changing or reviewing any test, when building a feature or fixing a bug, and when a suite is large but misses bugs ("TDD", "better tests", "too many tests", "prune the tests").
---

# Strict tests

A test is worth keeping when a realistic bug in the code turns it red. Tests written after the
code, by reading the code, agree with it bugs included. More of them adds upkeep, not safety.

Do not copy the style of the tests already there when it breaks the rules below (everything
mocked, a test per function). Copy their runner, file placement and helpers.

## 1. List the bugs, before any code

From the request, the plan or the bug report (not from the implementation), write one line per way
this could go wrong for a caller or user:

`<input or situation> → must be <result>; a bug would give <wrong result>`

Look in this order, and stop where the change stops:

1. **The rule itself**, with one worked example in real numbers.
2. **Each limit**: the value on it and the nearest one past it (50 pays shipping, 50.01 does not).
3. **Refusals**: invalid, empty, missing, not allowed, another user's row. Check the error and that
   nothing was written.
4. **Twice and halfway**: the same request again, two at once, a failure between two writes.
5. **Time, money, text**: month ends and time zones, rounding and currency, non-ASCII text.

Merge lines the same bug would break. A line whose wrong result you cannot name is not a test. The
requirement does not say what is right? Write `Assumed: …` and tell the developer; do not take the
answer from the code.

## 2. Pick the place

Test at the nearest boundary a caller uses: an exported function, a route, a command, a rendered
screen. Never a private helper, and never a method that exists for tests. Take the lowest level
where the bug can happen: a wrong query shows only against a real database, a wrong sum does not
need one.

Mock only what you do not control: another company's API, the clock, randomness. Your own modules
run for real. A mock answers as the real thing does, errors and every documented field included,
and nothing is asserted about the mock except what was sent out through it (the charge, the email).

## 3. One at a time, red first

1. Write one test from the list. Run it and read the failure: it must fail because the behavior is
   missing, not on an import or a typo.
2. Write the least code that makes it pass.
3. Take the next line. What you learned may drop it or change it. Never write all tests first, and
   never all code first.

A bug fix starts with the test that reproduces it, through the path the user took. If the code is
already written, break it on purpose (flip the condition, drop the call), see red, and put it back.

## 4. What a strict test looks like

- **The expected value is a literal you worked out by hand**: `toBe(4750)`, never
  `toBe(price * qty)`, a helper of the code under test, or output pasted back from a run.
- **The input tells right from wrong.** `2 + 2` and `2 * 2` both give 4; `[1, 2, 3]` is already
  sorted. Use values where the likely bug gives another answer.
- **It checks the whole effect**: the result, what was stored (read back the way a caller reads
  it), and what must not have happened.
- **One rule is one test.** Other data for the same rule is a row in its table, looped over inside
  that test with a label per row, not another test. A rule with a limit needs two or three rows.
- **Rules over examples where a rule exists**, if the project has a property-testing library:
  parse(format(x)) is x, parts add up to the total, running twice changes nothing.
- The name is the rule ("an expired coupon changes nothing"), not the function.
- The same result on every run: fixed clock, ids and random values; no sleeps, no shared state.

Do not write: a check that something is defined, truthy, of a type or "was called"; a snapshot of
whatever came out; a test of a constant, a getter, wording, the types or the framework; a second
test that fails for the same bug as the first.

## 5. Measure

Commit, then run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" proof
```

It takes the change out (the tests must fail), then plants small bugs in the changed lines one at
a time and lists the ones your tests miss. For each missed one, in this order:

1. Sharpen a case you have: another input, a limit, a stricter check.
2. Add one case if it is a new way to go wrong.
3. Is the changed line no bug at all (same result, cosmetic)? Put `test-proof-ignore: <why>` in a
   comment on it. The reviewer reads the reasons.

Never match the code to satisfy it: work out the expected value again from the requirement. If the
code disagrees with that value, you found a bug.

Then cut. Delete a new test file it calls useless, and every test or row that would only fail
together with another. The check prints how many test lines the branch adds for how much code:
when it is more than about twice the code, look for the same bug caught twice, setup that wants a
helper, and rules tested again at a second layer. Deleting tests that were there before is its own task: see below.

If `${CLAUDE_PLUGIN_ROOT}` is empty, this skill was installed without the agent-guard plugin:
there is no script to measure with. Break each changed line by hand instead, one at a time, see
that a test turns red, and put the code back.

## Prune an existing suite

Only when asked. For each test file, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" pin <source file> --tests <test file>`. A file that notices
nothing its neighbours miss can go. Propose the list with the numbers (what each one caught), and
delete after the developer agrees, in a commit of its own that changes no code. Run the check again:
the remaining tests must notice as many changes as before.

## Report

The bugs on the list and the test that catches each, bugs planted and caught, tests deleted, lines
ignored with why, and every `Assumed:`.
