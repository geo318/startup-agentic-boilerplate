import assert from "node:assert/strict";
import test from "node:test";
import { allocate, split } from "../src/money.mjs";

test("splits ten dollars three ways", () => {
  assert.deepEqual(split("10.00", "USD", 3), ["3.34", "3.33", "3.33"]);
});

test("allocates by weight", () => {
  assert.deepEqual(allocate("100", "USD", [1, 1, 2]), ["25.00", "25.00", "50.00"]);
});
