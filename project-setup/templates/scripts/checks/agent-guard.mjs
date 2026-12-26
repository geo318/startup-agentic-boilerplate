#!/usr/bin/env node
// PreToolUse guard for Claude Code and Codex: blocks what AGENTS.md forbids before it runs,
// instead of trusting the agent to remember. Deny wins over ask; anything it cannot parse is
// allowed.
//
//   Wired in .claude/settings.json → hooks.PreToolUse (Bash|Edit|Write and MCP tools). Reads the
//   payload on stdin.
//   agent-guard.mjs --codex      the same guard from .codex/hooks.json. A Codex hook cannot ask,
//                                so what would ask is denied with a note to hand it to the person;
//                                edits arrive as one patch; the pre-PR gate asks for the test
//                                proof and /verify only (no subagent identity to prove a fresh
//                                review with).
//   agent-guard.mjs --report     counts of every decision in the log, per rule
//   agent-guard.mjs --summary    the last 7 days of the log in one sentence
//   agent-guard.mjs --weekly     SessionStart hook: shows that sentence once a week. Silent in a
//                                week with nothing logged; "off": ["weekly-summary"] turns it off.
{{#if GITHUB}}
{{#unless LEAN}}
//   agent-guard.mjs --mark review|security-audit
//                                record that the committed HEAD was checked (the pre-PR gate reads it).
//                                Only a fresh subagent (the forked /review skill) may run it.
{{/unless}}
{{/if}}
//
// One-way doors (publish, deploy, merge, delete data, send, pay) always ask, in either mode.
// .claude/agent-guard.json, read at run time, adds the project's own rules and turns rules off:
//
//   { "mode": "strict",
//     "rules": [{ "name": "no-prod-db", "command": "--db-url\\s+\\S*prod", "decision": "deny",
//                 "reason": "Never touch the production database from a session." }],
//     "off": ["one-way-delete"]{{#if GITHUB}}{{#unless LEAN}},
//     "riskyPaths": ["(^|/)(billing|auth)/"]{{/unless}}{{/if}} }
//
// A rule matches "command" (a Bash command), "path" (a file an edit writes) or "tool" (a tool
// name, MCP tools included) as a regular expression. A correction that keeps coming back belongs
// here or in a test (/lock-in), not in another AGENTS.md line.
//
// Every deny/ask is appended to agent-guard.log in the git dir, shared by all worktrees. Prune a
// rule that has not fired in 60 days. Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Run from .codex/hooks.json: see --codex above.
const CODEX = process.argv.includes("--codex");

// strict: deny blocks. observe: deny is only logged (ask still asks). Switch to strict once the log
// shows a clean week.
const DEFAULT_MODE = "{{#if ADOPT}}observe{{else}}strict{{/if}}";
const DEFAULT_BRANCH = "{{DEFAULT_BRANCH}}";
{{#if GITHUB}}
{{#unless LEAN}}
// A branch touching these paths also needs /security-audit before a PR. "riskyPaths" in
// .claude/agent-guard.json replaces this list, so this file stays as the sync wrote it.
const RISKY_PATHS = /(^|\/)(routes?|api|auth|middleware|migrations?|uploads?|webhooks?)(\/|\.)/;
// A branch that changes only these needs no review gate (the docs-audit routine opens such PRs).
const DOC_FILE = /\.(?:md|mdx|txt)$/i;
const MARKS = ["review", "security-audit"];
const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
{{#if HAS_UI}}
// A branch touching these also needs a passing /verify run (the app driven like a user) before a PR.
const UI_FILE = /\.(?:[jt]sx|vue|svelte|css|scss|html)$/;
{{/if}}
{{/unless}}
{{/if}}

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
const READERS = new Set([
  "cat",
  "less",
  "more",
  "head",
  "tail",
  "grep",
  "rg",
  "source",
  ".",
  "bat",
]);

// Marks are written by the checks that earn them, never by hand.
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
const DESTRUCTIVE_SQL =
  /\b(?:drop\s+(?:table|database|schema|collection)|truncate\b|delete\s+from\s+[\w."]+\s*(?:;|$)|dropDatabase\(|\.drop\(\))/i;
const SCRATCH =
  /^(?:\.\/)?(?:[\w.-]+\/)*(?:node_modules|dist|build|out|coverage|\.next|\.turbo|\.cache|tmp|temp)\/?$|^\/tmp\/|^\$\{?TMPDIR/;
const HTTP_CLIENTS = new Set(["curl", "wget", "http", "https", "xh"]);
const SEND_URL =
  /^(?:https?:\/\/)?(?:api\.sendgrid\.com|api\.resend\.com|api\.mailgun\.net|api\.postmarkapp\.com|api\.twilio\.com|hooks\.slack\.com|slack\.com\/api\/chat\.|discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org)/;
const PAY_URL = /^(?:https?:\/\/)?(?:api\.stripe\.com|api-m\.paypal\.com|api\.paypal\.com)/;
const MCP_VERBS = new Set([
  "send",
  "delete",
  "remove",
  "destroy",
  "drop",
  "purge",
  "trash",
  "publish",
  "deploy",
  "merge",
  "pay",
  "charge",
  "refund",
  "transfer",
]);
const MCP_FIRST_VERBS = new Set(["post", "reply", "forward", "share", "invite", "email"]);

// `FOO=1 npx -y vercel --prod` is `vercel --prod`.
function bareCommand(tokens) {
  let rest = tokens;
  while (rest.length > 0) {
    if (/^\w+=/.test(rest[0]) || RUNNERS.has(rest[0])) {
      rest = rest.slice(1);
      while (rest[0]?.startsWith("-")) {
        rest = rest.slice(1);
      }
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
  const door = (kind, what) =>
    doors.push([
      "ask",
      `one-way-${kind}`,
      `${what} cannot be taken back; it needs an explicit yes.`,
    ]);
  if (PACKAGE_MANAGERS.has(name) && args.some((arg) => arg === "publish" || arg === "unpublish")) {
    door("publish", "Publishing a package");
  }
  if (name === "gh" && args[0] === "release" && args[1] === "create") {
    door("publish", "Publishing a release");
  }
  if (DEPLOYERS[name]?.(args)) {
    door("publish", "A deploy or infrastructure change");
  }
  if (
    name === "gh" &&
    ((args[0] === "pr" && args[1] === "merge") ||
      (args[0] === "api" && args.some((arg) => /\/pulls\/\d+\/merge\b/.test(arg))))
  ) {
    door("merge", "Merging a pull request");
  }
  if (name === "gh" && args[0] === "repo" && args[1] === "delete") {
    door("delete", "Deleting a repository");
  }
  if (
    name === "rm" &&
    args.some((arg) => /^-[a-zA-Z]*[rR]/.test(arg) || arg === "--recursive") &&
    args.some((arg) => !arg.startsWith("-") && !SCRATCH.test(arg))
  ) {
    door("delete", "Deleting a directory tree");
  }
  if (DB_CLIENTS.has(name) && DESTRUCTIVE_SQL.test(args.join(" "))) {
    door("delete", "Dropping or wiping data");
  }
  if (
    (name === "prisma" &&
      ((args[0] === "migrate" && args[1] === "reset") ||
        (args[0] === "db" &&
          args[1] === "push" &&
          args.some((arg) => arg === "--force-reset" || arg === "--accept-data-loss")))) ||
    (name === "drizzle-kit" && args[0] === "drop") ||
    (name === "supabase" &&
      args[0] === "db" &&
      args[1] === "reset" &&
      args.some((arg) => arg === "--linked" || arg.startsWith("--db-url"))) ||
    (name === "redis-cli" && args.some((arg) => /^flush(?:all|db)$/i.test(arg))) ||
    (name === "aws" &&
      args[0] === "s3" &&
      (args[1] === "rb" || (args[1] === "rm" && args.includes("--recursive"))))
  ) {
    door("delete", "Resetting or wiping a data store");
  }
  if (["sendmail", "mail", "mailx", "mutt"].includes(name)) {
    door("send", "Sending email");
  }
  if (HTTP_CLIENTS.has(name) && args.some((arg) => SEND_URL.test(arg))) {
    door("send", "Sending a message");
  }
  if (
    (HTTP_CLIENTS.has(name) && args.some((arg) => PAY_URL.test(arg))) ||
    (name === "stripe" && args.some((arg) => arg === "--live" || /\b[rs]k_live_/.test(arg)))
  ) {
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
    ? [
        [
          "ask",
          "one-way-mcp",
          `${toolName} sends, deletes or publishes something; it needs an explicit yes.`,
        ],
      ]
    : [];
}

function readConfig(cwd) {
  const root = git(["rev-parse", "--show-toplevel"], cwd) || cwd;
  try {
    const config = JSON.parse(readFileSync(join(root, ".claude", "agent-guard.json"), "utf8"));
    return config !== null && typeof config === "object" ? config : {};
  } catch {
    return {};
  }
}

// The project's own rules from .claude/agent-guard.json; a rule with a bad pattern is skipped.
function projectRules(config, field, subject) {
  const found = [];
  for (const rule of Array.isArray(config.rules) ? config.rules : []) {
    if (typeof rule?.[field] !== "string") {
      continue;
    }
    let pattern;
    try {
      pattern = new RegExp(rule[field]);
    } catch {
      continue;
    }
    if (pattern.test(subject)) {
      const name = typeof rule.name === "string" ? rule.name : "project-rule";
      found.push([
        rule.decision === "deny" ? "deny" : "ask",
        `rule:${name}`,
        typeof rule.reason === "string"
          ? rule.reason
          : `Project rule ${name} in .claude/agent-guard.json.`,
      ]);
    }
  }
  return found;
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function logPath(cwd) {
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
  return common ? join(common, "agent-guard.log") : "";
}

function branch(cwd) {
  return git(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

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

function pushTargetsDefault(args, cwd) {
  if (args.includes("--all") || args.includes("--mirror")) {
    return true;
  }
  const refspecs = args.filter((arg) => !arg.startsWith("-")).slice(1);
  if (refspecs.length === 0) {
    return branch(cwd) === DEFAULT_BRANCH;
  }
  return refspecs.some((refspec) => {
    const target = refspec
      .replace(/^\+/, "")
      .split(":")
      .pop()
      .replace(/^refs\/heads\//, "");
    return target === DEFAULT_BRANCH || (target === "HEAD" && branch(cwd) === DEFAULT_BRANCH);
  });
}

function isForce(args) {
  return args.some(
    (arg) =>
      arg === "-f" || arg.startsWith("--force") || (!arg.startsWith("-") && arg.startsWith("+")),
  );
}
{{#if GITHUB}}
{{#unless LEAN}}

// Per worktree: marks belong to the HEAD of the checkout that wrote them.
function gitPath(name, cwd) {
  return git(["rev-parse", "--path-format=absolute", "--git-path", name], cwd);
}

function branchChanges(cwd) {
  for (const ref of [`origin/${DEFAULT_BRANCH}`, DEFAULT_BRANCH]) {
    const result = spawnSync("git", ["diff", "--name-only", `${ref}...HEAD`], {
      cwd,
      encoding: "utf8",
    });
    if (result.status === 0) {
      return result.stdout.split("\n").filter(Boolean);
    }
  }
  return null;
}

// Set when a command opens a PR and every mark it needs is on HEAD.
let openingPr = false;
// Where a real `git push` in the command goes: [remote, directory]. A dry run sets nothing.
let pushing = null;

const PUSH_OPTIONS_WITH_VALUE = new Set([
  "-o",
  "--push-option",
  "--receive-pack",
  "--exec",
  "--repo",
]);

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
  const current = branch(cwd);
  return (
    repo ||
    (current && git(["config", "--get", `branch.${current}.pushRemote`], cwd)) ||
    git(["config", "--get", "remote.pushDefault"], cwd) ||
    (current && git(["config", "--get", `branch.${current}.remote`], cwd)) ||
    "origin"
  );
}

// Carry HEAD's marks and /verify screenshots to the remote the work goes to, so the Evidence
// workflow's comment covers this commit. Best effort; a failed publish never blocks anything.
function publishEvidence(cwd, remote) {
  spawnSync(
    process.execPath,
    [join(import.meta.dirname, "evidence.mjs"), "publish", "--quiet", "--remote", remote],
    { cwd, stdio: "ignore", timeout: 20_000 },
  );
}

// The project's own risky paths, or the default when it names none. A pattern that does not
// parse falls back to the default too: a typo must not switch the audit off.
function riskyPaths(cwd) {
  const own = readConfig(cwd).riskyPaths;
  if (!Array.isArray(own) || own.length === 0) {
    return [RISKY_PATHS];
  }
  try {
    return own.map((pattern) => new RegExp(pattern));
  } catch {
    return [RISKY_PATHS];
  }
}

function missingReviews(cwd) {
  // No base to compare with: judge it as a code change.
  const changed = branchChanges(cwd) ?? [""];
  if (changed.every((path) => DOC_FILE.test(path))) {
    return [];
  }
  const head = git(["rev-parse", "HEAD"], cwd);
  const marked = (name) => readText(gitPath(`agent-${name}`, cwd)).trim() === head;
  const missing = [];
  const risky = riskyPaths(cwd);
  if (!CODEX && !marked("review")) {
    missing.push("/review");
  }
  if (
    !CODEX &&
    changed.some((path) => risky.some((pattern) => pattern.test(path))) &&
    !marked("security-audit")
  ) {
    missing.push("/security-audit");
  }
  if (changed.some((path) => CODE_FILE.test(path)) && !marked("proof")) {
    missing.push("`{{RUNTIME}} scripts/checks/test-proof.mjs --mark`");
  }
{{#if HAS_UI}}
  if (changed.some((path) => UI_FILE.test(path)) && !marked("verify")) {
    missing.push("/verify");
  }
{{/if}}
  return missing;
}

// A session that edited nothing in its transcript did not build the change, so it may record a
// review even when the review skill did not fork (in `claude -p`, `context: fork` runs inline).
// An unreadable transcript counts as a builder. ponytail: an edit made only through Bash
// (`sed -i`, a heredoc) is not seen; the review skill itself never edits.
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function editedInSession(transcriptPath) {
  const text = typeof transcriptPath === "string" ? readText(transcriptPath) : "";
  if (text === "") {
    return true;
  }
  return text.split("\n").some((line) => {
    try {
      const content = JSON.parse(line)?.message?.content;
      return (
        Array.isArray(content) &&
        content.some((item) => item?.type === "tool_use" && EDIT_TOOLS.has(item.name))
      );
    } catch {
      return false;
    }
  });
}

// The review marks come from the forked /review and /security-audit skills. Claude Code tags a
// tool call made inside a subagent with agent_id; the main session's calls carry none.
function checkSelfReview(command, payload) {
  const marks = segments(command).some((tokens) =>
    tokens.some(
      (token, index) => token.endsWith("agent-guard.mjs") && tokens[index + 1] === "--mark",
    ),
  );
  return marks && typeof payload.agent_id !== "string" && editedInSession(payload.transcript_path)
    ? [
        [
          "deny",
          "self-review",
          "The agent that built a change cannot record its review. Run /review (and /security-audit): each runs as a fresh subagent and records its own mark.",
        ],
      ]
    : [];
}

function mark(name) {
  if (!MARKS.includes(name)) {
    console.error(`usage: agent-guard.mjs --mark <${MARKS.join("|")}>`);
    process.exit(1);
  }
  if (git(["status", "--porcelain", "--untracked-files=all"]) !== "") {
    console.error("Commit the checked changes first: the mark records the committed HEAD.");
    process.exit(1);
  }
  const head = git(["rev-parse", "HEAD"]);
  writeFileSync(gitPath(`agent-${name}`), `${head}\n`);
  console.log(`Recorded ${name} of ${head.slice(0, 12)}.`);
}
{{/unless}}
{{/if}}

function checkBash(command, cwd) {
  const found = [];
  let dir = cwd;
  for (const tokens of segments(command)) {
    if (tokens[0] === "cd" && tokens.length === 2) {
      dir = resolve(dir, tokens[1]);
      continue;
    }
    found.push(...oneWayDoors(tokens));
    if (tokens.some((token) => MARK_FILE.test(token))) {
      found.push([
        "deny",
        "forged-mark",
        "Marks are written by the checks that earn them: /review, /security-audit, test-proof.mjs and /verify.",
      ]);
    }
    const call = gitCall(tokens, dir);
    if (
      call?.sub === "commit" &&
      call.args.some((arg) => arg === "--no-verify" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(arg))
    ) {
      found.push([
        "deny",
        "no-verify",
        "Never bypass git hooks. Fix what the hook reports instead.",
      ]);
    }
    if (call?.sub === "push") {
      if (call.args.includes("--no-verify")) {
        found.push([
          "deny",
          "no-verify",
          "Never bypass git hooks. Fix what the hook reports instead.",
        ]);
      }
      if (isForce(call.args)) {
        found.push([
          "ask",
          "force-push",
          "Force push rewrites shared history; it needs an explicit yes.",
        ]);
      }
      if (
        call.args.includes("--delete") ||
        call.args.includes("-d") ||
        call.args
          .filter((arg) => !arg.startsWith("-"))
          .some((arg, index) => index > 0 && arg.startsWith(":"))
      ) {
        found.push([
          "ask",
          "one-way-delete",
          "Deleting a remote branch cannot be taken back; it needs an explicit yes.",
        ]);
      }
      if (pushTargetsDefault(call.args, call.dir)) {
        found.push([
          "ask",
          "push-default",
          `Pushing to ${DEFAULT_BRANCH} needs an explicit yes in this conversation.`,
        ]);
      }
    }
{{#if GITHUB}}
{{#unless LEAN}}
    if (call?.sub === "push" && !isDryRun(call.args)) {
      pushing = [pushRemote(call.args, call.dir), call.dir];
    }
{{/unless}}
{{/if}}
    if (READERS.has(tokens[0]) && tokens.slice(1).some((token) => ENV_FILE.test(token))) {
      found.push([
        "deny",
        "env-read",
        "Real .env files stay out of the session; read .env.example instead.",
      ]);
    }
{{#if GITHUB}}
{{#unless LEAN}}
    const opensPr =
      tokens[0] === "gh" &&
      ((tokens[1] === "pr" && tokens[2] === "create") ||
        (tokens[1] === "stack" && tokens[2] === "submit"));
    const missing = opensPr ? missingReviews(dir) : [];
    openingPr ||= opensPr && missing.length === 0;
    if (missing.length > 0) {
      found.push([
        "deny",
        "pr-without-review",
        `Before a PR, the committed HEAD needs ${missing.join(", ")}. /review and /security-audit run as fresh subagents and record their own marks; the scripts record theirs when they pass.`,
      ]);
    }
{{/unless}}
{{/if}}
  }
  return found;
}

function checkEdit(path, text) {
  const found = [];
  if (SECRETS.some((pattern) => pattern.test(text))) {
    found.push([
      "deny",
      "secret",
      "This edit contains what looks like a real credential. Use the env module and .env.example instead.",
    ]);
  }
  if (MARK_FILE.test(path)) {
    found.push([
      "deny",
      "forged-mark",
      "Marks are written by the checks that earn them, not by hand.",
    ]);
  }
  return found;
}

function log(found, cwd, mode) {
  try {
    const path = logPath(cwd);
    const time = new Date().toISOString();
    for (const [decision, rule] of found) {
      appendFileSync(path, `${JSON.stringify({ time, rule, decision, mode })}\n`);
    }
  } catch {
    // Logging is best effort; the decision already went out.
  }
}

function report() {
  const counts = new Map();
  for (const line of readText(logPath()).split("\n").filter(Boolean)) {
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

const DAY_MS = 24 * 60 * 60 * 1000;
const HOME_URL = "https://github.com/geo318/startup-agentic-boilerplate";

// The log's last seven days as one sentence, or "" when nothing was logged in them. The Stop hook
// writes the "block" lines.
function summarize(cwd) {
  const since = Date.now() - 7 * DAY_MS;
  const groups = new Map();
  for (const line of readText(logPath(cwd)).split("\n").filter(Boolean)) {
    try {
      const entry = JSON.parse(line);
      if (!(Date.parse(entry.time) >= since) || typeof entry.rule !== "string") {
        continue;
      }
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
    if (!rules) {
      return [];
    }
    const total = decisions.size;
    const top = [...rules].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3);
    const named = top.map(([rule, count]) => `${rule} ${count}`).join(", ");
    return [`${say(total)} (${named}${rules.size > 3 ? ", …" : ""})`];
  };
  const edits = ["command or edit", "commands or edits"];
  const parts = [
    ...part("block strict", (count) => `sent the agent back ${times(count)}`),
    ...part("deny strict", (count) => `denied ${things(count, ...edits)}`),
    ...part("ask", (count) => `asked before ${things(count, "risky action", "risky actions")}`),
    ...part("deny observe", (count) => `would have denied ${things(count, ...edits)}`),
  ];
  if (parts.length === 0) {
    return "";
  }
  const watching = groups.has("deny observe")
    ? ' Observe mode denies nothing: set "mode": "strict" in .claude/agent-guard.json to enforce.'
    : "";
  return `agent-guard, last 7 days: ${parts.join("; ")}.${watching}`;
}

// SessionStart: at most one summary a week per repository, and none in a week with nothing to say.
function weekly() {
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return;
  }
  const cwd = payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const path = logPath(cwd);
  const off = readConfig(cwd).off;
  if (!path || (Array.isArray(off) && off.includes("weekly-summary"))) {
    return;
  }
  const shown = path.replace(/\.log$/, ".summary");
  const last = Date.parse(readText(shown).trim());
  if (Date.now() - last < 7 * DAY_MS) {
    return;
  }
  // The first week starts now: no summary on the day the project is set up.
  const text = Number.isNaN(last) ? "" : summarize(cwd);
  if (Number.isNaN(last) || text !== "") {
    try {
      writeFileSync(shown, `${new Date().toISOString()}\n`);
    } catch {
      return; // Cannot remember that it was shown: stay quiet instead of repeating every session.
    }
  }
  if (text !== "") {
    const ask = `Did it catch something, or get in your way? A star or an issue helps: ${HOME_URL}`;
    process.stdout.write(JSON.stringify({ systemMessage: `${text}\n${ask}` }));
  }
}

function main() {
  if (process.argv.includes("--report")) {
    report();
    return;
  }
  if (process.argv.includes("--summary")) {
    console.log(summarize() || "No guard decisions in the last 7 days.");
    return;
  }
  if (process.argv.includes("--weekly")) {
    weekly();
    return;
  }
{{#if GITHUB}}
{{#unless LEAN}}
  if (process.argv[2] === "--mark") {
    mark(process.argv[3]);
    return;
  }
{{/unless}}
{{/if}}
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return;
  }
  // The session may be working in a worktree; judge git state where the command runs.
  const cwd = payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const input = payload.tool_input ?? {};
  const tool = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const config = readConfig(cwd);
  const mode = config.mode === "observe" || config.mode === "strict" ? config.mode : DEFAULT_MODE;
  // Windows sends `C:\repo\src\app.ts`; every path rule is written with forward slashes.
  const path = typeof input.file_path === "string" ? input.file_path.replaceAll("\\", "/") : "";
  let found = projectRules(config, "tool", tool);
  // Codex sends an edit as one patch, under `apply_patch` or as the text of a shell call.
  const patch =
    typeof input.command === "string" &&
    (tool === "apply_patch" || input.command.trimStart().startsWith("*** Begin Patch"));
  const shell = tool === "Bash" || (CODEX && !tool.startsWith("mcp__"));
  if (shell && !patch && typeof input.command === "string") {
    found.push(...checkBash(input.command, cwd));
{{#if GITHUB}}
{{#unless LEAN}}
    found.push(...checkSelfReview(input.command, payload));
{{/unless}}
{{/if}}
    found.push(...projectRules(config, "command", input.command));
  } else if (tool === "Write" || tool === "Edit") {
    const text = tool === "Write" ? input.content : input.new_string;
    found.push(...checkEdit(path, typeof text === "string" ? text : ""));
    found.push(...projectRules(config, "path", path));
  } else if (patch) {
    // One patch for all files: judge each file it names, and the lines it adds.
    const added = input.command
      .split("\n")
      .filter((line) => line.startsWith("+"))
      .map((line) => line.slice(1))
      .join("\n");
    for (const [, file] of input.command.matchAll(
      /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm,
    )) {
      const target = file.trim().replaceAll("\\", "/");
      found.push(...checkEdit(target, added));
      found.push(...projectRules(config, "path", target));
    }
    // A secret in the patch is one finding, not one per file.
    found = found.filter(
      (entry, index) => found.findIndex(([, rule]) => rule === entry[1]) === index,
    );
  } else if (tool.startsWith("mcp__")) {
    found.push(...mcpDoor(tool));
  }
  const off = new Set(Array.isArray(config.off) ? config.off : []);
  found = found.filter(([, rule]) => !off.has(rule));
  const deny = mode === "strict" ? found.filter(([decision]) => decision === "deny") : [];
  const decided = deny.length > 0 ? deny : found.filter(([decision]) => decision === "ask");
  if (decided.length > 0) {
    const asks = decided[0][0] === "ask";
    const reason = decided.map(([, , text]) => text).join(" ");
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          // Codex ignores "ask" and runs the tool: the nearest it has is a deny the person lifts.
          permissionDecision: CODEX ? "deny" : decided[0][0],
          permissionDecisionReason:
            CODEX && asks
              ? `${reason} This needs the person: stop, show them the exact command, and let them run it.`
              : reason,
        },
      }),
    );
  }
  log(found, cwd, mode);
{{#if GITHUB}}
{{#unless LEAN}}
  // Not on a command the guard refuses: nothing leaves the machine for a push that will not run.
  const refused =
    decided.some(([decision]) => decision === "deny") || (CODEX && decided.length > 0);
  if (!refused && pushing) {
    publishEvidence(pushing[1], pushing[0]);
  } else if (!refused && openingPr) {
    publishEvidence(cwd, pushRemote([], cwd));
  }
{{/unless}}
{{/if}}
}

main();
