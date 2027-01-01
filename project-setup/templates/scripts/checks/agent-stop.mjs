#!/usr/bin/env node
// Stop hook for Claude Code and Codex: before the agent hands back, run the fast checks on what it changed and
// return failures to it (exit 2), so code and docs are fixed in the same turn, not at push time.
// It also reads the session transcript instead of trusting the agent's word that tests ran, and
// skips everything when the working tree is unchanged since the last green run. Each failed check
// is added to the guard's log, so `agent-guard.mjs --report` and the weekly summary count it.
//
//   Wired in .claude/settings.json → hooks.Stop, and in .codex/hooks.json with --codex (Codex
//   wants JSON on stdout even when nothing is wrong). Reads the hook payload on stdin.
//
// Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
{{#if TYPESCRIPT}}
{{#unless LEAN}}
import { join } from "node:path";
{{/unless}}
{{/if}}
import { checkLoss } from "./preserve-work.mjs";
import { silentChanges } from "./silent-change.mjs";
import { weakTests } from "./weak-tests.mjs";

const MAX_LINES = 30;
{{#if TYPESCRIPT}}
{{#unless LEAN}}
const CODE_FILE = /\.(?:[cm]?[jt]sx?|json)$/;
{{/unless}}
{{/if}}
const DOC_FILE = /\.(?:md|mdx|txt)$/i;
const DESIGN_CHECK = "scripts/checks/design-check.mjs";
const WORKTREE = "scripts/git/worktree.mjs";
const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);
const TEST_COMMANDS = ["{{CMD_TEST_CHANGED}}", "{{CMD_TEST}}"];
const PIPE = /(^|[^|])\|(?!\|)/;
// Test files and test code in any language, for weakened-tests.
const TEST_FILE =
  /(?:^|\/)(?:__tests__|tests?|spec|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.(?:py|go|rb|exs|dart)$|_spec\.rb$|Tests?\.(?:java|kt|php|cs|fs|vb|swift)$|Spec\.(?:kt|scala|groovy)$/;
const TEST_CODE =
  /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|kts|php|cs|fs|vb|exs?|dart|swift|scala|groovy)$/;
// Ways to turn a red suite green without fixing anything: a test skipped, focused or marked to
// fail, in each language's own words. A conditional skip (`skipIf`, `skipif`) and a new `todo`
// are left alone.
const SKIPPED_TEST =
  /\b(?:it|test|describe|context|suite)\.(?:skip|only|fixme)\b|\b(?:xit|xdescribe|xcontext|xtest|fit|fdescribe)\s*\(|\bskip:\s*(?:true|["'`])|@pytest\.mark\.(?:skip|xfail)\b|\bpytest\.(?:skip|xfail)\s*\(|@unittest\.(?:skip|expectedFailure)\b|\bself\.skipTest\s*\(|\b[tb]\.Skip(?:f|Now)?\s*\(|#\[ignore\b|@(?:Disabled|Ignore)\b|\[Ignore\b|\bSkip\s*=\s*"|markTest(?:Skipped|Incomplete)\s*\(|@(?:module)?tag\s+(?::skip\b|skip:)|\bXCTSkip\b|\bfocus:\s*true\b/;
// A check a test makes, in each language's own words, and one that cannot fail.
const ASSERTION =
  /\bexpect(?:\.(?:soft|poll))?\s*\(|\bassert\w*!?(?:\.\w+)*\s*\(|^assert\s|\bassert_\w+|\bAssert\.\w+|\brequire\.[A-Z]\w*\(|\b[tb]\.(?:Error|Fatal)f?\(|\bpytest\.raises\b|\bXCTAssert\w*|\.should(?:_not)?\b/g;
const EMPTY_ASSERTION =
  /\bexpect\(\s*(true|1)\s*\)\.(?:toBeTruthy\(\)|(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\))|\bassert\w*!?(?:\.ok)?\(\s*(?:true|1)\s*\)|^assert\s+(?:True|true|1)$/g;
// A comment line, except Rust's `#[…]` attributes.
const COMMENT = /^(?:\/\/|\*|\/\*|#(?!\[))/;
// Ruby's bare `skip` and `pending`, at the start of a line.
const RUBY_SKIP = /^(?:skip|pending)\b(?:\s|\(|$)/;

function run(label, command, args, shell = false) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    shell,
    env: { ...process.env, NO_COLOR: "1" },
  });
  if (result.status === 0) {
    return null;
  }
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.includes(" WARN "));
  const shown = output.slice(0, MAX_LINES);
  if (output.length > MAX_LINES) {
    shown.push(`… ${output.length - MAX_LINES} more lines; run it yourself for the rest`);
  }
  return `$ ${label}\n${shown.join("\n")}`;
}

function runLine(commandLine) {
  return run(commandLine, commandLine, [], true);
}

const BASE_REFS = ["origin/{{DEFAULT_BRANCH}}", "{{DEFAULT_BRANCH}}", "origin/HEAD"];
const DOCS_CHECK = ["scripts/checks/docs-check.mjs"{{#if LEAN}}, "--strict"{{/if}}];
{{#if TYPESCRIPT}}
{{#unless LEAN}}

function hasBase() {
  return BASE_REFS.some(
    (ref) => spawnSync("git", ["rev-parse", "--verify", "--quiet", ref]).status === 0,
  );
}
{{/unless}}
{{/if}}

function branchChanges() {
  for (const ref of BASE_REFS) {
    const result = spawnSync("git", ["diff", "--name-only", `${ref}...HEAD`], { encoding: "utf8" });
    if (result.status === 0) {
      return result.stdout.split("\n").filter(Boolean);
    }
  }
  return [];
}

function git(args, options = {}) {
  const result = spawnSync("git", args, { encoding: "utf8", ...options });
  return result.status === 0 ? result.stdout.trim() : "";
}

function gitPath(name) {
  return git(["rev-parse", "--path-format=absolute", "--git-path", name]);
}

// A tree id for every tracked and untracked file. Its own index keeps git's stat cache, so a stop
// rehashes only what changed. ponytail: the blobs land in the object store; git gc prunes them.
function snapshot() {
  const index = gitPath("agent-stop.index");
  if (!index) {
    return "";
  }
  const env = { ...process.env, GIT_INDEX_FILE: index };
  if (spawnSync("git", ["add", "--all"], { env }).status !== 0) {
    return "";
  }
  return git(["write-tree"], { env });
}

function readLines(path) {
  try {
    return readFileSync(path, "utf8").split("\n");
  } catch {
    return [];
  }
}

function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// True when a command runs a test command itself (after env assignments), not merely mentions
// it: quoted text is dropped first, so `echo "npm test"` does not count. With `ownStatus`, the
// command's exit status also has to be that run's, so `npm test || true`, `npm test; echo done`,
// `true || npm test` and a run sent to the background do not count either.
function unquote(command) {
  return command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''");
}

function runsTest(command, ownStatus = false) {
  const tests = TEST_COMMANDS.map(unquote);
  const text = unquote(command);
  // `npm test &` returns at once, whatever the tests do. `2>&1` and `&>` are redirections.
  if (ownStatus && /(^|[^&<>])&(?![&>])/.test(text)) {
    return false;
  }
  const clean = (segment) =>
    segment
      .trim()
      .replace(/^[({]\s*/, "")
      .replace(/\s*[)}]$/, "")
      .replace(/^(?:\w+=\S*\s+)*/, "");
  // Segments at even indexes, the operators between them at odd ones.
  const parts = text.split(/(&&|\|\||[;\n])/);
  return parts.some((part, index) => {
    const segment = index % 2 === 0 ? clean(part) : "";
    if (!tests.some((test) => segment === test || segment.startsWith(`${test} `))) {
      return false;
    }
    if (!ownStatus) {
      return true;
    }
    // After `||` the tests run only when something else failed.
    if (parts[index - 1] === "||") {
      return false;
    }
    // The run's exit status has to be the command's: only `&&` may follow it, or nothing.
    const rest = parts.slice(index + 1);
    return rest.every((entry, offset) =>
      offset % 2 === 0
        ? entry === "&&" ||
          rest.slice(offset + 1).every((later, at) => at % 2 === 1 || clean(later) === "")
        : true,
    );
  });
}

// Codex in a shell call: `bash -lc 'npm test'` as one string or as an argument list.
function shellCommand(raw) {
  if (Array.isArray(raw)) {
    return /sh$/.test(String(raw[0])) && /^-l?c$/.test(String(raw[1]))
      ? String(raw[2] ?? "")
      : raw.join(" ");
  }
  const wrapped = /^\S*sh -l?c (['"])([\s\S]*)\1$/.exec(String(raw ?? ""));
  return wrapped ? wrapped[2] : String(raw ?? "");
}

// Codex keeps its session as rollout lines. Turn one into the items Claude Code writes, so one
// reader serves both: a shell call is a Bash call, a patch is an Edit per file it touches.
function codexItems(entry) {
  const payload = entry?.type === "response_item" ? entry.payload : null;
  if (payload === null || typeof payload !== "object") {
    return [];
  }
  const id = payload.call_id;
  if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
    const output =
      typeof payload.output === "string" ? payload.output : JSON.stringify(payload.output ?? "");
    const code = /"exit_code":\s*(\d+)|^Exit code: (\d+)|Process exited with code (\d+)/m.exec(
      output,
    );
    // No exit code to read: not counted as a failure, like any other line this cannot parse.
    const failed = code !== null && Number(code[1] ?? code[2] ?? code[3]) !== 0;
    return [{ type: "tool_result", tool_use_id: id, is_error: failed, content: output }];
  }
  if (!["function_call", "custom_tool_call", "local_shell_call"].includes(payload.type)) {
    return [];
  }
  const args = payload.input ?? payload.action ?? parse(payload.arguments ?? "") ?? {};
  const command = shellCommand(typeof args === "string" ? args : (args.command ?? args.cmd));
  if (payload.name === "apply_patch" || command.includes("*** Begin Patch")) {
    return [...command.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(([, file]) => ({
      type: "tool_use",
      id,
      name: "Edit",
      input: { file_path: file.trim() },
    }));
  }
  return [{ type: "tool_use", id, name: "Bash", input: { command } }];
}

// How many checks a test file makes. Commented-out lines and checks that cannot fail, such as
// `expect(true).toBe(true)`, are not counted.
function countAssertions(text) {
  let count = 0;
  for (const line of text.split("\n")) {
    const code = line.trim();
    if (!COMMENT.test(code)) {
      count += code.replace(EMPTY_ASSERTION, "").match(ASSERTION)?.length ?? 0;
    }
  }
  return count;
}

// What was already reported is not repeated; a file that lost more checks since then is.
function isNewFinding({ path, text, lost }, known) {
  if (!lost) {
    return !known.includes(`${path}\t${text}`);
  }
  const before = known
    .filter((key) => key.startsWith(`${path}\tlost `))
    .map((key) => Number(key.split("\tlost ")[1]));
  return lost > Math.max(0, ...before);
}

const findingKey = ({ path, text, lost }) => `${path}\t${lost ? `lost ${lost}` : text}`;

// Tests this branch and working tree skip, focus, delete or empty of checks, compared with where the branch
// left the default branch: [{ path, line, text }], line 0 for a whole file.
// ponytail: a line-and-regex scan. It misses an assertion made looser in place and flags a skip
// that is right, which is why main() reports each finding once and takes a reason.
function weakenedTests(untracked) {
  const from =
    BASE_REFS.map((ref) => git(["merge-base", ref, "HEAD"])).find((sha) => sha !== "") ?? "HEAD";
  const diff = (args) =>
    spawnSync(
      "git",
      [
        "-c",
        "core.quotePath=false",
        "diff",
        "--no-color",
        "--no-ext-diff",
        "-M",
        ...args,
        from,
        "--",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    ).stdout ?? "";
  const found = [];
  const scan = (path, text, line) => {
    const code = text.trim();
    const skipped = SKIPPED_TEST.test(code) || (path.endsWith(".rb") && RUBY_SKIP.test(code));
    if (skipped && !COMMENT.test(code)) {
      found.push({ path, line, text: code.slice(0, 120) });
    }
  };
  for (const entry of diff(["--name-status"]).split("\n")) {
    const [status, path] = entry.split("\t");
    if (status === "D" && TEST_FILE.test(path) && TEST_CODE.test(path)) {
      found.push({ path, line: 0, text: "deleted" });
    }
  }
  let path = "";
  let line = 0;
  for (const text of diff(["-U0"]).split("\n")) {
    if (text.startsWith("+++ ")) {
      path = text.startsWith("+++ b/") ? text.slice(6) : "";
    } else if (text.startsWith("@@")) {
      line = Number(/\+(\d+)/.exec(text)?.[1] ?? 0);
    } else if (text.startsWith("+") && path !== "") {
      if (TEST_FILE.test(path)) {
        scan(path, text.slice(1), line);
      }
      line += 1;
    }
  }
  for (const file of untracked.filter((name) => TEST_FILE.test(name) && TEST_CODE.test(name))) {
    readLines(file).forEach((text, index) => {
      scan(file, text, index + 1);
    });
  }
  // Checks taken out of tests that are still there. Checks that only moved to another test file
  // of this change are not lost: what the others gained is set against it.
  const losses = [];
  let lostInAll = 0;
  let gained = 0;
  for (const entry of diff(["--name-status"]).split("\n")) {
    const [status, before, renamed] = entry.split("\t");
    const now = renamed ?? before;
    if (!/^[AMR]/.test(status) || !TEST_FILE.test(now) || !TEST_CODE.test(now)) {
      continue;
    }
    const had = status === "A" ? 0 : countAssertions(git(["show", `${from}:${before}`]));
    const lost = had - countAssertions(readLines(now).join("\n"));
    if (lost > 0) {
      lostInAll += lost;
      losses.push({ path: now, line: 0, text: `${lost} of ${had} assertions gone`, lost });
    } else {
      gained -= lost;
    }
  }
  for (const file of untracked.filter((name) => TEST_FILE.test(name) && TEST_CODE.test(name))) {
    gained += countAssertions(readLines(file).join("\n"));
  }
  if (lostInAll > gained) {
    found.push(...losses);
  }
  return found;
}

// A piped run hides the test command's exit status, but not the runner's own summary. It counts
// when every stage after the test command only filters its output (tail, grep, ...) and that
// output shows tests passed and none failed: node:test, vitest, jest and mocha summaries.
const PASS_SUMMARY = /^\s*(?:#|\u2139)\s*pass\s+[1-9]|^\s*Tests?:?\s+\d+ passed|^\s*\d+ passing\b/m;
const FAIL_SUMMARY = /^\s*(?:#|\u2139)\s*fail\s+[1-9]|\b[1-9]\d* (?:failed|failing)\b|^\s*FAIL\b/m;
const OUTPUT_FILTERS = new Set([
  "tail",
  "head",
  "grep",
  "egrep",
  "cat",
  "tee",
  "less",
  "more",
  "sort",
  "uniq",
  "wc",
]);

function toolOutput(item) {
  if (typeof item?.content === "string") {
    return item.content;
  }
  return Array.isArray(item?.content)
    ? item.content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n")
    : "";
}

function pipedPass(command, output, runs) {
  if (!PASS_SUMMARY.test(output) || FAIL_SUMMARY.test(output)) {
    return false;
  }
  const parts = unquote(command)
    .split(/&&|\|\||[;\n]/)
    .map((part) => part.trim());
  // Printed text could fake a summary.
  if (parts.some((part) => /^(?:echo|printf)\b/.test(part))) {
    return false;
  }
  return parts.some((part) => {
    const [first, ...rest] = part.split("|").map((stage) => stage.trim());
    return (
      rest.length > 0 &&
      runs(first) &&
      rest.every((stage) => OUTPUT_FILTERS.has(stage.split(/\s+/)[0]))
    );
  });
}

// True when the transcript shows a code edit with no passing test run after it.
// ponytail: the transcript format is undocumented, so anything unexpected skips this check (fail
// open; pre-push and CI still run the tests). Edits made through Bash (sed, heredocs) are not seen.
function untestedEdit(transcriptPath) {
  let order = 0;
  let lastEdit = -1;
  const testRuns = [];
  const failed = new Map();
  const outputs = new Map();
  for (const line of readLines(transcriptPath)) {
    const entry = parse(line);
    const content = entry?.message?.content;
    for (const item of Array.isArray(content) ? content : codexItems(entry)) {
      if (item?.type === "tool_result") {
        failed.set(item.tool_use_id, item.is_error === true);
        outputs.set(item.tool_use_id, toolOutput(item));
        continue;
      }
      if (item?.type !== "tool_use") {
        continue;
      }
      order += 1;
      const file = item.input?.file_path;
      if (EDIT_TOOLS.has(item.name) && typeof file === "string" && !DOC_FILE.test(file)) {
        lastEdit = order;
      }
      const command = item.input?.command;
      // A piped run reports the last command's status: it counts only through pipedPass below.
      if (
        item.name === "Bash" &&
        typeof command === "string" &&
        item.input.run_in_background !== true &&
        runsTest(command)
      ) {
        testRuns.push({ id: item.id, order, command, piped: PIPE.test(command) });
      }
    }
  }
  if (lastEdit === -1) {
    return false;
  }
  return !testRuns.some(
    (testRun) =>
      testRun.order > lastEdit &&
      failed.get(testRun.id) !== true &&
      // Piped: the output has to show the pass. Otherwise the exit status has to be the run's own.
      (testRun.piped
        ? pipedPass(testRun.command, outputs.get(testRun.id) ?? "", (part) => runsTest(part))
        : runsTest(testRun.command, true)),
  );
}

// One line per failed check in the guard's log, shared by all worktrees. Best effort.
function logBlocks(rules) {
  try {
    const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const time = new Date().toISOString();
    for (const rule of rules) {
      const entry = { time, rule, decision: "block", mode: "strict" };
      appendFileSync(`${common}/agent-guard.log`, `${JSON.stringify(entry)}\n`);
    }
  } catch {
    // The agent is still sent back; only the count is lost.
  }
}

function main() {
  const payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  // The session may be working in a worktree: check the checkout it is in.
  const cwd = payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  process.chdir(git(["rev-parse", "--show-toplevel"], { cwd }) || cwd);
  // Sent back at this session's previous stop: let the agent stop instead of looping. The flag
  // alone is not enough: another Stop hook that keeps the session going (/goal is one) sets it
  // too, and every check after a goal's first turn would be skipped.
  // One line per session that was sent back and has not stopped again: two sessions in one
  // checkout must not take each other's place.
  const sent = gitPath("agent-stop.sent");
  const session =
    typeof payload.session_id === "string" && payload.session_id !== "" ? payload.session_id : "-";
  const waiting = readLines(sent).filter(Boolean);
  const others = waiting.filter((id) => id !== session).slice(-50);
  const sentBack = sent === "" || waiting.includes(session);
  if (sent !== "" && sentBack) {
    if (others.length > 0) {
      writeFileSync(sent, `${others.join("\n")}\n`);
    } else {
      rmSync(sent, { force: true });
    }
  }
  if (payload.stop_hook_active === true && sentBack) {
    return;
  }

  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    encoding: "utf8",
  });
  const committed = branchChanges();
  const statusLines = (status.stdout ?? "").split("\n").filter((line) => line.length > 3);
  const changed = statusLines.map((line) => line.slice(3)).concat(committed);
  const loss = checkLoss(process.cwd(), payload);
  // Also before the shortcuts: a commit on the default branch leaves nothing in `changed`.
  const silent = silentChanges(process.cwd(), payload);
  if (!loss && !silent && changed.length === 0) {
    return;
  }
  const tree = snapshot();
  const green = gitPath("agent-stop.green");
  if (!loss && !silent && tree !== "" && readLines(green)[0] === tree) {
    return;
  }

  const failures = [["docs-check", run("docs-check", process.execPath, DOCS_CHECK)]];
  if (loss) {
    failures.push(["preserve-work", loss]);
  }
  if (silent) {
    failures.push(["silent-change", silent]);
  }
  const changedCode = changed.filter((path) => !DOC_FILE.test(path));
  if (changedCode.length > 0 && existsSync(DESIGN_CHECK) && existsSync("design-check.json")) {
    // Only findings that touch what this turn changed; the whole tree is CI's job.
    const args = [DESIGN_CHECK, "--files", ...changedCode];
    failures.push(["design-check", run("design-check", process.execPath, args)]);
  }
  if (changedCode.length > 0 && existsSync(WORKTREE)) {
    // Before the checks below: they mean nothing when this checkout runs another one's packages.
    failures.push(["worktree", run("worktree check", process.execPath, [WORKTREE, "check"])]);
  }
  if (changedCode.length > 0) {
    failures.push(["lint", runLine("{{CMD_LINT}}")]);
{{#if TYPESCRIPT}}
{{#unless ADOPT}}
    failures.push(["typecheck", runLine("{{CMD_TYPECHECK}}")]);
{{/unless}}
{{/if}}
  }
{{#if TYPESCRIPT}}
{{#unless LEAN}}
  const fallow = join("node_modules", ".bin", "fallow");
  if (existsSync(fallow) && changed.some((path) => CODE_FILE.test(path))) {
    // audit judges only what this branch introduced, but needs a base; a repo with no remote
    // yet is new, so the whole tree must be clean anyway.
    const args = hasBase() ? ["audit", "--quiet"] : ["--quiet"];
    failures.push(["fallow", run(`fallow ${args.join(" ")}`, fallow, args)]);
  }
{{/unless}}
{{/if}}
  if (typeof payload.transcript_path === "string" && untestedEdit(payload.transcript_path)) {
    failures.push([
      "untested-edit",
      `No passing \`{{CMD_TEST_CHANGED}}\` run after your last code edit. Run it unpiped and on its own (a pipe, \`|| true\` or a command after it hides its exit status) and read the output.`,
    ]);
  }

  // Each skipped or deleted test is reported once: the agent restores it, or says why it stays.
  const reported = gitPath("agent-stop.weakened");
  if (reported !== "" && changed.some((path) => TEST_FILE.test(path))) {
    const known = readLines(reported).filter(Boolean);
    const untracked = statusLines
      .filter((line) => line.startsWith("?? "))
      .map((line) => line.slice(3));
    const fresh = weakenedTests(untracked).filter((finding) => isNewFinding(finding, known));
    if (fresh.length > 0) {
      const keys = [...known, ...new Set(fresh.map(findingKey))];
      writeFileSync(reported, `${keys.slice(-500).join("\n")}\n`);
      failures.push([
        "weakened-tests",
        [
          "These changes hide tests instead of fixing what they check:",
          ...fresh
            .slice(0, MAX_LINES)
            .map(({ path, line, text }) =>
              line === 0 ? `  ${path}  ${text}` : `  ${path}:${line}  ${text}`,
            ),
          "Restore them and fix the cause. If one has to stay skipped, deleted or with fewer checks, say why in your final message: each is reported once.",
        ].join("\n"),
      ]);
    }
  }

  if (changed.some((path) => TEST_FILE.test(path))) {
    const untracked = statusLines
      .filter((line) => line.startsWith("?? "))
      .map((line) => line.slice(3));
    const store = gitPath("agent-stop.weak");
    failures.push([
      "weak-tests",
      weakTests(process.cwd(), { baseRefs: BASE_REFS, untracked, store }),
    ]);
  }

  const found = failures.filter(([, failure]) => failure !== null);
  if (found.length > 0) {
    logBlocks(found.map(([rule]) => rule));
    if (sent !== "") {
      writeFileSync(sent, `${[...others, session].join("\n")}\n`);
    }
    const output = found.map(([, failure]) => failure).join("\n\n");
    console.error(`Checks failed on your changes. Fix them before finishing:\n\n${output}`);
    process.exit(2);
  }
  if (tree !== "" && green !== "") {
    writeFileSync(green, `${tree}\n`);
  }
}

main();
if (process.argv.includes("--codex")) {
  process.stdout.write("{}");
}
