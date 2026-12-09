---
name: verify
description: Prove a change works by using the running app the way a person would - open it, click through the changed feature, check what appears on screen, save screenshots - then save those steps as a script so every later check runs the same way. Use after any UI or request-path change, before saying a feature is done, before opening a PR, or when asked to show that something works.
---

# Verify

Tests and type checks say the code agrees with itself. This skill says the feature does what a
person asked for, with screenshots to show for it. It ends in a script, not a memory: the next
check of the same feature runs the same steps.

## 1. Find the feature

Read [the feature map](../../../context/feature-map.md). Match the change to rows by what a user
does, not by file names. A change can touch several rows; a new feature gets a new row.

## 2. Use it

1. Reuse the running dev server (`{{CMD_DEV}}`); start one only if none runs.
2. If `scripts/verify/<feature>.mjs` exists, run `{{RUNTIME}} scripts/verify/run.mjs <feature>`
   first. A failure is a finding about the app: fix the app, never the script, unless the change
   meant to alter what the user sees.
3. Then drive the changed behavior yourself in a real browser (Playwright, or the browser tools
   you have, following [browser rules](../../../docs/browser-use.md)): the path a user takes, the
   result they should see, one failure case (empty input, no permission, no data) and one
   reload. Read the page; look at each screenshot.

## 3. Save the steps

Write or update `scripts/verify/<feature>.mjs` (kebab-case) with what you just did. It needs
`playwright` as a dev dependency; add it (and its library-docs row) the first time.

```js
import { chromium } from "playwright";

const url = process.env.VERIFY_URL ?? "http://localhost:3000";
const shots = process.env.VERIFY_EVIDENCE ?? ".";
const browser = await chromium.launch();
const page = await browser.newPage();
try {
  await page.goto(`${url}/cart`);
  await page.getByRole("button", { name: "Apply code" }).click();
  const total = await page.getByTestId("cart-total").textContent();
  if (total !== "$18.00") throw new Error(`total ${total}, expected $18.00 after the code`);
  await page.screenshot({ path: `${shots}/cart-discount.png` });
} finally {
  await browser.close();
}
```

- Assert what the user sees (text, totals, the next page), compared with values worked out by
  hand, never values read back from the app's own code.
- Locate by role and visible name, as a person would. One screenshot per checked state.
- No sleeps: wait for the visible result.
- Exit non-zero on any wrong result; print the expected and the actual value.

Add or update its row in the feature map.

## 4. Record

Commit, then run `{{RUNTIME}} scripts/verify/run.mjs` with no names. It runs every saved script,
keeps the screenshots in the git dir and, when all pass on a clean tree, records the verify mark
the pre-PR gate needs.

Report: each feature checked, pass or fail, and the evidence folder it printed.
