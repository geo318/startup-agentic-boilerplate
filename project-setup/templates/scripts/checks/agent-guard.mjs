#!/usr/bin/env node
// Claude Code PreToolUse guard: blocks what AGENTS.md forbids before it runs, instead of trusting
// the agent to remember. Deny wins over ask; anything it cannot parse is allowed.
//
//   Wired in .claude/settings.json → hooks.PreToolUse (Bash|Edit|Write). Reads the payload on stdin.
//   agent-guard.mjs --report     counts of every decision in the log, per rule
{{#if GITHUB}}
{{#unless LEAN}}
//   agent-guard.mjs --mark review|security-audit
//                                record that the committed HEAD was checked (the pre-PR gate reads it)
{{/unless}}
{{/if}}
//
// Every deny/ask is appended to agent-guard.log in the git dir, shared by all worktrees. Prune a
// rule that has not fired in 60 days. Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync{{#if GITHUB}}{{#unless LEAN}}, writeFileSync{{/unless}}{{/if}} } from "node:fs";
import { join, resolve } from "node:path";

// strict: deny blocks. observe: deny is only logged (ask still asks). Switch to strict once the log
// shows a clean week.
const MODE = "{{#if ADOPT}}observe{{else}}strict{{/if}}";
const DEFAULT_BRANCH = "{{DEFAULT_BRANCH}}";
{{#if GITHUB}}
{{#unless LEAN}}
// A branch touching these paths also needs /security-audit before a PR. Edit for this project.
const RISKY_PATHS = /(^|\/)(routes?|api|auth|middleware|migrations?|uploads?|webhooks?)(\/|\.)/;
// A branch that changes only these needs no review gate (the docs-audit routine opens such PRs).
const DOC_FILE = /\.(?:md|mdx|txt)$/i;
const MARKS = ["review", "security-audit"];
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

function missingReviews(cwd) {
  // No base to compare with: judge it as a code change.
  const changed = branchChanges(cwd) ?? [""];
  if (changed.every((path) => DOC_FILE.test(path))) {
    return [];
  }
  const head = git(["rev-parse", "HEAD"], cwd);
  const marked = (name) => readText(gitPath(`agent-${name}`, cwd)).trim() === head;
  const missing = [];
  if (!marked("review")) {
    missing.push("/review");
  }
  if (changed.some((path) => RISKY_PATHS.test(path)) && !marked("security-audit")) {
    missing.push("/security-audit");
  }
  return missing;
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
      if (pushTargetsDefault(call.args, call.dir)) {
        found.push([
          "ask",
          "push-default",
          `Pushing to ${DEFAULT_BRANCH} needs an explicit yes in this conversation.`,
        ]);
      }
    }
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
    if (missing.length > 0) {
      found.push([
        "deny",
        "pr-without-review",
        `Run ${missing.join(" and ")} on the committed HEAD, then record each with \`{{RUNTIME}} scripts/checks/agent-guard.mjs --mark <review|security-audit>\`.`,
      ]);
    }
{{/unless}}
{{/if}}
  }
  return found;
}

function checkEdit(text) {
  return SECRETS.some((pattern) => pattern.test(text))
    ? [
        [
          "deny",
          "secret",
          "This edit contains what looks like a real credential. Use the env module and .env.example instead.",
        ],
      ]
    : [];
}

function log(found, cwd) {
  try {
    const path = logPath(cwd);
    const time = new Date().toISOString();
    for (const [decision, rule] of found) {
      appendFileSync(path, `${JSON.stringify({ time, rule, decision, mode: MODE })}\n`);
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

function main() {
  if (process.argv.includes("--report")) {
    report();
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
  let found = [];
  if (payload.tool_name === "Bash" && typeof input.command === "string") {
    found = checkBash(input.command, cwd);
  } else if (payload.tool_name === "Write" && typeof input.content === "string") {
    found = checkEdit(input.content);
  } else if (payload.tool_name === "Edit" && typeof input.new_string === "string") {
    found = checkEdit(input.new_string);
  }
  const deny = MODE === "strict" ? found.filter(([decision]) => decision === "deny") : [];
  const decided = deny.length > 0 ? deny : found.filter(([decision]) => decision === "ask");
  if (decided.length > 0) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: decided[0][0],
          permissionDecisionReason: decided.map(([, , reason]) => reason).join(" "),
        },
      }),
    );
  }
  log(found, cwd);
}

main();
