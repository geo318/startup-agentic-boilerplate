// Plants small bugs in code, one at a time in a scratch worktree, and runs tests against each:
// a comparison moved by one, `&&` for `||`, a call left out, `undefined` returned. Tests that stay
// green with a bug in the code do not check that code. Not a command: test-proof.mjs plants bugs
// in the lines a branch changed, pin-check.mjs in the files it is given.
//
// Runs under both Node and Bun; no dependencies.

import { spawn, spawnSync } from "node:child_process";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, posix } from "node:path";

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
function candidates({ path, from, to }, text, swaps = SWAPS) {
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
    for (const [pattern, replacement] of swaps) {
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

// Every test run (one per language and project folder), stopping at the first failure.
async function runTests(runs, worktree, root, timeout) {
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

// Writes a file so that every tool sees it changed, whatever it compares: content or time. The
// time is past both the last write and the last build, or cargo and make reuse that build.
let clock = 0;
function put(file, text) {
  writeFileSync(file, text);
  clock = Math.max(clock, Date.now() / 1000) + 2;
  utimesSync(file, clock, clock);
}

// Runs `work` with one change made to the worktree's copy of a file, then puts the file back.
async function withBug(bug, worktree, work) {
  const file = join(worktree, bug.path);
  const original = readFileSync(file, "utf8");
  const lines = original.split("\n");
  const line = lines[bug.line - 1];
  lines[bug.line - 1] = `${line.slice(0, bug.at)}${bug.put}${line.slice(bug.at + bug.length)}`;
  put(file, lines.join("\n"));
  try {
    return await work();
  } finally {
    put(file, original);
  }
}

const timeoutFor = (ms) => Math.max(MIN_TIMEOUT, ms * 5);

function stopRunning() {
  if (running) {
    killTree(running.pid);
  }
}

// ---------------------------------------------------------------------------------------------
// The lines a branch changed

// Stop planting after this long, and judge by the bugs tried so far.
const BUDGET = 5 * 60_000;
// A new test file is called useless only when the code it names had this many bugs to catch.
const ENOUGH = 3;
// A comparison moves by one instead of turning around: that is the bug people write, and tests
// that catch it also catch the other.
const MOVED = new Map([
  ["/ <= /g", " < "],
  ["/ >= /g", " > "],
  ["/ < /g", " <= "],
  ["/ > /g", " >= "],
]);
const BRANCH_SWAPS = SWAPS.map(([pattern, to]) => [pattern, MOVED.get(String(pattern)) ?? to]);
// Code whose change is no bug a test should catch: logs, timings, types, markup and its attributes.
const NOT_WORTH_IT =
  /^\s*(?:<|return\s*<|type\s|interface\s|(?:export\s+)?(?:type|interface)\s|[\w:-]+=["'{])|\b(?:console|log|logger|logging)\b\s*[.(]|\bprint(?:ln|f)?!?\s*\(|timeout|delay|interval|debounce|throttle|\bttl\b|max_?age|stale_?time|class_?name|id\s*=\s*\d+;?$/i;
const NOT_WORTH_IT_FILE =
  /(?:^|\/)(?:migrations?|generated|__generated__|fixtures?|seeds?)\/|\.(?:config|stories|generated|gen)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const IGNORE = /\btest-proof-ignore:\s*(\S.*)$/;
const JS = /\.[cm]?[jt]sx?$/;
// A call on a line of its own, and a `return` with a value.
const CALL =
  /^(?:await\s+)?(?!(?:return|throw|super|if|for|while|switch|function|new|del)\b)[A-Za-z_$][\w.$]*\(.*\)(;?)$/;
const RETURN = /^return\s+(?!(?:undefined|null|None)\b)(.+?)(;?)$/;
const TEST_CASE =
  /^\s*(?:(?:it|test)(?:\.\w+)*\s*\(|(?:async\s+)?def test_|func Test|#\[test\]|@Test\b)/;
// Files named for their place, not their content: known by their folder.
const PLACE_NAMES = new Set(["index", "main", "mod", "lib", "__init__", "page", "route", "layout"]);

const balanced = (text) =>
  [...text].reduce((depth, char) => {
    if (depth < 0) {
      return depth;
    }
    return depth + Number("([{".includes(char)) - Number(")]}".includes(char));
  }, 0) === 0;

// A call left out or nothing returned, for a line that is one whole statement. Only where the
// result still runs: a compiler would reject it elsewhere, and a build error proves nothing.
function wholeLine(path, lines, number) {
  const python = path.endsWith(".py");
  if (!python && !JS.test(path)) {
    return null;
  }
  const line = lines[number - 1];
  const { masked } = mask(line, null, python);
  const code = masked.trim();
  const before = lines
    .slice(0, number - 1)
    .findLast((text) => text.trim() !== "")
    ?.trim();
  const starts = before === undefined || /(?:[;{}:]|\*\/|^(?:\/\/|#).*)$/.test(before) || python;
  if (!starts || !balanced(code)) {
    return null;
  }
  const at = masked.indexOf(code);
  const bug = { path, line: number, at, length: code.length, code: line.trim() };
  const call = CALL.exec(code);
  if (call && (python || call[1] === ";") && !(python && /[,([{\\]$/.test(before ?? ""))) {
    return { ...bug, put: python ? "pass" : ";", change: "the call left out" };
  }
  const value = RETURN.exec(code);
  if (value && (python || value[2] === ";")) {
    const nothing = python ? "None" : "undefined";
    return { ...bug, put: `return ${nothing}${value[2]}`, change: `returns ${nothing}` };
  }
  return null;
}

// A single-line `if` whose checks are each left out in turn: the forgotten check (not the owner,
// not signed in) is the bug that costs the most, and one test of the line hides the others.
const CONDITION = /^(?:\}\s*)?(?:else\s+)?(?:if\s*\((.*)\)\s*(?:\{.*|[^{]*;)?|(?:el)?if\s+(.*):)$/;
function checksLeftOut(path, line, number) {
  const python = path.endsWith(".py");
  if (!python && !JS.test(path)) {
    return [];
  }
  const { masked } = mask(line, null, python);
  const text = masked.trimEnd();
  const match = CONDITION.exec(text.trim());
  const condition = match?.[python ? 2 : 1];
  if (!condition || !balanced(condition)) {
    return [];
  }
  const start = text.indexOf(condition);
  const [and, or] = python ? [" and ", " or "] : [" && ", " || "];
  const parts = [];
  let depth = 0;
  let from = 0;
  let operator = null;
  for (let at = 0; at < condition.length; at += 1) {
    depth += Number("([{".includes(condition[at])) - Number(")]}".includes(condition[at]));
    const here = depth === 0 ? [and, or].find((text) => condition.startsWith(text, at)) : null;
    if (here) {
      if (operator && operator !== here) {
        return [];
      }
      operator = here;
      parts.push([from, at]);
      from = at + here.length;
      at = from - 1;
    }
  }
  parts.push([from, condition.length]);
  const word = operator === and ? "true" : "false";
  const put = python ? `${word[0].toUpperCase()}${word.slice(1)}` : word;
  return parts.slice(0, 4).map(([begin, end]) => ({
    path,
    line: number,
    at: start + begin,
    length: end - begin,
    put,
    change: `\`${line.slice(start + begin, start + end).slice(0, 60)}\` not checked`,
    code: line.trim(),
  }));
}

// The lines of each file the branch added or changed: Map(path → Set(line numbers)).
function changedLines(base, cwd) {
  const args = [
    "-c",
    "core.quotePath=false",
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
  ];
  const result = spawnSync("git", [...args, "-U0", `${base}...HEAD`], {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const files = new Map();
  let lines = new Set();
  for (const text of (result.stdout ?? "").split("\n")) {
    if (text.startsWith("+++ b/")) {
      lines = new Set();
      files.set(text.slice(6), lines);
    }
    const [, from, count] = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(text) ?? [];
    for (let at = 0; from && at < Number(count ?? 1); at += 1) {
      lines.add(Number(from) + at);
    }
  }
  return files;
}

// One bug per changed line, one per check in an `if`, and the lines a comment leaves out with its reason.
function bugsIn(path, text, changed) {
  const lines = text.split(/\r?\n/);
  const bugs = [];
  const ignored = [];
  const found = candidates({ path, from: 1, to: Infinity }, text, BRANCH_SWAPS);
  const rank = (bug) => BRANCH_SWAPS.findIndex(([, to]) => to === bug.put);
  for (const number of changed) {
    const line = lines[number - 1] ?? "";
    if (SKIP_LINE.test(line) || NOT_WORTH_IT.test(line)) {
      continue;
    }
    const here = found.filter((bug) => bug.line === number);
    const logic = here
      .filter((bug) => rank(bug) !== -1)
      .sort((one, other) => rank(one) - rank(other) || one.at - other.at)[0];
    const whole = wholeLine(path, lines, number);
    const bug =
      logic ?? (whole?.put.startsWith("return") ? (here[0] ?? whole) : (whole ?? here[0]));
    const checks = checksLeftOut(path, line, number);
    // A moved limit says more than a dropped check, and an operator swap less.
    const moved = [...MOVED.values()];
    const limit = here.filter((swap) => moved.includes(swap.put)).slice(0, 1);
    const planted =
      checks.length > 0
        ? [...limit, ...checks.slice(checks.length === 1 ? limit.length : 0)]
        : [bug];
    if (!planted[0]) {
      continue;
    }
    const reason = (IGNORE.exec(line) ?? IGNORE.exec(lines[number - 2] ?? ""))?.[1];
    if (reason) {
      ignored.push({ path, line: number, reason: reason.replace(/\s*(?:\*\/|-->)\s*$/, "") });
    } else {
      bugs.push(...planted);
    }
  }
  return { bugs, ignored };
}

// Whether a test file is about a source file: named after it, or naming it in an import or a path.
function names(test, text, source) {
  const plain = (path) => basename(path).replace(/\..*$/, "");
  const own = plain(source);
  const placed = PLACE_NAMES.has(own);
  const name = placed ? basename(dirname(source)) : own;
  if (name === "" || name === ".") {
    return false;
  }
  // `app.test.ts` is about `app/index.ts` beside it, not about every folder called app.
  const near = !placed || `${dirname(test)}/`.startsWith(`${dirname(dirname(source))}/`);
  if (near && plain(test).replace(/^test_|_(?:test|spec)$|(?:Tests?|Spec)$/g, "") === name) {
    return true;
  }
  const word = `(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`;
  if (!JS.test(source)) {
    return new RegExp(
      `["'\`](?:[^"'\`\\n]*/)?${word}(?:\\.\\w+)*["'\`]|^\\s*(?:import|from|use|require)\\b.*${word}`,
      "m",
    ).test(text);
  }
  // A relative import says exactly which file it means: `./app` in one package is not another's.
  const stem = (path) => path.replace(/(?:\/index)?(?:\.[cm]?[jt]sx?)?$/, "");
  const quoted = [...text.matchAll(/["'`]([^"'`\n]+)["'`]/g)].map(([, to]) => to);
  // Any other needs a folder or an extension, so `"connect"` is a value and `/connect` a route.
  const path = new RegExp(`^[^/].*/${word}(?:\\.\\w+)*$|^${word}(?:\\.\\w+)+$`);
  return quoted.some((to) =>
    /^\.{1,2}\//.test(to) ? stem(posix.join(dirname(test), to)) === stem(source) : path.test(to),
  );
}

// The bugs to try, in an order that reaches every file early, should the time run out.
function pick(bugs, count) {
  const picked = sample(bugs, count);
  const step = [7, 11, 13].find((prime) => picked.length % prime !== 0) ?? 1;
  return picked.map((_, index) => picked[(index * step) % picked.length]);
}

// How many test cases and lines the branch adds, next to the code they are for.
function volume(read, lines, tests, sources) {
  const added = (path) => {
    const text = read(path).split("\n");
    return [...(lines.get(path) ?? [])].map((number) => text[number - 1] ?? "");
  };
  const testLines = tests.flatMap(added).filter((line) => line.trim() !== "");
  const codeLines = sources.flatMap(added).filter((line) => line.trim() !== "");
  const cases = testLines.filter((line) => TEST_CASE.test(line)).length;
  return `Size: ${cases} new or changed test cases in ${testLines.length} lines, for ${codeLines.length} lines of code.`;
}

// Plants bugs in the lines the branch changed, with the worktree at HEAD, and runs the changed
// tests against each, then the older tests of the same file: a bug an older test catches needs
// no new one. Returns what is wrong, or null, and prints the rest.
//   tests, added   the changed test files that are not pins, and those of them that are new
//   pins           the changed pins: they may catch a bug, and are never called useless
//   older          the other test files of the repository
//   sources        the changed source files still there
//   runsFor        how to run some test files
async function checkBranch(options) {
  const { base, root, worktree, tests, added, pins, older, sources, runsFor, count, min } = options;
  const read = (path) => readFileSync(join(worktree, path), "utf8");
  const lines = changedLines(base, root);
  const perFile = sources
    .filter((path) => !NOT_WORTH_IT_FILE.test(path))
    .map((path) => bugsIn(path, read(path), lines.get(path) ?? []));
  const all = perFile.flatMap(({ bugs }) => bugs);
  const ignored = perFile.flatMap((file) => file.ignored);
  const say = (...text) => console.log(text.join("\n"));

  say(volume(read, lines, tests, sources));
  if (ignored.length > 0) {
    say(
      "Lines left out with `test-proof-ignore` (the reviewer judges the reasons):",
      ...ignored.map(({ path, line, reason }) => `  ${path}:${line}  ${reason}`),
    );
  }
  if (all.length === 0) {
    say("No bugs to plant in the changed lines: no conditions, arithmetic, calls or results.");
    return null;
  }

  const started = Date.now();
  const changedTests = [...tests, ...pins];
  const clean = await runTests(runsFor(changedTests), worktree, root, BUDGET);
  // Every bug would look caught by tests that fail without one.
  if (!clean.passed) {
    return [
      `The changed tests passed once and then ${clean.timedOut ? "ran out of time" : "failed"} on the same code, so planted bugs cannot be measured. Look for state a run leaves behind, or a flaky test:`,
      `$ ${clean.command}`,
      clean.tail,
    ].join("\n");
  }
  const timeout = timeoutFor(clean.ms);
  const passes = async (files) =>
    files.length === 0 || (await runTests(runsFor(files), worktree, root, timeout)).passed;
  const about = (source, files) => files.filter((file) => names(file, read(file), source));
  // Older tests that cannot run here (a database, a browser) are no witness.
  const witnesses = new Map();
  const olderOf = async (source) => {
    if (!witnesses.has(source)) {
      const files = about(source, older).slice(0, 10);
      const usable = (await passes(files)) ? files : [];
      for (const file of usable.length > 0 ? [] : files) {
        if (await passes([file])) {
          usable.push(file);
        }
      }
      witnesses.set(source, usable);
    }
    return witnesses.get(source);
  };

  // A changed test that cannot run here either (its runner leaves it out, or it needs a database)
  // says nothing about the code it names.
  const runs = new Map();
  const tested = async (source) => {
    for (const file of about(source, changedTests)) {
      if (!runs.has(file)) {
        runs.set(file, await passes([file]));
      }
      if (runs.get(file)) {
        return true;
      }
    }
    return false;
  };

  // First the files a changed test is about, then the ones it may reach through another.
  const direct = all.filter(({ path }) => about(path, changedTests).length > 0);
  const first = pick(direct, count);
  const through = all.filter((bug) => !direct.includes(bug));
  const queue = [
    ...first,
    ...direct.filter((bug) => !first.includes(bug)),
    ...pick(through, through.length),
  ];
  const results = [];
  // Files where nothing was caught and that no changed test is about: untested, which is for the
  // reviewer to judge. Counting them here would ask for a test of every line.
  const untested = new Set();
  for (const bug of queue) {
    const misses = results.filter(({ path }) => path === bug.path).length;
    const tried = results.filter(({ path }) => !untested.has(path)).length;
    if (
      tried >= count ||
      results.length >= 2 * count ||
      (results.length > 0 && Date.now() - started > BUDGET)
    ) {
      break;
    }
    // A test may reach the file through another and still miss a bug or two.
    if (untested.has(bug.path) && misses >= ENOUGH) {
      continue;
    }
    const others = await olderOf(bug.path);
    const caught = await withBug(
      bug,
      worktree,
      async () => !(await passes(changedTests)) || !(await passes(others)),
    );
    results.push({ ...bug, caught });
    const here = results.filter(({ path }) => path === bug.path);
    if (here.some((one) => one.caught)) {
      untested.delete(bug.path);
    } else if (!(await tested(bug.path))) {
      untested.add(bug.path);
    }
  }

  const judged = results.filter(({ path }) => !untested.has(path));
  const missed = judged.filter(({ caught }) => !caught);
  const caught = judged.length - missed.length;
  const percent = judged.length === 0 ? 0 : Math.round((caught / judged.length) * 100);
  const some =
    results.length < all.length ? ` (${results.length} of ${all.length} possible tried)` : "";

  if (untested.size > 0) {
    say(
      "Changed code no test that runs here reaches (fine when a bug there would be seen at once; the reviewer judges):",
      ...[...untested].slice(0, 10).map((path) => `  ${path}`),
      ...(untested.size > 10 ? [`  … ${untested.size - 10} more`] : []),
    );
  }
  say(`Planted bugs: ${caught} of ${judged.length} caught (${percent}%)${some}.`);
  const list = missed.map(
    ({ path, line, change, code }) => `  ${path}:${line}  ${change}\n      ${code}`,
  );
  if (judged.length === 0 || percent < min) {
    return [
      judged.length === 0
        ? "The changed tests reach none of the changed code, so they cannot catch a bug in it."
        : `The tests stay green with these bugs in the code; at least ${min}% have to be caught:`,
      ...list,
      "For each: change an existing case so it would fail, with the expected value worked out from the requirement, or add one. Do not copy what the code does.",
      "A line where the change is no bug (same result, cosmetic): `test-proof-ignore: <why>` in a comment on it or above it.",
    ].join("\n");
  }
  if (list.length > 0) {
    say("Not caught:", ...list);
  }

  // New test files that catch nothing in the code they name.
  const useless = [];
  for (const file of changedTests.length > 1 ? added : []) {
    const targets = judged.filter((bug) => bug.caught && about(bug.path, [file]).length > 0);
    let catches = targets.length < ENOUGH || Date.now() - started > 2 * BUDGET;
    for (const bug of targets) {
      catches ||= !(await withBug(bug, worktree, () => passes([file])));
    }
    if (!catches) {
      useless.push(`  ${file}  (0 of ${targets.length})`);
    }
  }
  return useless.length === 0
    ? null
    : [
        "These new test files catch none of the bugs that other tests catch in the same code:",
        ...useless,
        "Delete them, or make them check something the others do not.",
      ].join("\n");
}

export { candidates, checkBranch, runTests, sample, stopRunning, timeoutFor, withBug };
