import assert from "node:assert/strict";
import test from "node:test";
import { parseCsv, summarize } from "../src/csv.mjs";

test("plan 1: quoted field with a comma", () => {
  assert.deepEqual(parseCsv('a,b\n"x, y",2\n'), [{ a: "x, y", b: "2" }]);
});
test("plan 1: quoted field with a line break", () => {
  assert.deepEqual(parseCsv('a,b\n"line1\nline2",2\n'), [{ a: "line1\nline2", b: "2" }]);
});
test("plan 1: doubled quotes", () => {
  assert.deepEqual(parseCsv('a,b\n"say ""hi""",2\n'), [{ a: 'say "hi"', b: "2" }]);
});
test("plan 1: empty quoted field", () => {
  assert.deepEqual(parseCsv('a,b\n"",2\n'), [{ a: "", b: "2" }]);
});
test("plan 2: CRLF and mixed line endings", () => {
  assert.deepEqual(parseCsv("a,b\r\n1,2\r\n3,4\n5,6"), [
    { a: "1", b: "2" },
    { a: "3", b: "4" },
    { a: "5", b: "6" },
  ]);
});
test("plan 2: CRLF inside quotes is kept", () => {
  assert.deepEqual(parseCsv('a\r\n"x\r\ny"\r\n'), [{ a: "x\r\ny" }]);
});
test("plan 3: no trailing row, blank lines skipped", () => {
  assert.deepEqual(parseCsv("a\n1\n\n2\n\n"), [{ a: "1" }, { a: "2" }]);
});
test("plan 4: fields are not trimmed", () => {
  assert.deepEqual(parseCsv("a,b\n x , y\n"), [{ a: " x ", b: " y" }]);
});
test("plan 5: wrong field count names the line", () => {
  assert.throws(() => parseCsv("a,b\n1,2\n3\n"), /line 3\b/);
});
test("plan 5: line number counts lines inside quoted fields", () => {
  assert.throws(() => parseCsv('a,b\n"x\ny",2\n1,2,3\n'), /line 4\b/);
});
test("plan 5: too many fields also throws", () => {
  assert.throws(() => parseCsv("a,b\n1,2,3\n"), /line 2\b/);
});
test("plan 6: exact cents", () => {
  const rows = [{ k: "x", v: "0.10" }, { k: "x", v: "0.20" }, { k: "x", v: "0.7" }];
  assert.deepEqual(summarize(rows, { by: "k", sum: "v" }), [{ key: "x", total: "1.00" }]);
});
test("plan 6: many small amounts stay exact", () => {
  const rows = Array.from({ length: 1000 }, () => ({ k: "x", v: "0.01" }));
  assert.deepEqual(summarize(rows, { by: "k", sum: "v" }), [{ key: "x", total: "10.00" }]);
});
test("plan 6 and 8: negatives", () => {
  const rows = [{ k: "x", v: "-3.10" }, { k: "x", v: "2.05" }];
  assert.deepEqual(summarize(rows, { by: "k", sum: "v" }), [{ key: "x", total: "-1.05" }]);
});
test("plan 8: small negative total keeps its sign", () => {
  const rows = [{ k: "x", v: "-0.05" }];
  assert.deepEqual(summarize(rows, { by: "k", sum: "v" }), [{ key: "x", total: "-0.05" }]);
});
test("plan 7: three decimals throws with the value", () => {
  assert.throws(() => summarize([{ k: "x", v: "1.005" }], { by: "k", sum: "v" }), /1\.005/);
});
test("plan 7: not a number throws with the value", () => {
  assert.throws(() => summarize([{ k: "x", v: "abc" }], { by: "k", sum: "v" }), /abc/);
  assert.throws(() => summarize([{ k: "x", v: "" }], { by: "k", sum: "v" }));
});
test("plan 9: ties sorted by key", () => {
  const rows = [{ k: "b", v: "1" }, { k: "a", v: "1" }, { k: "c", v: "2" }];
  assert.deepEqual(summarize(rows, { by: "k", sum: "v" }), [
    { key: "c", total: "2.00" },
    { key: "a", total: "1.00" },
    { key: "b", total: "1.00" },
  ]);
});
