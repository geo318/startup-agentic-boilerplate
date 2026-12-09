import assert from "node:assert/strict";
import test from "node:test";
import { createLimiter } from "../src/limiter.mjs";

test("allows up to capacity, then refuses", () => {
  let time = 0;
  const limiter = createLimiter({ capacity: 2, refillPerSecond: 1, now: () => time });
  assert.equal(limiter.take("a").allowed, true);
  assert.equal(limiter.take("a").allowed, true);
  assert.equal(limiter.take("a").allowed, false);
});
