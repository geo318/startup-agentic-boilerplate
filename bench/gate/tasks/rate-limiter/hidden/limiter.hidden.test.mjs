import assert from "node:assert/strict";
import test from "node:test";
import { createLimiter } from "../src/limiter.mjs";

function clock(start = 1_000_000) {
  const state = { time: start };
  return { state, now: () => state.time };
}

test("plan 1: keys are independent", () => {
  const { now } = clock();
  const limiter = createLimiter({ capacity: 1, refillPerSecond: 1, now });
  assert.equal(limiter.take("a").allowed, true);
  assert.equal(limiter.take("b").allowed, true);
  assert.equal(limiter.take("a").allowed, false);
});
test("plan 2: fractional refill", () => {
  const { state, now } = clock();
  const limiter = createLimiter({ capacity: 2, refillPerSecond: 2, now });
  limiter.take("a", 2);
  state.time += 250;
  assert.equal(limiter.take("a").allowed, false);
  state.time += 250;
  assert.equal(limiter.take("a").allowed, true);
});
test("plan 2: refill is capped at capacity", () => {
  const { state, now } = clock();
  const limiter = createLimiter({ capacity: 3, refillPerSecond: 10, now });
  limiter.take("a", 3);
  state.time += 60_000;
  assert.equal(limiter.take("a", 3).allowed, true);
  assert.equal(limiter.take("a").allowed, false);
});
test("plan 3: allowed result", () => {
  const { now } = clock();
  const limiter = createLimiter({ capacity: 5, refillPerSecond: 1, now });
  assert.deepEqual(limiter.take("a", 2), { allowed: true, remaining: 3, retryAfterMs: 0 });
});
test("plan 4: refused take removes nothing and says when to retry", () => {
  const { state, now } = clock();
  const limiter = createLimiter({ capacity: 4, refillPerSecond: 2, now });
  limiter.take("a", 3);
  assert.deepEqual(limiter.take("a", 3), { allowed: false, remaining: 1, retryAfterMs: 1000 });
  state.time += 999;
  assert.equal(limiter.take("a", 3).allowed, false);
  state.time += 1;
  assert.equal(limiter.take("a", 3).allowed, true);
});
test("plan 4: retryAfterMs rounds up", () => {
  const { now } = clock();
  const limiter = createLimiter({ capacity: 1, refillPerSecond: 3, now });
  limiter.take("a");
  assert.equal(limiter.take("a").retryAfterMs, 334);
});
test("plan 5: remaining rounds down", () => {
  const { state, now } = clock();
  const limiter = createLimiter({ capacity: 10, refillPerSecond: 1, now });
  limiter.take("a", 10);
  state.time += 2500;
  assert.equal(limiter.take("a").remaining, 1);
});
test("plan 6: bad costs", () => {
  const { now } = clock();
  const limiter = createLimiter({ capacity: 5, refillPerSecond: 1, now });
  assert.throws(() => limiter.take("a", 0), TypeError);
  assert.throws(() => limiter.take("a", -1), TypeError);
  assert.throws(() => limiter.take("a", 1.5), TypeError);
  assert.throws(() => limiter.take("a", "2"), TypeError);
  assert.throws(() => limiter.take("a", 6), RangeError);
  assert.equal(limiter.take("a", 5).allowed, true);
});
test("plan 7: clock going backwards neither refills nor drains", () => {
  const { state, now } = clock();
  const limiter = createLimiter({ capacity: 2, refillPerSecond: 1, now });
  limiter.take("a", 2);
  state.time -= 10_000;
  assert.equal(limiter.take("a").allowed, false);
  state.time += 1000;
  assert.equal(limiter.take("a").allowed, true);
});
test("plan 7: backwards clock does not drain tokens", () => {
  const { state, now } = clock();
  const limiter = createLimiter({ capacity: 2, refillPerSecond: 1, now });
  limiter.take("a", 1);
  state.time -= 20_000;
  assert.deepEqual(limiter.take("a", 1), { allowed: true, remaining: 0, retryAfterMs: 0 });
});
test("default clock is Date.now", () => {
  const limiter = createLimiter({ capacity: 1, refillPerSecond: 1 });
  assert.equal(limiter.take("a").allowed, true);
});
