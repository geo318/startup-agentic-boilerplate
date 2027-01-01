// Finds new tests that cannot fail for a real bug, for the Stop hooks: an assertion that compares
// a value with itself or checks a constant, a test that checks nothing, one that only checks that
// something exists, has a type or that a mock was called, and a snapshot of whatever came out.
// Reads only test lines this branch and working tree added, and reports each finding once: the
// agent fixes or deletes the test, or says why it stays.
//
// ponytail: patterns, not a parser. It reads JS/TS and Python test cases; whether a test that
// looks right catches bugs is measured before a PR, by test-proof.mjs.
// Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_SHOWN = 20;
const TEST_FILE =
  /(?:^|\/)(?:__tests__|tests?|spec|e2e)\/.*\.(?:[cm]?[jt]sx?|py)$|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.py$/;
// A case, not a hook or a group: `test.beforeEach(` and `test.describe(` hold no checks.
const CASE =
  /^\s*(?:(?:it|test)(?:\.(?:concurrent|each|fails|for|only|sequential|serial|skip|todo))*\s*\(|(?:async\s+)?def test_)/;
// A skipped one runs nothing: the weakened-tests rule names it.
const PENDING = /^\s*(?:it|test)\.(?:skip|todo)\b/;
const COMMENT = /^\s*(?:\/\/|\*|\/\*|#)/;
// The same text on both sides.
const MIRRORS = [
  /\bexpect\(\s*(.+?)\s*\)\.(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)/,
  /\bassert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\(\s*(.+?)\s*,\s*\1\s*[,)]/,
  /^\s*assert\s+(.+?)\s*==\s*\1\s*(?:,|$)/,
  /\bself\.assertEqual\(\s*(.+?)\s*,\s*\1\s*[,)]/,
];
const CONSTANT =
  /\bexpect\(\s*(?:true|1)\s*\)\.toBeTruthy\(\)|\bassert(?:\.ok)?\(\s*(?:true|1)\s*[,)]|^\s*assert\s+True\b|\bassertTrue\(\s*True\s*\)/;
const SNAPSHOT = /\.toMatch(?:Inline)?Snapshot\(|\.toThrowErrorMatching(?:Inline)?Snapshot\(/;
const ASSERTION = /\bexpect(?:\.\w+)?\s*\(|\bassert\w*\b|\.assert_\w+|\braises\(/;
// Anything that may be a check in a helper's name: such a test is left alone.
const MAY_CHECK =
  /expect|assert|should|verif|check|ensure|raises|reject|throw|match|hasResource|countIs|\bt\.|\bis\(/i;
// Says that something is there, not that it is right. A query that finds an element on a screen
// by its text or role is a real check, and so are "was not called" and the class of an error.
const WEAK =
  /\.toBeDefined\(\)|\bexpect\(\s*\w+\s*\)\.toBeTruthy\(\)|\.not\.toBe(?:Null|Undefined)\(\)|\.toBeInstanceOf\(|\btypeof\b|(?<!\.not)\.toHaveBeenCalled\(\)|\.assert_called\(\)|^\s*assert\s+(?:isinstance\(|.*\bis\s+not\s+None\b)/;
const REAL = /\b(?:get|find|query)(?:All)?By[A-Z]|\.rejects\b|[^=!<>]==[^=]|\s(?:and|in)\s/;

function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : "";
}

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

// Map(test file → the line numbers added since the branch left its base, or null for all).
function addedLines(cwd, from, untracked) {
  const files = new Map();
  let lines = new Set();
  const diff = git(cwd, "diff", "--no-color", "--no-ext-diff", "-M", "-U0", from, "--");
  for (const text of diff.split("\n")) {
    if (text.startsWith("+++ ")) {
      lines = new Set();
      if (text.startsWith("+++ b/") && TEST_FILE.test(text.slice(6))) {
        files.set(text.slice(6), lines);
      }
    }
    const [, start, count] = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(text) ?? [];
    for (let at = 0; start && at < Number(count ?? 1); at += 1) {
      lines.add(Number(start) + at);
    }
  }
  for (const path of untracked.filter((name) => TEST_FILE.test(name))) {
    files.set(path, null);
  }
  return files;
}

// What one test case checks, from its first line to the next case.
function judgeCase(body) {
  const code = body.filter((line) => !COMMENT.test(line));
  const checks = code.filter((line) => ASSERTION.test(line));
  if (checks.length === 0) {
    // The name of the test may say "checks"; only its body counts.
    return code.slice(1).some((line) => MAY_CHECK.test(line)) || MAY_CHECK.test(afterName(code[0]))
      ? null
      : "checks nothing";
  }
  return checks.every((line) => WEAK.test(line) && !REAL.test(line))
    ? "only checks that something exists, has a type or was called"
    : null;
}

function afterName(line = "") {
  return line.replace(/(["'`])(?:\\.|(?!\1).)*\1/, "").replace(/def test_\w+/, "");
}

function judgeLine(line) {
  if (COMMENT.test(line)) {
    return null;
  }
  if (CONSTANT.test(line)) {
    return "cannot fail";
  }
  if (MIRRORS.some((pattern) => pattern.test(line))) {
    return "compares a value with itself";
  }
  return SNAPSHOT.test(line) ? "records whatever came out (a snapshot)" : null;
}

function findingsIn(path, text, added) {
  const lines = text.split("\n");
  const isNew = (number) => added === null || added.has(number);
  const found = [];
  const flagged = new Set();
  lines.forEach((line, index) => {
    const what = isNew(index + 1) ? judgeLine(line) : null;
    if (what) {
      flagged.add(index);
      found.push({ path, line: index + 1, what, code: line.trim().slice(0, 120) });
    }
  });
  const starts = lines.flatMap((line, index) => (CASE.test(line) ? [index] : []));
  starts.forEach((start, at) => {
    const end = starts[at + 1] ?? lines.length;
    const seen = [...flagged].some((index) => index >= start && index < end);
    if (seen || !isNew(start + 1) || PENDING.test(lines[start])) {
      return;
    }
    const what = judgeCase(lines.slice(start, end));
    if (what) {
      found.push({ path, line: start + 1, what, code: lines[start].trim().slice(0, 120) });
    }
  });
  return found.sort((one, other) => one.line - other.line);
}

// The text to send the agent back with, or null.
//   baseRefs    refs to compare with; the first that shares history with HEAD counts
//   untracked   paths git does not track yet
//   store       the file that remembers what was reported
export function weakTests(cwd, { baseRefs, untracked, store }) {
  if (store === "") {
    return null;
  }
  const from =
    baseRefs.map((ref) => git(cwd, "merge-base", ref, "HEAD").trim()).find(Boolean) ?? "HEAD";
  const known = read(store).split("\n").filter(Boolean);
  const key = ({ path, code }) => `${path}\t${code}`;
  const fresh = [...addedLines(cwd, from, untracked)]
    .flatMap(([path, added]) => findingsIn(path, read(join(cwd, path)), added))
    .filter((finding) => !known.includes(key(finding)));
  if (fresh.length === 0) {
    return null;
  }
  writeFileSync(store, `${[...known, ...new Set(fresh.map(key))].slice(-1000).join("\n")}\n`);
  const more = fresh.length - MAX_SHOWN;
  return [
    "These new tests stay green when the code is wrong:",
    ...fresh
      .slice(0, MAX_SHOWN)
      .map(({ path, line, what, code }) => `  ${path}:${line}  ${what}\n      ${code}`),
    ...(more > 0 ? [`  … ${more} more`] : []),
    "For each: name the bug it should catch, then check the result a caller sees against a value worked out from the requirement. No such bug: delete the test. If one is right as it is, say why in your final message: each is reported once.",
  ].join("\n");
}
