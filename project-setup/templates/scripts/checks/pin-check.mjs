#!/usr/bin/env node
// Measures how much a set of pinning tests pins. A pin is a test that records what old code
// does today, written before the code is changed (the /pin skill). This runs the pins twice on
// the committed code (both runs must pass), then, in a scratch worktree, makes small changes to
// the code one at a time (a comparison flipped, `&&` for `||`, a number off by one, a `!` taken
// out) and runs the pins again. A change the pins do not notice is behavior they do not pin: it
// is listed with its line.
//
//   pin-check.mjs <source file[:from-to]>... [--tests <test file>...] [--mutants 20]
//                 [--min <percent>] [--base <ref>] [--json]
//                 [--command "<cmd with {files}>"] [--js-command "<cmd>"]
//
//   --tests       the pins. Default: the branch's changed test files with `pinned` in the name
//                 (charge.pinned.test.ts, test_charge_pinned.py, ChargePinnedTest.java).
//   :from-to      only change these lines of the file (the function about to be changed)
//   --mutants     how many changes to try at most, spread evenly over the code (default 20)
//   --min         exit 1 when fewer than this percent of the changes are noticed. Without it,
//                 only pins that notice nothing fail.
//   --command, --js-command, --base   as in test-proof.mjs, which runs the tests here too:
//                 each language with its own runner.
//
// The changes come from plant-bugs.mjs, which test-proof.mjs uses on a branch's own lines.
// ponytail: the changes are made to the text, one token at a time, with no parser. A change in
// dead code, or one that cannot alter what the code does, shows up as missed; the skill has the
// agent say so instead of chasing 100%. Loop conditions are left alone (a changed one may never
// end). Uncommitted work is not read. Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, posix, relative } from "node:path";
import { candidates, runTests, sample, stopRunning, timeoutFor, withBug } from "./plant-bugs.mjs";
import {
  argument,
  baseRef,
  changes,
  fail,
  git,
  isPin,
  kind,
  linkDependencies,
  testRuns,
} from "./test-proof.mjs";

function parseArgs(argv) {
  const args = { sources: [], tests: [], mutants: 20, min: null, json: false };
  let into = args.sources;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--tests") {
      into = args.tests;
    } else if (arg === "--json") {
      args.json = true;
    } else if (arg === "--mutants" || arg === "--min") {
      const value = Number(argv[++index]);
      if (!Number.isInteger(value) || value < 1) {
        fail(`${arg} takes a whole number above 0`);
      }
      args[arg.slice(2)] = value;
      into = args.sources;
    } else if (arg === "--base" || arg === "--command" || arg === "--js-command") {
      // Read by test-proof.mjs's helpers, straight from the command line.
      index += 1;
      into = args.sources;
    } else if (arg.startsWith("--")) {
      fail(`unknown argument: ${arg}`);
    } else {
      into.push(...arg.split(",").filter(Boolean));
    }
  }
  return args;
}

// A path as git names it: from the repository root, with forward slashes. Git says where the
// current folder is, so a short or linked spelling of the same folder cannot mislead.
function inRepo(root, path) {
  if (isAbsolute(path)) {
    return relative(root, path).replaceAll("\\", "/");
  }
  const prefix = git(["rev-parse", "--show-prefix"], process.cwd());
  return posix.normalize(`${prefix}${path.replaceAll("\\", "/")}`);
}

function parseSource(root, text) {
  const [, path, from, to] = /^(.*?)(?::(\d+)-(\d+))?$/.exec(text);
  return { path: inRepo(root, path), from: Number(from ?? 1), to: Number(to ?? Infinity) };
}

async function tryChanges(picked, { runs, worktree, root, timeout, quiet }) {
  const results = [];
  for (const mutant of picked) {
    const outcome = await withBug(mutant, worktree, () => runTests(runs, worktree, root, timeout));
    const result = outcome.passed ? "missed" : "noticed";
    results.push({ ...mutant, result, timedOut: outcome.timedOut });
    if (!quiet) {
      const how = outcome.timedOut ? " (the run never ended)" : "";
      console.log(`  ${result.padEnd(8)}${mutant.path}:${mutant.line}  ${mutant.change}${how}`);
    }
  }
  return results;
}

function pinsOf(args, root, base) {
  if (args.tests.length > 0) {
    return args.tests.map((path) => inRepo(root, path));
  }
  const changed = base ? changes(base, root) : [];
  return changed
    .filter(({ status, path }) => status !== "D" && kind(path) === "test" && isPin(path))
    .map(({ path }) => path);
}

// Why this cannot be measured, or null. The pins and the code both have to be the committed ones.
function refusal({ sources, tests, root }) {
  if (sources.length === 0) {
    return "usage: pin-check.mjs <source file[:from-to]>... [--tests <test file>...] [--mutants 20] [--min <percent>] [--json]";
  }
  if (tests.length === 0) {
    return "No pins found. Name them with `pinned` (charge.pinned.test.ts, test_charge_pinned.py), commit them, or pass --tests <test file>...";
  }
  const paths = [...sources.map(({ path }) => path), ...tests];
  const missing = paths.filter((path) => git(["cat-file", "-t", `HEAD:${path}`], root) !== "blob");
  if (missing.length > 0) {
    return `Not in the committed HEAD (commit the pins first; the check never reads uncommitted work):\n${missing.map((path) => `  ${path}`).join("\n")}`;
  }
  const dirty = git(["status", "--porcelain", "--", ...paths], root);
  if (dirty !== "") {
    return `Uncommitted changes in the pins or in the code they pin. Commit the pins alone, before changing the code:\n${dirty}`;
  }
  const unknown = tests.filter((path) => kind(path) === null);
  if (unknown.length > 0 && !argument("--command")) {
    return `No test runner known for ${unknown.join(", ")}: pass --command "<command with {files}>".`;
  }
  return null;
}

function report({ tests, sources, changed, results, total, ms }, json) {
  const noticed = results.filter(({ result }) => result === "noticed").length;
  const missed = results.filter(({ result }) => result === "missed");
  const percent = results.length === 0 ? null : Math.round((noticed / results.length) * 100);
  if (json) {
    const mutants = results.map(({ path, line, change, code, result, timedOut }) => ({
      file: path,
      line,
      change,
      code,
      result,
      timedOut,
    }));
    const summary = { noticed, missed: missed.length, percent, candidates: total };
    console.log(
      JSON.stringify({ tests, sources, changed, runMs: ms, ...summary, mutants }, null, 2),
    );
    return { noticed, percent };
  }
  if (missed.length > 0) {
    console.log("\nMissed: the pins pass with the code changed like this.");
    for (const { path, line, change, code } of missed) {
      console.log(`  ${path}:${line}  ${change}\n      ${code}`);
    }
    console.log(
      "For each: add a pin that reaches it, or say why it cannot matter (dead code, same result, outside what will change).",
    );
  }
  const tried = results.length === total ? `${total}` : `${results.length} of ${total} possible`;
  console.log(
    results.length === 0
      ? "\nNothing to change in these lines: no comparisons, conditions, arithmetic or constants. The pins pass; this check cannot say more."
      : `\nPinned: ${noticed} of ${results.length} changes noticed (${percent}%); ${tried} changes tried.`,
  );
  return { noticed, percent };
}

async function measure({ args, sources, tests, changed, root, worktree }) {
  linkDependencies(realpathSync(root), worktree);
  const runs = testRuns(tests, root);
  const say = args.json ? () => {} : (text) => console.log(text);
  // Not fail(): that would exit before the caller removes the scratch worktree.
  const first = await runTests(runs, worktree, root, 30 * 60_000);
  if (!first.passed) {
    return {
      problem: `The pins fail on the code as it is, so they do not record what it does:\n$ ${first.command}\n${first.tail}`,
    };
  }
  const second = await runTests(runs, worktree, root, 30 * 60_000);
  if (!second.passed) {
    return {
      problem: `The pins passed once and failed on the next run of the same code. Freeze the clock, random values, ids and order before going on:\n$ ${second.command}\n${second.tail}`,
    };
  }
  const ms = Math.max(first.ms, second.ms);
  say(
    `Pins: ${tests.join(", ")}\nGreen twice on the committed code (${(ms / 1000).toFixed(1)}s a run).`,
  );
  if (changed.length > 0) {
    say(
      `Already changed on this branch, so the pins record the code after that change, not before it:\n${changed.map((path) => `  ${path}`).join("\n")}`,
    );
  }
  const all = sources.flatMap((source) =>
    candidates(source, readFileSync(join(worktree, source.path), "utf8")),
  );
  const picked = sample(all, args.mutants);
  if (picked.length > 0) {
    say(`Changing the code, one small change at a time (${picked.length}):`);
  }
  const timeout = timeoutFor(ms);
  const results = await tryChanges(picked, { runs, worktree, root, timeout, quiet: args.json });
  return { tests, sources, changed, results, total: all.length, ms };
}

async function main() {
  const root = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (!root) {
    fail("Not inside a git repository.");
  }
  const args = parseArgs(process.argv.slice(2));
  const sources = args.sources.map((text) => parseSource(root, text));
  const base = baseRef(root);
  const tests = pinsOf(args, root, base);
  const problem = refusal({ sources, tests, root });
  if (problem) {
    fail(problem);
  }
  const mergeBase = base ? git(["merge-base", base, "HEAD"], root) : "";
  const paths = sources.map(({ path }) => path);
  const changed = mergeBase
    ? git(["diff", "--name-only", mergeBase, "HEAD", "--", ...paths], root)
        .split("\n")
        .filter(Boolean)
    : [];

  const worktree = mkdtempSync(join(tmpdir(), "pin-check-"));
  rmSync(worktree, { recursive: true, force: true });
  const added = spawnSync("git", ["worktree", "add", "--quiet", "--detach", worktree, "HEAD"], {
    cwd: root,
  });
  if (added.status !== 0) {
    fail("Could not create a scratch worktree.");
  }
  const cleanUp = () => {
    stopRunning();
    spawnSync("git", ["worktree", "remove", "--force", worktree], { cwd: root });
    rmSync(worktree, { recursive: true, force: true });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      cleanUp();
      process.exit(130);
    });
  }
  let measured;
  try {
    measured = await measure({ args, sources, tests, changed, root, worktree });
  } finally {
    cleanUp();
  }
  if (measured.problem) {
    fail(measured.problem);
  }
  const outcome = report(measured, args.json);
  if (outcome.percent !== null && outcome.noticed === 0) {
    fail("The pins noticed none of the changes: they do not reach this code.");
  }
  if (args.min !== null && outcome.percent !== null && outcome.percent < args.min) {
    fail(`Below --min ${args.min}%.`);
  }
}

await main();
