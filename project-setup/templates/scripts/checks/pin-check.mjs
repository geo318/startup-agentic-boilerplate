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
// ponytail: the changes are made to the text, one token at a time, with no parser. A change in
// dead code, or one that cannot alter what the code does, shows up as missed; the skill has the
// agent say so instead of chasing 100%. Loop conditions are left alone (a changed one may never
// end). Uncommitted work is not read. Runs under both Node and Bun; no dependencies.

import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, posix, relative } from "node:path";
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

const WINDOWS = process.platform === "win32";
const MAX_LINES = 30;
const MIN_TIMEOUT = 30_000;
const HASH_COMMENTS = new Set([".py", ".rb", ".ex", ".exs", ".pl", ".sh", ".r", ".jl"]);
// Lines that are not behavior, or that must not be changed blindly (a loop that never ends).
const SKIP_LINE =
  /^\s*(?:$|\/\/|#|\*|\/\*|@|import\b|from\b|export\s+\*|use\b|using\b|package\b|require\b|for\b|while\b|until\b|loop\b|\}\s*while\b)/;
const TRIPLE_QUOTE = /"""|'''/g;
// [what to find in a line with its strings and comments masked, what to put there, how to say it]
const SWAPS = [
  [/ === /g, " !== "],
  [/ !== /g, " === "],
  [/ == /g, " != "],
  [/ != /g, " == "],
  [/ <= /g, " > "],
  [/ >= /g, " < "],
  [/ < /g, " >= "],
  [/ > /g, " <= "],
  [/ && /g, " || "],
  [/ \|\| /g, " && "],
  [/ and /g, " or "],
  [/ or /g, " and "],
  [/ \+ /g, " - "],
  [/ - /g, " + "],
  [/ \* /g, " / "],
  [/ \/ /g, " * "],
  [/\btrue\b/g, "false"],
  [/\bfalse\b/g, "true"],
  [/\bTrue\b/g, "False"],
  [/\bFalse\b/g, "True"],
  [/(?<=[(\s])!(?=[\w(])/g, ""],
  [/\bnot /g, ""],
  [/(?<![\w.$])\d+(?![\w.])/g, (found) => String(Number(found) + 1)],
];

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

// The line with string contents and comments blanked out, so only code is changed. Returns the
// masked text and the backtick still open at the end of the line (a template literal).
function mask(line, open, hash) {
  let out = "";
  let quote = open;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      if (char === "\\") {
        out += "__";
        index += 1;
      } else {
        out += char === quote ? char : "_";
        quote = char === quote ? null : quote;
      }
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
      out += char;
    } else if ((hash && char === "#") || (!hash && char === "/" && line[index + 1] === "/")) {
      break;
    } else {
      out += char;
    }
  }
  return { masked: out, open: quote === "`" ? quote : null };
}

// Every small change that can be made to the lines from..to of a file.
function candidates({ path, from, to }, text) {
  const hash = HASH_COMMENTS.has(extname(path).toLowerCase());
  const found = [];
  let open = null;
  let docstring = false;
  text.split("\n").forEach((line, index) => {
    const triples = line.match(TRIPLE_QUOTE)?.length ?? 0;
    const inDocstring = docstring || triples > 0;
    docstring = triples % 2 === 1 ? !docstring : docstring;
    const { masked, open: still } = mask(line, open, hash);
    const wasOpen = open;
    open = still;
    const number = index + 1;
    if (inDocstring || wasOpen || number < from || number > to || SKIP_LINE.test(line)) {
      return;
    }
    for (const [pattern, replacement] of SWAPS) {
      for (const match of masked.matchAll(pattern)) {
        const put = typeof replacement === "string" ? replacement : replacement(match[0]);
        const was = match[0].trim();
        found.push({
          path,
          line: number,
          at: match.index,
          length: match[0].length,
          put,
          change: put.trim() === "" ? `\`${was}\` taken out` : `\`${was}\` → \`${put.trim()}\``,
          code: line.trim(),
        });
      }
    }
  });
  return found.sort((a, b) => a.line - b.line || a.at - b.at);
}

// At most `count` of them, spread evenly, the same ones on every run.
function sample(all, count) {
  if (all.length <= count) {
    return all;
  }
  return Array.from({ length: count }, (_, index) => all[Math.floor((index * all.length) / count)]);
}

function killTree(pid) {
  if (WINDOWS) {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"]);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

let running = null;

// One command, in its own process group so that a run that never ends can be stopped whole.
function runCommand(command, { cwd, env, timeout }) {
  return new Promise((done) => {
    const child = spawn(command, [], {
      cwd,
      env,
      shell: true,
      detached: !WINDOWS,
      stdio: ["ignore", "pipe", "pipe"],
    });
    running = child;
    let output = "";
    let timedOut = false;
    const keep = (chunk) => {
      output = `${output}${chunk}`.slice(-20_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeout);
    const finish = (code) => {
      clearTimeout(timer);
      running = null;
      done({ passed: code === 0 && !timedOut, timedOut, output });
    };
    child.on("error", (error) => finish(String(error)));
    child.on("close", finish);
  });
}

// Every run of the pins (one per language and project folder), stopping at the first failure.
async function runPins(runs, worktree, root, timeout) {
  const started = Date.now();
  for (const run of runs) {
    const cwd = join(worktree, run.cwd);
    const env = {
      ...process.env,
      CI: "1",
      NO_COLOR: "1",
      // A run from --command carries a plain object and no prepare step.
      ...(typeof run.env === "function" ? run.env(cwd, root, run.cwd, process.env) : run.env),
    };
    const prepare = typeof run.prepare === "function" ? run.prepare(cwd) : "";
    if (prepare) {
      spawnSync(prepare, [], { cwd, shell: true, encoding: "utf8", env });
    }
    const result = await runCommand(run.command, { cwd, env, timeout });
    if (!result.passed) {
      const lines = result.output.split("\n").filter((line) => line.trim() !== "");
      return {
        passed: false,
        timedOut: result.timedOut,
        command: `${run.cwd === "." ? "" : `(in ${run.cwd}) `}${run.command}`,
        tail: lines.slice(-MAX_LINES).join("\n"),
      };
    }
  }
  return { passed: true, timedOut: false, ms: Date.now() - started };
}

// Writes a file so that every tool sees it changed, whatever it compares: content or time.
let clock = Date.now() / 1000;
function put(file, text) {
  writeFileSync(file, text);
  clock += 2;
  utimesSync(file, clock, clock);
}

async function tryChanges(picked, { runs, worktree, root, timeout, quiet }) {
  const results = [];
  for (const mutant of picked) {
    const file = join(worktree, mutant.path);
    const original = readFileSync(file, "utf8");
    const lines = original.split("\n");
    const line = lines[mutant.line - 1];
    const end = mutant.at + mutant.length;
    lines[mutant.line - 1] = `${line.slice(0, mutant.at)}${mutant.put}${line.slice(end)}`;
    put(file, lines.join("\n"));
    let outcome;
    try {
      outcome = await runPins(runs, worktree, root, timeout);
    } finally {
      put(file, original);
    }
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
  const first = await runPins(runs, worktree, root, 30 * 60_000);
  if (!first.passed) {
    return {
      problem: `The pins fail on the code as it is, so they do not record what it does:\n$ ${first.command}\n${first.tail}`,
    };
  }
  const second = await runPins(runs, worktree, root, 30 * 60_000);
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
  const timeout = Math.max(MIN_TIMEOUT, ms * 5);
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
    if (running) {
      killTree(running.pid);
    }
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
