---
name: pin
description: Before changing code that has no tests or thin ones, write tests that record what it does today, commit them alone, and measure how much they pin by changing the code under them. Use before a refactor, a fix or an extension of old or unfamiliar code, when adopting a codebase, or with "pin this" or "characterize this".
---

# Pin

Old code has no spec except what it does, and someone depends on every part of that, the odd
parts included. A pin is a test that records what the code does now. Change the code afterwards
and a red pin shows exactly which behavior moved, so you decide whether that was the point.

Pins come before the change. Tests written after it record the new code and prove nothing about
the old one.

## 1. Find where callers touch it

1. Name the unit you are about to change and search for who calls it.
2. Pin at the nearest boundary a caller uses: an exported function, a request handler, a
   command, a rendered component. Private helpers move during the change; the boundary does not.
3. If it cannot run in a test because it reaches for the clock, the network or a database
   directly, add the smallest seam that changes nothing: pass that thing in as a parameter whose
   default is what the code uses today. Commit the seam by itself, before the pins.

## 2. Record what it does, not what it should do

- Call it with real inputs: the usual case, the values on both sides of every comparison in the
  code, empty and missing input, invalid input, every error path. Take inputs from call sites,
  fixtures and logs where there are any.
- Assert what a caller observes: the return value, the error and its message, what was written
  or sent across the boundary and in which order.
- The expected values come from running the old code. This is the one place where that is
  right. Read each one before you keep it: a value you cannot explain is a finding to report.
- Something looks like a bug? Pin it as it is, mark the line `pinned: looks wrong` with one
  sentence, and tell the developer. Fixing it is a separate change that turns that pin red on
  purpose.
- Freeze what varies: time, random values, generated ids, locale, order of unordered results.
  A pin has to pass on every run.
- Assert the fields that matter. A snapshot of a whole large object pins noise and gets
  rubber-stamped the first time it changes.

Name the file with `pinned` next to the code it pins: `charge.pinned.test.ts`,
`test_charge_pinned.py`, `charge_pinned_test.go`, `ChargePinnedTest.java`. The name tells the
checks that this test is meant to pass with and without the change.

## 3. Commit the pins alone

`test: pin <unit>`, with no source change in the commit. From here the history shows the old
behavior, then the change.

## 4. Measure them

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" pin <source file> [<source file>:<from>-<to> ...]
```

It runs the pins twice on the committed code, then makes small changes to the code one at a
time in a scratch copy (a comparison flipped, `&&` for `||`, a number off by one) and runs the
pins after each. Every change the pins do not notice is listed with its line.

For each missed line, do one of:

- add a case that reaches it, commit, and run the check again;
- say why it cannot matter: dead code, a change that gives the same result, or code outside
  what you are about to touch (narrow the check with `file:from-to`).

Stop when every missed line has one or the other. The goal is that nothing you are about to
change is unpinned, not 100%.

If `${CLAUDE_PLUGIN_ROOT}` is empty, this skill was installed without the agent-guard plugin:
there is no script to measure with. Check the pins by hand instead: break each branch of the
code in turn, see that a pin turns red, and put the code back.

## 5. Change the code

- A refactor keeps every pin green. A pin that turns red is behavior you changed without
  meaning to: fix the code, not the pin.
- A change in behavior turns some pins red on purpose. They should be the ones you expected.
  Update those in the same commit as the change, and name them in the PR.
- New behavior still needs its own test that fails without it
  (`node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" proof`). The proof lets `pinned` tests pass on both
  versions and asks nothing more of them.
- Keep the pins afterwards. They are now the tests this code never had.

## Report

The unit, the pin file, the last line of `pin-check` (changes noticed of those tried), each
missed line with its reason, and anything pinned as `looks wrong`.
