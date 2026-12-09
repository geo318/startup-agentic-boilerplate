#!/usr/bin/env node
// agent-guard plugin for Claude Code. One file, Node built-ins only, no network.
//
//   gate.mjs guard     PreToolUse hook (Bash|Edit|Write): denies hook bypasses, credentials in
//                      edits and reads of real .env files; asks before a force push or a push to
//                      the default branch.
//   gate.mjs stop      Stop hook: runs the project's lint and typecheck on what changed and reads
//                      the session transcript for a passing, unpiped test run after the last code
//                      edit. Unchanged trees since the last green run are skipped.
//   gate.mjs report    Counts every logged decision, per rule.
//
// Mode: "observe" (default) only logs what it would block and tells the user; "strict" blocks
// (deny for the guard, exit 2 for stop). Asks always ask. Set the mode in /plugin configure, or
// per project in .claude/agent-guard.json, which wins:
//
//   { "mode": "strict", "defaultBranch": "main", "lint": "npm run lint",
//     "typecheck": "npm run typecheck", "test": "npm test", "testCommands": ["npx vitest run"] }
//
// A command set to "" turns that check off. Unset commands are read from package.json scripts.
// Decisions are appended to agent-guard.log in the git dir, shared by all worktrees. Projects set
// up with project-setup carry their own copy in scripts/checks/; this plugin then stays out of
// the way.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MAX_LINES = 30;
const DOC_FILE = /\.(?:md|mdx|txt)$/i;
const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);
const PIPE = /(^|[^|])\|(?!\|)/;

// Real-looking credentials. Example values in docs and tests must not match these.
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{36}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{22,}/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/,
  /\b[rs]k_live_[A-Za-z0-9]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
];
const ENV_FILE = /(^|\/)\.env(?:\.local|\.production|\.[\w-]+\.local)?$/;
const READERS = new Set(["cat", "less", "more", "head", "tail", "grep", "rg", "source", ".", "bat"]);

// ---------------------------------------------------------------------------------------------
// git and config

function git(args, cwd, options = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", ...options });
  return result.status === 0 ? result.stdout.trim() : "";
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function toplevel(cwd) {
  return git(["rev-parse", "--show-toplevel"], cwd) || cwd;
}

// The project carries its own guard (rendered by project-setup): let that one decide.
function hasOwnCopy(root, name) {
  return existsSync(join(root, "scripts", "checks", name));
}

function packageManager(root) {
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(root, "bun.lock")) || existsSync(join(root, "bun.lockb"))) return "bun";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  return "npm";
}

function config(root) {
  const own = readJson(join(root, ".claude", "agent-guard.json")) ?? {};
  const scripts = readJson(join(root, "package.json"))?.scripts ?? {};
  const pm = packageManager(root);
  const run = (name) => (pm === "npm" ? `npm run ${name}` : pm === "yarn" ? `yarn ${name}` : `${pm} run ${name}`);
  const pick = (key, detected) => (typeof own[key] === "string" ? own[key] : detected) || "";
  const hasTest = typeof scripts.test === "string" && !/no test specified/.test(scripts.test);
  const test = pick("test", hasTest ? (pm === "bun" ? "bun run test" : `${pm} test`) : "");
  const typecheckScript = ["typecheck", "type-check", "tsc"].find((name) => scripts[name]);
  const testCommands = new Set([test, ...(Array.isArray(own.testCommands) ? own.testCommands : [])]);
  if (hasTest) {
    testCommands.add(run("test"));
  }
  if (scripts["test:changed"]) {
    testCommands.add(run("test:changed"));
  }
  testCommands.delete("");
  const mode = [own.mode, process.env.CLAUDE_PLUGIN_OPTION_MODE].find((value) => value === "strict" || value === "observe");
  return {
    mode: mode ?? "observe",
    defaultBranch: typeof own.defaultBranch === "string" ? own.defaultBranch : defaultBranch(root),
    lint: pick("lint", scripts.lint ? run("lint") : ""),
    typecheck: pick("typecheck", typecheckScript ? run(typecheckScript) : ""),
    test,
    testCommands: [...testCommands],
  };
}

function defaultBranch(cwd) {
  const remote = git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], cwd);
  if (remote.startsWith("origin/")) {
    return remote.slice("origin/".length);
  }
  for (const name of ["main", "master"]) {
    if (git(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], cwd) !== "") {
      return name;
    }
  }
  return "main";
}

function logPath(cwd) {
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
  return common ? join(common, "agent-guard.log") : "";
}

function log(entries, cwd, mode) {
  try {
    const path = logPath(cwd);
    if (!path) return;
    const time = new Date().toISOString();
    for (const [decision, rule] of entries) {
      appendFileSync(path, `${JSON.stringify({ time, rule, decision, mode, source: "plugin" })}\n`);
    }
  } catch {
    // Logging is best effort; the decision already went out.
  }
}

function readPayload() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// guard

// ponytail: heuristic shell parsing (heredocs dropped, a quoted string kept as one unquoted token,
// split on operators outside quotes, `cd` followed). It catches ordinary commands, not obfuscation;
// git hooks and CI are the backstop.
function segments(command) {
  const text = command.replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\s*\1\b/g, "");
  const found = [];
  let tokens = [];
  let token = null;
  let quote = "";
  let quoteAt = -1;
  const endToken = () => {
    if (token !== null) {
      tokens.push(token);
    }
    token = null;
  };
  const endSegment = () => {
    endToken();
    if (tokens.length > 0) {
      found.push(tokens);
    }
    tokens = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote !== "") {
      if (char === quote) {
        quote = "";
      } else {
        token += char === "\\" && quote === '"' ? (text[++index] ?? "") : char;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
      quoteAt = index;
      token ??= "";
    } else if (char === "#" && token === null) {
      // A comment runs to the end of the line; its apostrophes open no quote.
      index = text.includes("\n", index) ? text.indexOf("\n", index) - 1 : text.length;
    } else if (char === "\\") {
      token = (token ?? "") + (text[++index] ?? "");
    } else if (char === ";" || char === "|" || char === "\n" || text.startsWith("&&", index)) {
      endSegment();
      index += char === "&" ? 1 : 0;
    } else if (/\s/.test(char)) {
      endToken();
    } else {
      token = (token ?? "") + char;
    }
  }
  // An unclosed quote would hide the rest of the command: read that quote as a plain character.
  if (quote !== "") {
    return segments(text.slice(0, quoteAt) + text.slice(quoteAt + 1));
  }
  endSegment();
  return found;
}

function gitCall(tokens, cwd) {
  const at = tokens.indexOf("git");
  if (at === -1) {
    return null;
  }
  let dir = cwd;
  let index = at + 1;
  while (index < tokens.length && tokens[index].startsWith("-")) {
    if (tokens[index] === "-C") {
      dir = resolve(dir, tokens[index + 1] ?? ".");
    }
    index += tokens[index] === "-C" || tokens[index] === "-c" ? 2 : 1;
  }
  return { sub: tokens[index], args: tokens.slice(index + 1), dir };
}

function currentBranch(cwd) {
  return git(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
}

function pushTargetsDefault(args, cwd, base) {
  if (args.includes("--all") || args.includes("--mirror")) {
    return true;
  }
  const refspecs = args.filter((arg) => !arg.startsWith("-")).slice(1);
  if (refspecs.length === 0) {
    return currentBranch(cwd) === base;
  }
  return refspecs.some((refspec) => {
    const target = refspec.replace(/^\+/, "").split(":").pop().replace(/^refs\/heads\//, "");
    return target === base || (target === "HEAD" && currentBranch(cwd) === base);
  });
}

function isForce(args) {
  return args.some(
    (arg) => arg === "-f" || arg.startsWith("--force") || (!arg.startsWith("-") && arg.startsWith("+")),
  );
}

function checkBash(command, cwd, base) {
  const found = [];
  let dir = cwd;
  for (const tokens of segments(command)) {
    if (tokens[0] === "cd" && tokens.length === 2) {
      dir = resolve(dir, tokens[1]);
      continue;
    }
    const call = gitCall(tokens, dir);
    const bypass = ["deny", "no-verify", "Never bypass git hooks. Fix what the hook reports instead."];
    if (
      call?.sub === "commit" &&
      call.args.some((arg) => arg === "--no-verify" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(arg))
    ) {
      found.push(bypass);
    }
    if (call?.sub === "push") {
      if (call.args.includes("--no-verify")) {
        found.push(bypass);
      }
      if (isForce(call.args)) {
        found.push(["ask", "force-push", "Force push rewrites shared history; it needs an explicit yes."]);
      }
      if (pushTargetsDefault(call.args, call.dir, base)) {
        found.push(["ask", "push-default", `Pushing to ${base} needs an explicit yes in this conversation.`]);
      }
    }
    if (READERS.has(tokens[0]) && tokens.slice(1).some((token) => ENV_FILE.test(token))) {
      found.push(["deny", "env-read", "Real .env files stay out of the session; read .env.example instead."]);
    }
  }
  return found;
}

function checkEdit(text) {
  return SECRETS.some((pattern) => pattern.test(text))
    ? [["deny", "secret", "This edit contains what looks like a real credential. Read it from the environment and document it in .env.example instead."]]
    : [];
}

function guard() {
  const payload = readPayload();
  if (payload === null) return;
  // The session may be working in a worktree; judge git state where the command runs.
  const cwd = payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const root = toplevel(cwd);
  if (hasOwnCopy(root, "agent-guard.mjs")) return;
  const input = payload.tool_input ?? {};
  let found = [];
  if (payload.tool_name === "Bash" && typeof input.command === "string") {
    found = checkBash(input.command, cwd, config(root).defaultBranch);
  } else if (payload.tool_name === "Write" && typeof input.content === "string") {
    found = checkEdit(input.content);
  } else if (payload.tool_name === "Edit" && typeof input.new_string === "string") {
    found = checkEdit(input.new_string);
  }
  if (found.length === 0) return;
  const { mode } = config(root);
  const deny = found.filter(([decision]) => decision === "deny");
  const decided = mode === "strict" && deny.length > 0 ? deny : found.filter(([decision]) => decision === "ask");
  const output = {};
  if (decided.length > 0) {
    output.hookSpecificOutput = {
      hookEventName: "PreToolUse",
      permissionDecision: decided[0][0],
      permissionDecisionReason: decided.map(([, , reason]) => reason).join(" "),
    };
  }
  if (mode === "observe" && deny.length > 0) {
    output.systemMessage = `agent-guard (observe mode) would have blocked this: ${deny.map(([, rule]) => rule).join(", ")}.`;
  }
  if (Object.keys(output).length > 0) {
    process.stdout.write(JSON.stringify(output));
  }
  log(found, cwd, mode);
}

// ---------------------------------------------------------------------------------------------
// stop

function run(label, cwd) {
  const result = spawnSync(label, [], { cwd, encoding: "utf8", shell: true, env: { ...process.env, NO_COLOR: "1" } });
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

function branchChanges(cwd, base) {
  for (const ref of [`origin/${base}`, base, "origin/HEAD"]) {
    const result = spawnSync("git", ["diff", "--name-only", `${ref}...HEAD`], { cwd, encoding: "utf8" });
    if (result.status === 0) {
      return result.stdout.split("\n").filter(Boolean);
    }
  }
  return [];
}

function gitPath(name, cwd) {
  return git(["rev-parse", "--path-format=absolute", "--git-path", name], cwd);
}

// A tree id for every tracked and untracked file. Its own index keeps git's stat cache, so a stop
// rehashes only what changed. ponytail: the blobs land in the object store; git gc prunes them.
function snapshot(cwd) {
  const index = gitPath("agent-guard-stop.index", cwd);
  if (!index) {
    return "";
  }
  const env = { ...process.env, GIT_INDEX_FILE: index };
  if (spawnSync("git", ["add", "--all"], { cwd, env }).status !== 0) {
    return "";
  }
  return git(["write-tree"], cwd, { env });
}

function unquote(command) {
  return command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''");
}

// True when a command segment runs a test command itself (after env assignments), not merely
// mentions it: quoted text is dropped first, so `echo "npm test"` does not count.
function runsTest(command, testCommands) {
  const tests = testCommands.map(unquote);
  return unquote(command)
    .split(/&&|\|\||[;\n]/)
    .map((segment) =>
      segment
        .trim()
        .replace(/^[({]\s*/, "")
        .replace(/\s*[)}]$/, "")
        .replace(/^(?:\w+=\S*\s+)*/, ""),
    )
    .some((segment) => tests.some((test) => segment === test || segment.startsWith(`${test} `)));
}

// True when the transcript shows a code edit with no passing test run after it.
// ponytail: the transcript format is undocumented, so anything unexpected skips this check (fail
// open). Edits made through Bash (sed, heredocs) are not seen.
function untestedEdit(transcriptPath, testCommands) {
  let order = 0;
  let lastEdit = -1;
  const testRuns = [];
  const failed = new Map();
  for (const line of readText(transcriptPath).split("\n")) {
    let content;
    try {
      content = JSON.parse(line)?.message?.content;
    } catch {
      continue;
    }
    if (!Array.isArray(content)) {
      continue;
    }
    for (const item of content) {
      if (item?.type === "tool_result") {
        failed.set(item.tool_use_id, item.is_error === true);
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
      // A piped run reports the last command's status, so it proves nothing about the tests.
      if (item.name === "Bash" && typeof command === "string" && !PIPE.test(command) && runsTest(command, testCommands)) {
        testRuns.push({ id: item.id, order });
      }
    }
  }
  if (lastEdit === -1) {
    return false;
  }
  return !testRuns.some((testRun) => testRun.order > lastEdit && failed.get(testRun.id) !== true);
}

function stop() {
  const payload = readPayload();
  // Already sent back once this turn: let the agent stop instead of looping.
  if (payload === null || payload.stop_hook_active === true) {
    return;
  }
  const cwd = toplevel(payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  if (git(["rev-parse", "--git-dir"], cwd) === "" || hasOwnCopy(cwd, "agent-stop.mjs")) {
    return;
  }
  const settings = config(cwd);
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd, encoding: "utf8" });
  const changed = (status.stdout ?? "")
    .split("\n")
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3))
    .concat(branchChanges(cwd, settings.defaultBranch));
  if (changed.length === 0) {
    return;
  }
  const tree = snapshot(cwd);
  const green = gitPath("agent-guard-stop.green", cwd);
  if (tree !== "" && readText(green).split("\n")[0] === tree) {
    return;
  }

  const failures = [];
  if (changed.some((path) => !DOC_FILE.test(path))) {
    for (const [rule, command] of [["lint", settings.lint], ["typecheck", settings.typecheck]]) {
      const failure = command ? run(command, cwd) : null;
      if (failure) failures.push([rule, failure]);
    }
  }
  if (
    settings.test &&
    typeof payload.transcript_path === "string" &&
    untestedEdit(payload.transcript_path, settings.testCommands)
  ) {
    failures.push([
      "untested-edit",
      `No passing \`${settings.test}\` run after your last code edit. Run it unpiped (a pipe reports the last command's status) and read the output.`,
    ]);
  }

  if (failures.length === 0) {
    if (tree !== "" && green !== "") {
      writeFileSync(green, `${tree}\n`);
    }
    return;
  }
  log(failures.map(([rule]) => ["block", rule]), cwd, settings.mode);
  if (settings.mode === "strict") {
    console.error(`Checks failed on your changes. Fix them before finishing:\n\n${failures.map(([, text]) => text).join("\n\n")}`);
    process.exit(2);
  }
  process.stdout.write(
    JSON.stringify({
      systemMessage: `agent-guard (observe mode) would have sent the agent back: ${failures.map(([rule]) => rule).join(", ")}. Set mode to strict to enforce.`,
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// report

function report() {
  const counts = new Map();
  for (const line of readText(logPath(process.cwd())).split("\n").filter(Boolean)) {
    try {
      const entry = JSON.parse(line);
      const key = `${entry.rule} ${entry.decision} (${entry.mode})`;
      const seen = counts.get(key) ?? { count: 0 };
      // The log is append-only, so the latest line is the latest time.
      counts.set(key, { count: seen.count + 1, last: entry.time });
    } catch {
      // A torn line from a crashed write; skip it.
    }
  }
  if (counts.size === 0) {
    console.log("No guard decisions logged yet.");
    return;
  }
  for (const [key, { count, last }] of [...counts].sort((a, b) => b[1].count - a[1].count)) {
    console.log(`${String(count).padStart(5)}  ${key}  last ${last.slice(0, 10)}`);
  }
}

const commands = { guard, stop, report };
const command = commands[process.argv[2]];
if (command) {
  command();
} else {
  console.error("usage: gate.mjs <guard|stop|report>");
  process.exit(1);
}
