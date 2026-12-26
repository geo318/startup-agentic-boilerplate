#!/usr/bin/env node
// agent-guard plugin for Claude Code. Node built-ins only. No network, with one exception you
// turn on yourself: "evidence": true pushes the marks to your own git remote (see below).
//
//   gate.mjs guard     PreToolUse hook (Bash|Edit|Write and MCP tools): denies hook bypasses,
//                      credentials in edits, reads of real .env files and hand-written marks; asks
//                      before a force push, a push to the default branch and every one-way door
//                      (publish, deploy, merge, delete data, send, pay, MCP tools that do these).
//                      Blocks `gh pr create` on a code change until a fresh review and the test
//                      proof are recorded for HEAD.
//   gate.mjs stop      Stop hook: runs the project's lint and typecheck on what changed and reads
//                      the session transcript for a passing, unpiped test run after the last code
//                      edit. Unchanged trees since the last green run are skipped.
//   gate.mjs proof [--mark] [--base <ref>]
//   gate.mjs pin <source file[:from-to]>... [--tests <file>...] [--mutants 20] [--min <percent>]
//                      Measures pinning tests (the /agent-guard:pin skill): pin-check.mjs.
//                      Runs the branch's changed test files in a scratch worktree of HEAD (must
//                      pass), then with the branch's source changes taken out (one must fail).
//   gate.mjs mark review
//                      Records a review of HEAD. Only a subagent (the fresh-review skill) may run it.
//   gate.mjs report    Counts every logged decision, per rule.
//   gate.mjs summary [--days 7]
//                      The last week of the log in one sentence.
//   gate.mjs weekly    SessionStart hook: shows that sentence once a week, with one ask for a
//                      star or feedback. Silent when nothing was logged. Turn it off with
//                      "off": ["weekly-summary"].
//   audit.mjs          Separate file: replays these rules over past Claude Code sessions.
//   evidence.mjs       Separate file: `publish` carries the review and proof marks on HEAD to
//                      refs/agent-evidence/<sha> on your remote, and `comment` (the reusable
//                      action runs it) shows them to the reviewer in one PR comment. The guard
//                      publishes on the agent's pushes and PRs only with "evidence": true.
//
// Mode: "observe" (default) only logs what it would block and tells the user; "strict" blocks
// (deny for the guard, exit 2 for stop). Asks always ask. Set the mode in /plugin configure, or
// per project in .claude/agent-guard.json, which wins:
//
//   { "mode": "strict", "defaultBranch": "main", "lint": "npm run lint",
//     "typecheck": "npm run typecheck", "test": "npm test", "testCommands": ["npx vitest run"],
//     "proofCommand": "npx vitest run {files}",
//     "rules": [{ "name": "no-prod-db", "command": "--db-url\\s+\\S*prod", "decision": "deny" }],
//     "evidence": true, "off": ["one-way-delete", "pr-without-review"] }
//
// A command set to "" turns that check off. A rule matches "command", "path" (a file an edit
// writes) or "tool" (any tool name) as a regular expression; "off" names rules to skip. Unset commands are read from package.json scripts.
// Decisions are appended to agent-guard.log in the git dir, shared by all worktrees. Projects set
// up with project-setup carry their own copy in scripts/checks/; this plugin then stays out of
// the way.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MAX_LINES = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOME_URL = "https://github.com/geo318/startup-agentic-boilerplate";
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
const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
// Marks are written by the checks that earn them, never by hand.
const SESSION_EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const MARK_FILE = /(?:^|\/)agent-(?:review|security-audit|proof|verify)$/;

// One-way doors: once run, they cannot be taken back. They always ask, so a person sees them.
const DEPLOYERS = {
  vercel: (args) => args.includes("--prod") || args.includes("--production"),
  netlify: (args) => args[0] === "deploy" && args.includes("--prod"),
  fly: (args) => args[0] === "deploy",
  flyctl: (args) => args[0] === "deploy",
  wrangler: (args) => args[0] === "deploy" || args[0] === "publish",
  firebase: (args) => args[0] === "deploy",
  railway: (args) => args[0] === "up",
  serverless: (args) => args[0] === "deploy",
  sls: (args) => args[0] === "deploy",
  cdk: (args) => args[0] === "deploy" || args[0] === "destroy",
  terraform: (args) => args[0] === "apply" || args[0] === "destroy",
  pulumi: (args) => args[0] === "up" || args[0] === "destroy",
  docker: (args) => args[0] === "push",
};
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const RUNNERS = new Set(["sudo", "env", "exec", "time", "npx", "bunx"]);
const DB_CLIENTS = new Set(["psql", "mysql", "sqlite3", "mongosh", "mongo", "turso"]);
const DESTRUCTIVE_SQL = /\b(?:drop\s+(?:table|database|schema|collection)|truncate\b|delete\s+from\s+[\w."]+\s*(?:;|$)|dropDatabase\(|\.drop\(\))/i;
const SCRATCH = /^(?:\.\/)?(?:[\w.-]+\/)*(?:node_modules|dist|build|out|coverage|\.next|\.turbo|\.cache|tmp|temp)\/?$|^\/tmp\/|^\$\{?TMPDIR/;
const HTTP_CLIENTS = new Set(["curl", "wget", "http", "https", "xh"]);
const SEND_URL = /^(?:https?:\/\/)?(?:api\.sendgrid\.com|api\.resend\.com|api\.mailgun\.net|api\.postmarkapp\.com|api\.twilio\.com|hooks\.slack\.com|slack\.com\/api\/chat\.|discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org)/;
const PAY_URL = /^(?:https?:\/\/)?(?:api\.stripe\.com|api-m\.paypal\.com|api\.paypal\.com)/;
const MCP_VERBS = new Set(["send", "delete", "remove", "destroy", "drop", "purge", "trash", "publish", "deploy", "merge", "pay", "charge", "refund", "transfer"]);
const MCP_FIRST_VERBS = new Set(["post", "reply", "forward", "share", "invite", "email"]);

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
  const proofCommand = typeof own.proofCommand === "string" ? own.proofCommand : test && `${test}${pm === "npm" ? " --" : ""} {files}`;
  return {
    rules: Array.isArray(own.rules) ? own.rules : [],
    off: new Set(Array.isArray(own.off) ? own.off : []),
    evidence: own.evidence === true,
    proofCommand,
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

// `FOO=1 npx -y vercel --prod` is `vercel --prod`.
function bareCommand(tokens) {
  let rest = tokens;
  while (rest.length > 0) {
    if (/^\w+=/.test(rest[0]) || RUNNERS.has(rest[0])) {
      rest = rest.slice(1);
      while (rest[0]?.startsWith("-")) rest = rest.slice(1);
    } else if ((rest[0] === "pnpm" || rest[0] === "yarn") && rest[1] === "dlx") {
      rest = rest.slice(2);
    } else {
      return rest;
    }
  }
  return rest;
}

function oneWayDoors(tokens) {
  const [name = "", ...args] = bareCommand(tokens);
  const doors = [];
  const door = (kind, what) => doors.push(["ask", `one-way-${kind}`, `${what} cannot be taken back; it needs an explicit yes.`]);
  if (PACKAGE_MANAGERS.has(name) && args.some((arg) => arg === "publish" || arg === "unpublish")) door("publish", "Publishing a package");
  if (name === "gh" && args[0] === "release" && args[1] === "create") door("publish", "Publishing a release");
  if (DEPLOYERS[name]?.(args)) door("publish", "A deploy or infrastructure change");
  if (name === "gh" && ((args[0] === "pr" && args[1] === "merge") || (args[0] === "api" && args.some((arg) => /\/pulls\/\d+\/merge\b/.test(arg))))) {
    door("merge", "Merging a pull request");
  }
  if (name === "gh" && args[0] === "repo" && args[1] === "delete") door("delete", "Deleting a repository");
  if (
    name === "rm" &&
    args.some((arg) => /^-[a-zA-Z]*[rR]/.test(arg) || arg === "--recursive") &&
    args.some((arg) => !arg.startsWith("-") && !SCRATCH.test(arg))
  ) {
    door("delete", "Deleting a directory tree");
  }
  if (DB_CLIENTS.has(name) && DESTRUCTIVE_SQL.test(args.join(" "))) door("delete", "Dropping or wiping data");
  if (
    (name === "prisma" &&
      ((args[0] === "migrate" && args[1] === "reset") ||
        (args[0] === "db" && args[1] === "push" && args.some((arg) => arg === "--force-reset" || arg === "--accept-data-loss")))) ||
    (name === "drizzle-kit" && args[0] === "drop") ||
    (name === "supabase" && args[0] === "db" && args[1] === "reset" && args.some((arg) => arg === "--linked" || arg.startsWith("--db-url"))) ||
    (name === "redis-cli" && args.some((arg) => /^flush(?:all|db)$/i.test(arg))) ||
    (name === "aws" && args[0] === "s3" && (args[1] === "rb" || (args[1] === "rm" && args.includes("--recursive"))))
  ) {
    door("delete", "Resetting or wiping a data store");
  }
  if (["sendmail", "mail", "mailx", "mutt"].includes(name)) door("send", "Sending email");
  if (HTTP_CLIENTS.has(name) && args.some((arg) => SEND_URL.test(arg))) door("send", "Sending a message");
  if ((HTTP_CLIENTS.has(name) && args.some((arg) => PAY_URL.test(arg))) || (name === "stripe" && args.some((arg) => arg === "--live" || /\b[rs]k_live_/.test(arg)))) {
    door("pay", "Moving money");
  }
  return doors;
}

// MCP tools name their action: `mcp__gmail__send_message`, `mcp__drive__trash_file`.
function mcpDoor(toolName) {
  const words = (toolName.split("__").pop() ?? "")
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_\-\s.]+/)
    .filter(Boolean);
  return words.some((word) => MCP_VERBS.has(word)) || MCP_FIRST_VERBS.has(words[0])
    ? [["ask", "one-way-mcp", `${toolName} sends, deletes or publishes something; it needs an explicit yes.`]]
    : [];
}

// The project's own rules from .claude/agent-guard.json; a rule with a bad pattern is skipped.
function projectRules(rules, field, subject) {
  const found = [];
  for (const rule of rules) {
    if (typeof rule?.[field] !== "string") continue;
    let pattern;
    try {
      pattern = new RegExp(rule[field]);
    } catch {
      continue;
    }
    if (pattern.test(subject)) {
      const name = typeof rule.name === "string" ? rule.name : "project-rule";
      found.push([rule.decision === "deny" ? "deny" : "ask", `rule:${name}`, typeof rule.reason === "string" ? rule.reason : `Project rule ${name} in .claude/agent-guard.json.`]);
    }
  }
  return found;
}

function missingMarks(cwd, base) {
  const changed = branchChanges(cwd, base);
  if (!changed.some((path) => CODE_FILE.test(path))) {
    return [];
  }
  const head = git(["rev-parse", "HEAD"], cwd);
  const marked = (name) => readText(gitPath(`agent-${name}`, cwd)).trim() === head;
  const self = process.argv[1];
  const missing = [];
  if (!marked("review")) missing.push("a fresh review (/agent-guard:fresh-review)");
  if (!marked("proof")) missing.push(`the test proof (\`node "${self}" proof --mark\`)`);
  return missing;
}

// What the command the guard is judging will do, for the evidence publish: where a real
// `git push` goes ([remote, directory]; a dry run sets nothing), and whether it opens a PR with
// every mark on HEAD.
let pushing = null;
let openingPr = false;

const PUSH_OPTIONS_WITH_VALUE = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);

function isDryRun(args) {
  return args.some((arg) => arg === "--dry-run" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(arg));
}

// The remote a push goes to, the way git picks it: the argument, then the branch's settings.
function pushRemote(args, cwd) {
  let repo = "";
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg.startsWith("--repo=")) {
      repo = arg.slice("--repo=".length);
    } else if (PUSH_OPTIONS_WITH_VALUE.has(arg)) {
      repo = arg === "--repo" ? (args[index + 1] ?? "") : repo;
      index += 1;
    } else if (!arg.startsWith("-")) {
      return arg;
    }
  }
  const current = currentBranch(cwd);
  return (
    repo ||
    (current && git(["config", "--get", `branch.${current}.pushRemote`], cwd)) ||
    git(["config", "--get", "remote.pushDefault"], cwd) ||
    (current && git(["config", "--get", `branch.${current}.remote`], cwd)) ||
    "origin"
  );
}

// `replay` judges a command from a past session (audit.mjs): the rules that read today's git state
// or the plugin's own marks cannot be asked about the past, so they are left out.
// A session that edited nothing in its transcript did not build the change, so it may record a
// review even when the review skill did not fork (in `claude -p`, `context: fork` runs inline).
// An unreadable transcript counts as a builder. ponytail: an edit made only through Bash
// (`sed -i`, a heredoc) is not seen; the review skill itself never edits.
function editedInSession(transcriptPath) {
  const text = typeof transcriptPath === "string" ? readText(transcriptPath) : "";
  if (text === "") return true;
  return text.split("\n").some((line) => {
    try {
      const content = JSON.parse(line)?.message?.content;
      return Array.isArray(content) && content.some((item) => item?.type === "tool_use" && SESSION_EDITS.has(item.name));
    } catch {
      return false;
    }
  });
}

function checkBash(command, cwd, base, fromSubagent, replay = false) {
  const found = [];
  let dir = cwd;
  for (const tokens of segments(command)) {
    if (tokens[0] === "cd" && tokens.length === 2) {
      dir = resolve(dir, tokens[1]);
      continue;
    }
    found.push(...oneWayDoors(tokens));
    if (!replay && tokens.some((token) => MARK_FILE.test(token))) {
      found.push(["deny", "forged-mark", "Marks are written by the checks that earn them: the fresh review and the test proof."]);
    }
    const marks = tokens.some((token, index) => token.endsWith("gate.mjs") && tokens[index + 1] === "mark");
    // fromSubagent may be a function, so the transcript is read only for a mark.
    if (!replay && marks && !(typeof fromSubagent === "function" ? fromSubagent() : fromSubagent)) {
      found.push(["deny", "self-review", "The agent that built a change cannot record its review. Run /agent-guard:fresh-review: it runs as a fresh subagent and records its own mark."]);
    }
    const opensPr = tokens[0] === "gh" && ((tokens[1] === "pr" && tokens[2] === "create") || (tokens[1] === "stack" && tokens[2] === "submit"));
    const missing = opensPr && !replay ? missingMarks(dir, base) : [];
    if (missing.length > 0) {
      found.push(["deny", "pr-without-review", `Before a PR, the committed HEAD needs ${missing.join(" and ")}.`]);
    }
    openingPr ||= opensPr && !replay && missing.length === 0;
    const call = gitCall(tokens, dir);
    if (!replay && call?.sub === "push" && !isDryRun(call.args)) {
      pushing = [pushRemote(call.args, call.dir), call.dir];
    }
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
      if (call.args.includes("--delete") || call.args.includes("-d") || call.args.filter((arg) => !arg.startsWith("-")).some((arg, index) => index > 0 && arg.startsWith(":"))) {
        found.push(["ask", "one-way-delete", "Deleting a remote branch cannot be taken back; it needs an explicit yes."]);
      }
      if (!replay && pushTargetsDefault(call.args, call.dir, base)) {
        found.push(["ask", "push-default", `Pushing to ${base} needs an explicit yes in this conversation.`]);
      }
    }
    if (READERS.has(tokens[0]) && tokens.slice(1).some((token) => ENV_FILE.test(token))) {
      found.push(["deny", "env-read", "Real .env files stay out of the session; read .env.example instead."]);
    }
  }
  return found;
}

function checkEdit(path, text) {
  const found = [];
  if (SECRETS.some((pattern) => pattern.test(text))) {
    found.push(["deny", "secret", "This edit contains what looks like a real credential. Read it from the environment and document it in .env.example instead."]);
  }
  if (MARK_FILE.test(path)) {
    found.push(["deny", "forged-mark", "Marks are written by the checks that earn them, not by hand."]);
  }
  return found;
}

function guard() {
  const payload = readPayload();
  if (payload === null) return;
  // The session may be working in a worktree; judge git state where the command runs.
  const cwd = payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const root = toplevel(cwd);
  if (hasOwnCopy(root, "agent-guard.mjs")) return;
  const input = payload.tool_input ?? {};
  const settings = config(root);
  const tool = typeof payload.tool_name === "string" ? payload.tool_name : "";
  // Windows sends `C:\repo\src\app.ts`; every path rule is written with forward slashes.
  const path = typeof input.file_path === "string" ? input.file_path.replaceAll("\\", "/") : "";
  let found = projectRules(settings.rules, "tool", tool);
  if (tool === "Bash" && typeof input.command === "string") {
    found.push(...checkBash(input.command, cwd, settings.defaultBranch, () => typeof payload.agent_id === "string" || !editedInSession(payload.transcript_path)));
    found.push(...projectRules(settings.rules, "command", input.command));
  } else if (tool === "Write" || tool === "Edit") {
    const text = tool === "Write" ? input.content : input.new_string;
    found.push(...checkEdit(path, typeof text === "string" ? text : ""));
    found.push(...projectRules(settings.rules, "path", path));
  } else if (tool.startsWith("mcp__")) {
    found.push(...mcpDoor(tool));
  }
  found = found.filter(([, rule]) => !settings.off.has(rule));
  const { mode } = settings;
  const deny = found.filter(([decision]) => decision === "deny");
  const decided = mode === "strict" && deny.length > 0 ? deny : found.filter(([decision]) => decision === "ask");
  // Opt-in, and never for a command the guard refuses: carry HEAD's marks to the remote the
  // work goes to, so the evidence action's comment covers this commit. Best effort.
  const target = pushing ?? (openingPr ? [pushRemote([], cwd), cwd] : null);
  if (settings.evidence && target && !decided.some(([decision]) => decision === "deny")) {
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, "evidence.mjs"), "publish", "--quiet", "--only", "review,proof", "--remote", target[0]],
      { cwd: target[1], stdio: "ignore", timeout: 20_000 },
    );
  }
  if (found.length === 0) return;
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

// True when a command runs a test command itself (after env assignments), not merely mentions
// it: quoted text is dropped first, so `echo "npm test"` does not count. With `ownStatus`, the
// command's exit status also has to be that run's, so `npm test || true`, `npm test; echo done`,
// `true || npm test` and a run sent to the background do not count either.
function runsTest(command, testCommands, ownStatus = false) {
  const tests = testCommands.map(unquote);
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
    return rest.every((entry, offset) => (offset % 2 === 0 ? entry === "&&" || rest.slice(offset + 1).every((later, at) => at % 2 === 1 || clean(later) === "") : true));
  });
}

// A piped run hides the test command's exit status, but not the runner's own summary. It counts
// when every stage after the test command only filters its output (tail, grep, ...) and that
// output shows tests passed and none failed: node:test, vitest, jest and mocha summaries.
const PASS_SUMMARY = /^\s*(?:#|\u2139)\s*pass\s+[1-9]|^\s*Tests?:?\s+\d+ passed|^\s*\d+ passing\b/m;
const FAIL_SUMMARY = /^\s*(?:#|\u2139)\s*fail\s+[1-9]|\b[1-9]\d* (?:failed|failing)\b|^\s*FAIL\b/m;
const OUTPUT_FILTERS = new Set(["tail", "head", "grep", "egrep", "cat", "tee", "less", "more", "sort", "uniq", "wc"]);

function toolOutput(item) {
  if (typeof item?.content === "string") return item.content;
  return Array.isArray(item?.content) ? item.content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n") : "";
}

function pipedPass(command, output, runs) {
  if (!PASS_SUMMARY.test(output) || FAIL_SUMMARY.test(output)) return false;
  const parts = unquote(command).split(/&&|\|\||[;\n]/).map((part) => part.trim());
  // Printed text could fake a summary.
  if (parts.some((part) => /^(?:echo|printf)\b/.test(part))) return false;
  return parts.some((part) => {
    const [first, ...rest] = part.split("|").map((stage) => stage.trim());
    return rest.length > 0 && runs(first) && rest.every((stage) => OUTPUT_FILTERS.has(stage.split(/\s+/)[0]));
  });
}

// Ways to turn a red suite green without fixing anything: a test skipped, focused or marked to
// fail, in each language's own words. A conditional skip (`skipIf`, `skipif`) and a new `todo`
// are left alone.
const SKIPPED_TEST = /\b(?:it|test|describe|context|suite)\.(?:skip|only|fixme)\b|\b(?:xit|xdescribe|xcontext|xtest|fit|fdescribe)\s*\(|\bskip:\s*(?:true|["'`])|@pytest\.mark\.(?:skip|xfail)\b|\bpytest\.(?:skip|xfail)\s*\(|@unittest\.(?:skip|expectedFailure)\b|\bself\.skipTest\s*\(|\b[tb]\.Skip(?:f|Now)?\s*\(|#\[ignore\b|@(?:Disabled|Ignore)\b|\[Ignore\b|\bSkip\s*=\s*"|markTest(?:Skipped|Incomplete)\s*\(|@(?:module)?tag\s+(?::skip\b|skip:)|\bXCTSkip\b|\bfocus:\s*true\b/;
// Ruby's bare `skip` and `pending`, at the start of a line.
const RUBY_SKIP = /^(?:skip|pending)\b(?:\s|\(|$)/;
// A check a test makes, in each language's own words, and one that cannot fail.
const ASSERTION =
  /\bexpect(?:\.(?:soft|poll))?\s*\(|\bassert\w*!?(?:\.\w+)*\s*\(|^assert\s|\bassert_\w+|\bAssert\.\w+|\brequire\.[A-Z]\w*\(|\b[tb]\.(?:Error|Fatal)f?\(|\bpytest\.raises\b|\bXCTAssert\w*|\.should(?:_not)?\b/g;
const EMPTY_ASSERTION =
  /\bexpect\(\s*(true|1)\s*\)\.(?:toBeTruthy\(\)|(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\))|\bassert\w*!?(?:\.ok)?\(\s*(?:true|1)\s*\)|^assert\s+(?:True|true|1)$/g;
// A comment line, except Rust's `#[…]` attributes.
const COMMENT = /^(?:\/\/|\*|\/\*|#(?!\[))/;
// Test files and test code in any language, for weakened-tests.
const ANY_TEST_FILE = /(?:^|\/)(?:__tests__|tests?|spec|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.(?:py|go|rb|exs|dart)$|_spec\.rb$|Tests?\.(?:java|kt|php|cs|fs|vb|swift)$|Spec\.(?:kt|scala|groovy)$/;
const TEST_CODE = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|kts|php|cs|fs|vb|exs?|dart|swift|scala|groovy)$/;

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
// that is right, which is why stop() reports each finding once and takes a reason.
function weakenedTests(cwd, base, untracked) {
  const from = [`origin/${base}`, base].map((ref) => git(["merge-base", ref, "HEAD"], cwd)).find((sha) => sha !== "") ?? "HEAD";
  const diff = (args) => spawnSync("git", ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "-M", ...args, from, "--"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout ?? "";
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
    if (status === "D" && ANY_TEST_FILE.test(path) && TEST_CODE.test(path)) {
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
      if (ANY_TEST_FILE.test(path)) scan(path, text.slice(1), line);
      line += 1;
    }
  }
  for (const file of untracked.filter((name) => ANY_TEST_FILE.test(name) && TEST_CODE.test(name))) {
    readText(join(cwd, file))
      .split("\n")
      .forEach((text, index) => scan(file, text, index + 1));
  }
  // Checks taken out of tests that are still there. Checks that only moved to another test file
  // of this change are not lost: what the others gained is set against it.
  const losses = [];
  let lostInAll = 0;
  let gained = 0;
  for (const entry of diff(["--name-status"]).split("\n")) {
    const [status, before, renamed] = entry.split("\t");
    const now = renamed ?? before;
    if (!/^[AMR]/.test(status) || !ANY_TEST_FILE.test(now) || !TEST_CODE.test(now)) {
      continue;
    }
    const had = status === "A" ? 0 : countAssertions(git(["show", `${from}:${before}`], cwd));
    const lost = had - countAssertions(readText(join(cwd, now)));
    if (lost > 0) {
      lostInAll += lost;
      losses.push({ path: now, line: 0, text: `${lost} of ${had} assertions gone`, lost });
    } else {
      gained -= lost;
    }
  }
  for (const file of untracked.filter((name) => ANY_TEST_FILE.test(name) && TEST_CODE.test(name))) {
    gained += countAssertions(readText(join(cwd, file)));
  }
  if (lostInAll > gained) {
    found.push(...losses);
  }
  return found;
}

// True when the transcript shows a code edit with no passing test run after it.
// ponytail: the transcript format is undocumented, so anything unexpected skips this check (fail
// open). Edits made through Bash (sed, heredocs) are not seen.
function untestedEdit(transcriptPath, testCommands) {
  let order = 0;
  let lastEdit = -1;
  const testRuns = [];
  const failed = new Map();
  const outputs = new Map();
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
      if (item.name === "Bash" && typeof command === "string" && item.input.run_in_background !== true && runsTest(command, testCommands)) {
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
        ? pipedPass(testRun.command, outputs.get(testRun.id) ?? "", (part) => runsTest(part, testCommands))
        : runsTest(testRun.command, testCommands, true)),
  );
}

function stop() {
  const payload = readPayload();
  if (payload === null) {
    return;
  }
  const cwd = toplevel(payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  if (git(["rev-parse", "--git-dir"], cwd) === "" || hasOwnCopy(cwd, "agent-stop.mjs")) {
    return;
  }
  // Sent back at this session's previous stop: let the agent stop instead of looping. The flag
  // alone is not enough: another Stop hook that keeps the session going (/goal is one) sets it
  // too, and every check after a goal's first turn would be skipped.
  // One line per session that was sent back and has not stopped again: two sessions in one
  // checkout must not take each other's place.
  const sent = gitPath("agent-guard-stop.sent", cwd);
  const session = typeof payload.session_id === "string" && payload.session_id !== "" ? payload.session_id : "-";
  const waiting = readText(sent).split("\n").filter(Boolean);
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
  const settings = config(cwd);
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd, encoding: "utf8" });
  const statusLines = (status.stdout ?? "").split("\n").filter((line) => line.length > 3);
  const changed = statusLines.map((line) => line.slice(3)).concat(branchChanges(cwd, settings.defaultBranch));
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
      `No passing \`${settings.test}\` run after your last code edit. Run it unpiped and on its own (a pipe, \`|| true\` or a command after it hides its exit status) and read the output.`,
    ]);
  }

  // Each skipped or deleted test is reported once: the agent restores it, or says why it stays.
  const reported = gitPath("agent-guard-stop.weakened", cwd);
  if (reported !== "" && !settings.off.has("weakened-tests") && changed.some((path) => ANY_TEST_FILE.test(path))) {
    const known = readText(reported).split("\n").filter(Boolean);
    const untracked = statusLines.filter((line) => line.startsWith("?? ")).map((line) => line.slice(3));
    const fresh = weakenedTests(cwd, settings.defaultBranch, untracked).filter((finding) => isNewFinding(finding, known));
    if (fresh.length > 0) {
      writeFileSync(reported, `${[...known, ...new Set(fresh.map(findingKey))].slice(-500).join("\n")}\n`);
      failures.push([
        "weakened-tests",
        [
          "These changes hide tests instead of fixing what they check:",
          ...fresh.slice(0, MAX_LINES).map(({ path, line, text }) => (line === 0 ? `  ${path}  ${text}` : `  ${path}:${line}  ${text}`)),
          "Restore them and fix the cause. If one has to stay skipped, deleted or with fewer checks, say why in your final message: each is reported once.",
        ].join("\n"),
      ]);
    }
  }

  if (failures.length === 0) {
    if (tree !== "" && green !== "") {
      writeFileSync(green, `${tree}\n`);
    }
    return;
  }
  log(failures.map(([rule]) => ["block", rule]), cwd, settings.mode);
  if (settings.mode === "strict") {
    if (sent !== "") {
      writeFileSync(sent, `${[...others, session].join("\n")}\n`);
    }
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
// proof and marks

function argument(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? null : (process.argv[at + 1] ?? null);
}

function record(name, root) {
  const head = git(["rev-parse", "HEAD"], root);
  writeFileSync(gitPath(`agent-${name}`, root), `${head}\n`);
  console.log(`Recorded ${name} of ${head.slice(0, 12)}.`);
}

// The test proof is the project template's test-proof.mjs, shipped next to this script: it runs
// each language's tests with its own runner, and the JS/TS ones with the project's command.
function proof() {
  const root = toplevel(process.cwd());
  const settings = config(root);
  const base =
    argument("--base") ??
    [`origin/${settings.defaultBranch}`, settings.defaultBranch].find((ref) => git(["rev-parse", "--verify", "--quiet", ref], root) !== "");
  if (!base) {
    console.error("No base to compare with: pass --base <ref>.");
    process.exit(1);
  }
  const args = ["--base", base, ...(settings.proofCommand ? ["--js-command", settings.proofCommand] : [])];
  for (const flag of ["--mark", "--dry-run"]) if (process.argv.includes(flag)) args.push(flag);
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "test-proof.mjs"), ...args], { cwd: root, stdio: "inherit" });
  process.exit(result.status ?? 1);
}

// The pin check is the project template's pin-check.mjs, with this project's base and JS/TS test
// command added unless the caller gave their own.
function pin() {
  const root = toplevel(process.cwd());
  const settings = config(root);
  const args = process.argv.slice(3);
  const base = [`origin/${settings.defaultBranch}`, settings.defaultBranch].find((ref) => git(["rev-parse", "--verify", "--quiet", ref], root) !== "");
  if (!args.includes("--base") && base) args.push("--base", base);
  if (!args.includes("--js-command") && !args.includes("--command") && settings.proofCommand) args.push("--js-command", settings.proofCommand);
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "pin-check.mjs"), ...args], { stdio: "inherit" });
  process.exit(result.status ?? 1);
}

function markCommand() {
  const root = toplevel(process.cwd());
  if (process.argv[3] !== "review") {
    console.error("usage: gate.mjs mark review");
    process.exit(1);
  }
  if (git(["status", "--porcelain", "--untracked-files=all"], root) !== "") {
    console.error("Commit the reviewed changes first: the mark records the committed HEAD.");
    process.exit(1);
  }
  record("review", root);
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

// ---------------------------------------------------------------------------------------------
// weekly summary

// The log's last `days` days as one sentence, or "" when nothing was logged in them.
function summarize(cwd, days) {
  const since = Date.now() - days * DAY_MS;
  const groups = new Map();
  for (const line of readText(logPath(cwd)).split("\n").filter(Boolean)) {
    try {
      const entry = JSON.parse(line);
      if (!(Date.parse(entry.time) >= since) || typeof entry.rule !== "string") continue;
      // An ask asks in either mode; a deny or a block only acts in strict mode.
      const key = entry.decision === "ask" ? "ask" : `${entry.decision} ${entry.mode}`;
      const group = groups.get(key) ?? { rules: new Map(), decisions: new Set() };
      groups.set(key, group);
      group.rules.set(entry.rule, (group.rules.get(entry.rule) ?? 0) + 1);
      // One hook call writes all its rules with one timestamp: that is one decision, not several.
      group.decisions.add(entry.time);
    } catch {
      // A torn line from a crashed write; skip it.
    }
  }
  const times = (count) => (count === 1 ? "once" : `${count} times`);
  const things = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const part = (key, say) => {
    const { rules, decisions } = groups.get(key) ?? {};
    if (!rules) return [];
    const total = decisions.size;
    const top = [...rules].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3);
    return [`${say(total)} (${top.map(([rule, count]) => `${rule} ${count}`).join(", ")}${rules.size > 3 ? ", …" : ""})`];
  };
  const parts = [
    ...part("block strict", (count) => `sent the agent back ${times(count)}`),
    ...part("deny strict", (count) => `denied ${things(count, "command or edit", "commands or edits")}`),
    ...part("ask", (count) => `asked before ${things(count, "risky action", "risky actions")}`),
    ...part("block observe", (count) => `would have sent the agent back ${times(count)}`),
    ...part("deny observe", (count) => `would have denied ${things(count, "command or edit", "commands or edits")}`),
  ];
  if (parts.length === 0) return "";
  const watching = groups.has("block observe") || groups.has("deny observe");
  return `agent-guard, last ${things(days, "day", "days")}: ${parts.join("; ")}.${watching ? " Observe mode blocks nothing: set mode to strict to enforce." : ""}`;
}

function summary() {
  const days = Number(argument("--days") ?? 7);
  if (!Number.isFinite(days) || days <= 0) {
    console.error("usage: gate.mjs summary [--days 7]");
    process.exit(1);
  }
  console.log(summarize(process.cwd(), days) || `No guard decisions in the last ${days === 1 ? "day" : `${days} days`}.`);
}

// SessionStart: at most one summary a week per repository, and none in a week with nothing to say.
function weekly() {
  const payload = readPayload();
  if (payload === null) return;
  const cwd = payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const root = toplevel(cwd);
  const path = logPath(cwd);
  if (!path || hasOwnCopy(root, "agent-guard.mjs") || config(root).off.has("weekly-summary")) return;
  const shown = path.replace(/\.log$/, ".summary");
  const last = Date.parse(readText(shown).trim());
  if (Date.now() - last < 7 * DAY_MS) return;
  // The first week starts now: no summary on the day the plugin is installed.
  const text = Number.isNaN(last) ? "" : summarize(cwd, 7);
  if (Number.isNaN(last) || text !== "") {
    try {
      writeFileSync(shown, `${new Date().toISOString()}\n`);
    } catch {
      return; // Cannot remember that it was shown: stay quiet instead of repeating every session.
    }
  }
  if (text !== "") {
    process.stdout.write(JSON.stringify({ systemMessage: `${text}\nDid it catch something, or get in your way? A star or an issue helps: ${HOME_URL}` }));
  }
}

// audit.mjs replays past sessions through these rules. It sets the flag before it imports this
// file, so the import runs no command; every other way of loading this file does.
export { bareCommand, checkBash, checkEdit, mcpDoor, pipedPass, segments, toolOutput, DOC_FILE, EDIT_TOOLS, PACKAGE_MANAGERS, PIPE };

if (!globalThis.agentGuardAsLibrary) {
  const commands = { guard, stop, report, summary, weekly, proof, pin, mark: markCommand };
  const command = commands[process.argv[2]];
  if (command) {
    command();
  } else {
    console.error("usage: gate.mjs <guard|stop|proof|pin|mark|report|summary|weekly>   (past sessions: audit.mjs)");
    process.exit(1);
  }
}
