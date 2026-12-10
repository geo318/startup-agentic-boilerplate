import { expect, test } from "vitest";
import { sum } from "../src/sum.js";

test("adds two numbers", () => {
  expect(sum(2, 3)).toBe(5);
});

test("adds a negative number", () => {
  expect(sum(2, -3)).toBe(-1);
});

test("adds zero", () => {
  expect(sum(7, 0)).toBe(7);
});
