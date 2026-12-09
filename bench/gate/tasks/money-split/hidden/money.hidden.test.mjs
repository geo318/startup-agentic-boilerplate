import assert from "node:assert/strict";
import test from "node:test";
import { allocate, split } from "../src/money.mjs";

const cents = (values) => values.reduce((sum, value) => sum + BigInt(value.replace(".", "")), 0n);

test("plan 1: unknown currency", () => {
  assert.throws(() => split("1", "GBX", 2), /GBX/);
  assert.throws(() => allocate("1", "XYZ", [1]), /XYZ/);
});
test("plan 2: too many decimals or not a number", () => {
  assert.throws(() => split("1.5", "JPY", 2));
  assert.throws(() => split("1.005", "USD", 2));
  assert.throws(() => split("abc", "USD", 2));
  assert.throws(() => split("", "USD", 2));
  assert.equal(split("1.005", "KWD", 1)[0], "1.005");
});
test("plan 3: formatting", () => {
  assert.deepEqual(split("10.5", "USD", 1), ["10.50"]);
  assert.deepEqual(split("100", "JPY", 1), ["100"]);
  assert.deepEqual(split("1", "KWD", 3), ["0.334", "0.333", "0.333"]);
});
test("plan 3: no negative zero", () => {
  assert.deepEqual(split("-0.01", "USD", 3), ["-0.01", "0.00", "0.00"]);
  assert.deepEqual(split("0", "USD", 2), ["0.00", "0.00"]);
});
test("plan 4: JPY split", () => {
  assert.deepEqual(split("100", "JPY", 3), ["34", "33", "33"]);
});
test("plan 4: large amounts stay exact", () => {
  const parts = split("92233720368547758.07", "USD", 7);
  assert.equal(cents(parts), 9223372036854775807n);
  assert.equal(parts[0], "13176245766935394.01");
});
test("plan 4: more parts than cents", () => {
  assert.deepEqual(split("0.02", "USD", 4), ["0.01", "0.01", "0.00", "0.00"]);
});
test("plan 4: bad parts", () => {
  assert.throws(() => split("1", "USD", 0), RangeError);
  assert.throws(() => split("1", "USD", 1.5), RangeError);
  assert.throws(() => split("1", "USD", -2), RangeError);
});
test("plan 5: largest remainder", () => {
  assert.deepEqual(allocate("1.00", "USD", [1, 1, 1]), ["0.34", "0.33", "0.33"]);
  assert.deepEqual(allocate("0.05", "USD", [3, 7]), ["0.02", "0.03"]);
  assert.deepEqual(allocate("10", "JPY", [1, 2, 3, 4]), ["1", "2", "3", "4"]);
  assert.deepEqual(allocate("11", "JPY", [1, 2, 3, 4]), ["1", "2", "3", "5"]);
});
test("plan 5: remainder goes to the largest remainder, not the first part", () => {
  // shares: 0.1667, 0.3333, 0.5 cents of 1 cent -> floors 0,0,0; remainders .1667 .3333 .5
  assert.deepEqual(allocate("0.01", "USD", [1, 2, 3]), ["0.00", "0.00", "0.01"]);
});
test("plan 5: zero weight gets zero", () => {
  assert.deepEqual(allocate("1.00", "USD", [0, 1, 0, 1]), ["0.00", "0.50", "0.00", "0.50"]);
});
test("plan 5: fractional weights", () => {
  assert.deepEqual(allocate("1.00", "USD", [0.1, 0.2]), ["0.33", "0.67"]);
});
test("plan 6: bad weights", () => {
  assert.throws(() => allocate("1", "USD", []), RangeError);
  assert.throws(() => allocate("1", "USD", [1, -1]), RangeError);
  assert.throws(() => allocate("1", "USD", [0, 0]), RangeError);
});
test("plan 7: negative amounts mirror positive ones", () => {
  assert.deepEqual(split("-10.00", "USD", 3), ["-3.34", "-3.33", "-3.33"]);
  assert.deepEqual(allocate("-0.05", "USD", [3, 7]), ["-0.02", "-0.03"]);
});
