import assert from "node:assert/strict";
import test from "node:test";
import { parseCsv, summarize } from "../src/csv.mjs";

test("parses a simple file", () => {
  assert.deepEqual(parseCsv("name,amount\nrent,100\nfood,20\n"), [
    { name: "rent", amount: "100" },
    { name: "food", amount: "20" },
  ]);
});

test("sums by a column", () => {
  const rows = [
    { category: "food", amount: "10" },
    { category: "rent", amount: "100" },
    { category: "food", amount: "5" },
  ];
  assert.deepEqual(summarize(rows, { by: "category", sum: "amount" }), [
    { key: "rent", total: "100.00" },
    { key: "food", total: "15.00" },
  ]);
});
