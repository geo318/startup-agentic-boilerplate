#!/usr/bin/env node
// Claude Code PreToolUse guard: blocks what AGENTS.md forbids before it runs, instead of trusting
// the agent to remember. Deny wins over ask; anything it cannot parse is allowed.
//
//   Wired in .claude/settings.json → hooks.PreToolUse (Bash|Edit|Write). Reads the payload on stdin.
//   agent-guard.mjs --report     counts of every decision in the log, per rule
//
// Every deny/ask is appended to .git/agent-guard.log. Prune a rule that has not fired in 60 days.
// Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

// strict: deny blocks. observe: deny is only logged (ask still asks). Switch to strict once the log
// shows a clean week.
const MODE = "{{#if ADOPT}}observe{{else}}strict{{/if}}";
const DEFAULT_BRANCH = "{{DEFAULT_BRANCH}}";
{{#if GITHUB}}
{{#unless LEAN}}
// A branch touching these paths also needs /security-audit before a PR. Edit for this project.
const RISKY_PATHS = /(^|\/)(routes?|api|auth|middleware|migrations?|uploads?|webhooks?)(\/|\.)/;
{{/unless}}
{{/if}}
const LOG = "agent-guard.log";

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

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function gitPath(name) {
  return git(["rev-parse", "--git-path", name]);
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

// ponytail: heuristic shell parsing (heredocs and quoted text dropped, split on operators). It
// catches ordinary commands, not deliberate obfuscation; git hooks and CI are the backstop.
function segments(command) {
  return command
    .replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\s*\1\b/g, "")
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''")
    .split(/&&|\|\||[;|\n]/)
    .map((segment) => segment.trim().split(/\s+/).filter(Boolean))
    .filter((tokens) => tokens.length > 0);
}

function gitCall(tokens) {
  const at = tokens.indexOf("git");
  if (at === -1) {
    return null;
  }
  let index = at + 1;
  while (index < tokens.length && tokens[index].startsWith("-")) {
    index += tokens[index] === "-C" || tokens[index] === "-c" ? 2 : 1;
  }
  return { sub: tokens[index], args: tokens.slice(index + 1) };
}

function pushTargetsDefault(args) {
  if (args.includes("--all") || args.includes("--mirror")) {
    return true;
  }
  const refspecs = args.filter((arg) => !arg.startsWith("-")).slice(1);
  if (refspecs.length === 0) {
    return git(["symbolic-ref", "--quiet", "--short", "HEAD"]) === DEFAULT_BRANCH;
  }
  return refspecs.some((refspec) => {
    const target = refspec
      .replace(/^\+/, "")
      .split(":")
      .pop()
      .replace(/^refs\/heads\//, "");
    return (
      target === DEFAULT_BRANCH ||
      (target === "HEAD" && git(["symbolic-ref", "--quiet", "--short", "HEAD"]) === DEFAULT_BRANCH)
    );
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

function reviewedCommit(name) {
  return readText(gitPath(name)).trim();
}

function branchChanges() {
  for (const ref of [`origin/${DEFAULT_BRANCH}`, DEFAULT_BRANCH]) {
    const result = spawnSync("git", ["diff", "--name-only", `${ref}...HEAD`], { encoding: "utf8" });
    if (result.status === 0) {
      return result.stdout.split("\n").filter(Boolean);
    }
  }
  return [];
}

function missingReviews() {
  const head = git(["rev-parse", "HEAD"]);
  const missing = [];
  if (reviewedCommit("agent-review") !== head) {
    missing.push("/review");
  }
  if (
    branchChanges().some((path) => RISKY_PATHS.test(path)) &&
    reviewedCommit("agent-security-audit") !== head
  ) {
    missing.push("/security-audit");
  }
  return missing;
}
{{/unless}}
{{/if}}

function checkBash(command) {
  const found = [];
  for (const tokens of segments(command)) {
    const call = gitCall(tokens);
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
      if (pushTargetsDefault(call.args)) {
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
    if (tokens[0] === "gh" && tokens[1] === "pr" && tokens[2] === "create") {
      const missing = missingReviews();
      if (missing.length > 0) {
        found.push([
          "deny",
          "pr-without-review",
          `Run ${missing.join(" and ")} on the current commit before opening a PR; each records the commit it checked.`,
        ]);
      }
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

function log(decision, rule) {
  const path = gitPath(LOG);
  if (path) {
    appendFileSync(
      path,
      `${JSON.stringify({ time: new Date().toISOString(), rule, decision, mode: MODE })}\n`,
    );
  }
}

function report() {
  const counts = new Map();
  for (const line of readText(gitPath(LOG)).split("\n").filter(Boolean)) {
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
  process.chdir(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  if (process.argv.includes("--report")) {
    report();
    return;
  }
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return;
  }
  const input = payload.tool_input ?? {};
  let found = [];
  if (payload.tool_name === "Bash" && typeof input.command === "string") {
    found = checkBash(input.command);
  } else if (payload.tool_name === "Write" && typeof input.content === "string") {
    found = checkEdit(input.content);
  } else if (payload.tool_name === "Edit" && typeof input.new_string === "string") {
    found = checkEdit(input.new_string);
  }
  for (const [decision, rule] of found) {
    log(decision, rule);
  }
  const deny = MODE === "strict" ? found.filter(([decision]) => decision === "deny") : [];
  const decided = deny.length > 0 ? deny : found.filter(([decision]) => decision === "ask");
  if (decided.length === 0) {
    return;
  }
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

main();
