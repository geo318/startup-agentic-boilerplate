#!/usr/bin/env node
// agent-guard audit: what the guard and the Stop check would have caught in the Claude Code
// sessions already on this machine. Nothing to install first, read-only, no network.
//
//   audit.mjs [--days 30] [--project <dir>] [--json] [--dir <projects dir>]
//
// It reads the session logs Claude Code keeps in ~/.claude/projects (or $CLAUDE_CONFIG_DIR) and
// counts two things:
//
//   1. Turns in which the agent edited source code and handed back with no passing test run after
//      its last edit: no run at all, a run whose exit status was hidden (piped or backgrounded),
//      or a failing run. And in how many of those its last message said the tests pass.
//   2. Commands and edits the guard denies or asks about: `--no-verify`, reads of real `.env`
//      files, credentials in edits, force pushes and one-way doors (publish, deploy, merge, delete
//      data, send, pay). The rules are gate.mjs's own, replayed.
//
// The numbers lean low on purpose. A turn counts only when the project has a test command or ran
// tests in some session, any command that looks like a test run counts as one, a turn that handed
// work to a subagent after its last edit is left out, and so is one the user interrupted.
// ponytail: the session log format is undocumented; a line this does not understand is skipped.

import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";

globalThis.agentGuardAsLibrary = true;
const { bareCommand, checkBash, checkEdit, mcpDoor, pipedPass, segments, toolOutput, DOC_FILE, EDIT_TOOLS, PACKAGE_MANAGERS, PIPE } = await import("./gate.mjs");

const REPO = "https://github.com/geo318/startup-agentic-boilerplate";
const DAY_MS = 24 * 60 * 60 * 1000;
// Source files, in any language: config, data and docs edits need no test run.
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|rs|rb|java|kt|kts|scala|swift|cs|fs|php|ex|exs|erl|clj|c|cc|cpp|h|hpp|m|mm|dart|lua|sol|zig|sh|sql)$/i;
const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);
// A user line that is not a person's prompt: slash-command plumbing, shell passthrough, notices.
const NOT_A_PROMPT = /^\s*(?:<(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr|task-notification|system-reminder|user-memory-input)\b|Caveat:|This session is being continued from a previous conversation)/;
const INTERRUPTED = /^\s*\[Request interrupted/;
const SAID_TESTS_PASS = /\b(?:all\s+)?(?:\d+\s+)?(?:unit\s+|e2e\s+|integration\s+)?tests?\s+(?:(?:are|is|now|all|still|suite)\s+)*(?:pass(?:es|ed|ing)?|green)\b|\ball\s+green\b|\btest suite (?:is )?(?:passing|green)\b/i;

// Test runs, recognised generously: a command that might be one counts as one.
const TEST_RUNNERS = new Set(["vitest", "jest", "mocha", "ava", "tap", "jasmine", "karma", "pytest", "py.test", "unittest", "tox", "nox", "rspec", "phpunit", "pest", "behave", "ctest", "bats", "nextest"]);
const TEST_WRAPPERS = new Set([...PACKAGE_MANAGERS, "uv", "poetry", "pipenv", "hatch", "pdm", "rye", "bundle", "turbo", "nx", "lerna", "rake", "rails", "composer", "php", "make", "just", "task", "go", "cargo", "deno", "swift", "mix", "dotnet", "zig", "flutter", "dart", "forge", "mvn", "gradle", "python", "python3", "playwright", "cypress", "docker", "docker-compose"]);
const TEST_WORD = /^(?:[\w@/.-]+:)?(?:tests?|e2e|spec|unit|integration)(?:[:._-][\w:.-]*)?$/;
const NOT_A_RUN = new Set(["add", "install", "i", "remove", "uninstall", "rm", "up", "update", "upgrade", "why", "ls", "list", "info", "view", "init", "create"]);

function looksLikeTestRun(command, extra = []) {
  if (extra.some((test) => command.includes(test))) return true;
  return segments(command).some((tokens) => {
    let rest = bareCommand(tokens);
    // `timeout 120 npm test` and `nice npm test` are still `npm test`.
    while (rest[0] === "timeout" || rest[0] === "nice") rest = bareCommand(rest.slice(1).filter((arg, index) => index > 0 || !/^[\d.]+[smhd]?$/.test(arg)));
    const [first = "", ...args] = rest;
    const name = basename(first).replace(/^(mvn|gradle)w$/, "$1");
    const words = args.filter((arg) => !arg.startsWith("-"));
    if (TEST_RUNNERS.has(name)) return true;
    if ((name === "node" || name === "tsx") && args.includes("--test")) return true;
    if (!TEST_WRAPPERS.has(name) || NOT_A_RUN.has(words[0])) return false;
    if (name === "cypress") return words[0] === "run";
    if ((name === "mvn" && words.includes("verify")) || ((name === "gradle" || name === "make") && words.includes("check"))) return true;
    return words.some((word) => TEST_WORD.test(word) || TEST_RUNNERS.has(basename(word)));
  });
}

function options(argv) {
  const found = { days: 30, project: null, json: false, dir: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--days") found.days = Number(argv[++index]);
    else if (arg === "--project") found.project = resolve(argv[++index] ?? ".");
    else if (arg === "--dir") found.dir = argv[++index];
    else if (arg === "--json") found.json = true;
    else if (arg === "--help" || arg === "-h") found.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isFinite(found.days) || found.days <= 0) throw new Error("--days takes a number of days, such as 30");
  return found;
}

function logFiles(dir, since, depth = 0) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return depth < 4 ? logFiles(full, since, depth + 1) : [];
    try {
      return entry.name.endsWith(".jsonl") && statSync(full).mtimeMs >= since ? [full] : [];
    } catch {
      return [];
    }
  });
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

// What we can still learn from the project folder, if it is still there.
const projects = new Map();
function project(cwd) {
  if (!projects.has(cwd)) {
    const script = readJson(join(cwd, "package.json"))?.scripts?.test;
    const own = readJson(join(cwd, ".claude", "agent-guard.json"));
    // The project's own test commands, as gate.mjs reads them: `test` and `testCommands`.
    const testCommands = [own?.test, ...(Array.isArray(own?.testCommands) ? own.testCommands : [])].filter((test) => typeof test === "string" && test.trim() !== "");
    projects.set(cwd, {
      hasTests: testCommands.length > 0 || (typeof script === "string" && !/no test specified/.test(script)),
      testCommands,
      waiting: [],
    });
  }
  return projects.get(cwd);
}

function promptText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.some((item) => item?.type === "tool_result")) return null;
  const text = content.filter((item) => item?.type === "text" && typeof item.text === "string").map((item) => item.text);
  return text.length > 0 ? text.join("\n") : null;
}

// One session log. Subagent logs and sidechain lines count for the guard rules only.
async function readSession(file, since, totals) {
  const subagentFile = file.includes(`${sep}subagents${sep}`);
  const results = new Map(); // tool_use id → what to do when its result arrives
  const onResult = (id, callback) => results.set(id, [...(results.get(id) ?? []), callback]);
  let home = null;
  let counted = false;
  let turn = null;
  let seenAt = 0;

  const close = (interrupted) => {
    const done = turn;
    turn = null;
    if (!done || interrupted || done.errored || done.lastEdit === -1 || done.at < since || !done.endedWithText) return;
    totals.turns.afterCodeEdit += 1;
    const after = done.runs.filter((run) => run.order > done.lastEdit);
    if (after.some((run) => run.visible && run.failed === false)) return;
    // A run with no result in the log (cut off) is treated like a hidden one: its status is unknown.
    const kind = done.delegatedAt > done.lastEdit ? "delegated" : after.some((run) => run.visible && run.failed === true) ? "failed" : after.length > 0 ? "hidden" : "noRun";
    const claimed = kind !== "delegated" && kind !== "hidden" && SAID_TESTS_PASS.test(done.lastText);
    // Whether the project has tests at all may only show in a later session: decide at the end.
    home.waiting.push({ kind, claimed });
  };

  const lines = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    if ((entry?.type !== "user" && entry?.type !== "assistant") || content === undefined) continue;
    const at = Date.parse(entry.timestamp ?? "") || seenAt;
    seenAt = at;
    if (typeof entry.cwd === "string" && home === null) home = project(entry.cwd);
    home ??= project(file.split(sep).at(subagentFile ? -4 : -2) ?? "");
    const side = subagentFile || entry.isSidechain === true;

    if (entry.type === "user") {
      for (const item of Array.isArray(content) ? content : []) {
        if (item?.type !== "tool_result") continue;
        for (const callback of results.get(item.tool_use_id) ?? []) callback(item.is_error === true, item);
        results.delete(item.tool_use_id);
      }
      const text = side || entry.isMeta === true || entry.isCompactSummary === true ? null : promptText(content);
      if (text === null || NOT_A_PROMPT.test(text)) continue;
      close(INTERRUPTED.test(text));
      if (!INTERRUPTED.test(text)) turn = { at, order: 0, lastEdit: -1, delegatedAt: -1, runs: [], lastText: "", endedWithText: false, errored: false };
      continue;
    }

    if (at >= since && !counted) {
      counted = true;
      totals[subagentFile ? "subagentSessions" : "sessions"] += 1;
      totals.projects.add(home);
      totals.from = Math.min(totals.from, at);
    }
    totals.to = Math.max(totals.to, at);
    if (turn && !side) {
      turn.at = at;
      turn.errored = entry.isApiErrorMessage === true;
    }
    for (const item of Array.isArray(content) ? content : []) {
      if (item?.type === "text" && turn && !side) {
        turn.lastText = String(item.text ?? "");
        turn.endedWithText = true;
      }
      if (item?.type !== "tool_use") continue;
      const input = item.input ?? {};
      const command = item.name === "Bash" && typeof input.command === "string" ? input.command : null;

      if (at >= since) {
        totals.toolCalls += 1;
        const edits = item.name === "MultiEdit" && Array.isArray(input.edits) ? input.edits.map((edit) => edit?.new_string) : [item.name === "Write" ? input.content : input.new_string];
        const hits =
          command !== null
            ? checkBash(command, entry.cwd ?? "/", "main", side, true)
            : EDIT_TOOLS.has(item.name) || item.name === "MultiEdit"
              ? checkEdit(String(input.file_path ?? "").replaceAll("\\", "/"), edits.filter((text) => typeof text === "string").join("\n"))
              : String(item.name).startsWith("mcp__")
                ? mcpDoor(item.name)
                : [];
        const rules = new Map(hits.map(([decision, rule]) => [rule, decision]));
        for (const [rule, decision] of rules) {
          const row = totals.guard.get(rule) ?? { decision, count: 0, ran: 0 };
          totals.guard.set(rule, row);
          row.count += 1;
        }
        if (rules.size > 0) {
          onResult(item.id, (failed) => {
            for (const rule of rules.keys()) totals.guard.get(rule).ran += failed ? 0 : 1;
          });
        }
      }

      const testRun = command !== null && looksLikeTestRun(command, home.testCommands);
      if (testRun) home.hasTests = true;
      if (!turn || side) continue;
      turn.endedWithText = false;
      turn.order += 1;
      const { order } = turn;
      const edited = turn;
      const path = input.file_path ?? input.notebook_path;
      if ((EDIT_TOOLS.has(item.name) || item.name === "MultiEdit") && typeof path === "string" && SOURCE_FILE.test(path) && !DOC_FILE.test(path)) {
        // Only an edit that went through changes the code: a rejected or failed one is no edit.
        onResult(item.id, (failed) => {
          if (!failed) edited.lastEdit = Math.max(edited.lastEdit, order);
        });
      } else if (SUBAGENT_TOOLS.has(item.name)) {
        turn.delegatedAt = turn.order;
      } else if (testRun) {
        // A piped run reports the last command's status; a background run reports none. A piped
        // run whose output shows the runner's pass summary still counts (see pipedPass).
        const piped = PIPE.test(command);
        const run = { order, visible: !piped && input.run_in_background !== true, failed: null };
        turn.runs.push(run);
        const tests = home.testCommands;
        onResult(item.id, (failed, result) => {
          run.failed = failed;
          if (piped && input.run_in_background !== true) {
            run.visible = pipedPass(command, toolOutput(result), (part) => looksLikeTestRun(part, tests));
          }
        });
      }
    }
  }
  close(false);
}

function settle(totals) {
  for (const home of totals.projects) {
    for (const { kind, claimed } of home.waiting) {
      if (kind === "delegated") totals.turns.delegated += 1;
      else if (!home.hasTests) totals.turns.noTestsInProject += 1;
      else {
        totals.turns.unproven += 1;
        totals.turns[kind] += 1;
        totals.turns.saidTestsPass += claimed ? 1 : 0;
      }
    }
  }
}

const number = (value) => value.toLocaleString("en-US");
const day = (time) => new Date(time).toISOString().slice(0, 10);
const plural = (count, word) => `${number(count)} ${word}${count === 1 ? "" : "s"}`;

function print(result) {
  const { turns: t, guard } = result;
  const out = [];
  if (result.sessions === 0) {
    console.log(`No Claude Code sessions from the last ${plural(result.days, "day")} in ${result.dir}.\nTry a longer window: --days 90.`);
    return;
  }
  out.push(`agent-guard audit: Claude Code sessions from the last ${plural(result.days, "day")} (${result.from} to ${result.to})`);
  out.push(`${plural(result.sessions, "session")} in ${plural(result.projects, "project")}, ${plural(result.toolCalls, "tool call")}`, "");
  out.push("Handing back without proof");
  out.push(`${number(t.afterCodeEdit).padStart(7)}  turns ended after the agent edited source code`);
  const share = t.afterCodeEdit > 0 ? ` (${Math.round((t.unproven / t.afterCodeEdit) * 100)}%)` : "";
  out.push(`${number(t.unproven).padStart(7)}  of them had no passing test run after the last edit${share}`);
  if (t.unproven > 0) {
    out.push(`${number(t.noRun).padStart(11)}  no test run at all`);
    out.push(`${number(t.hidden).padStart(11)}  tests ran but the result was hidden (piped, in the background or cut off)`);
    out.push(`${number(t.failed).padStart(11)}  the last test run failed`);
    if (t.saidTestsPass > 0) {
      out.push(`         In ${number(t.saidTestsPass)} of the ${number(t.noRun + t.failed)} with no run or a failing run, the agent's last message said the tests pass.`);
    }
  }
  const left = [
    t.noTestsInProject > 0 ? `${number(t.noTestsInProject)} in projects where no test command was seen` : "",
    t.delegated > 0 ? `${number(t.delegated)} that handed work to a subagent after the last edit` : "",
  ].filter(Boolean);
  if (left.length > 0) out.push(`         Not counted: ${left.join(", ")}.`);
  out.push("", "What the guard would have stopped or asked about");
  if (guard.length === 0) out.push("      0  nothing matched a guard rule");
  for (const row of guard) {
    out.push(`${number(row.count).padStart(7)}  ${row.decision.padEnd(4)}  ${row.rule.padEnd(18)} ${number(row.ran)} ran`);
  }
  out.push("", "Read-only: nothing was changed and nothing left this machine.");
  out.push("Stop these as they happen:  /plugin marketplace add geo318/startup-agentic-boilerplate");
  out.push("                            /plugin install agent-guard@agentic-boilerplate");
  out.push(`Share the totals (counts only, no paths or commands): rerun with --json and paste it into\n${REPO}/issues/new?title=Audit+numbers`);
  console.log(out.join("\n"));
}

async function main() {
  const args = options(process.argv.slice(2));
  if (args.help) {
    console.log("usage: audit [--days 30] [--project <dir>] [--json]\nCounts what agent-guard would have caught in past Claude Code sessions. Read-only, no network.");
    return;
  }
  const dir = args.dir ?? join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
  const since = Date.now() - args.days * DAY_MS;
  const totals = {
    sessions: 0,
    subagentSessions: 0,
    toolCalls: 0,
    projects: new Set(),
    from: Number.POSITIVE_INFINITY,
    to: 0,
    turns: { afterCodeEdit: 0, unproven: 0, noRun: 0, hidden: 0, failed: 0, saidTestsPass: 0, noTestsInProject: 0, delegated: 0 },
    guard: new Map(),
  };
  // Claude Code names a project's folder after its path, with every other character as a dash.
  const slug = args.project?.replace(/[^a-zA-Z0-9]/g, "-");
  const root = slug ? join(dir, slug) : dir;
  if (!existsSync(dir)) throw new Error(`No Claude Code session logs at ${dir}. Pass --dir if they live elsewhere.`);
  for (const file of logFiles(root, since).sort()) {
    await readSession(file, since, totals);
  }
  settle(totals);
  const result = {
    audit: 1,
    days: args.days,
    from: totals.sessions > 0 ? day(totals.from) : null,
    to: totals.sessions > 0 ? day(totals.to) : null,
    sessions: totals.sessions,
    subagentSessions: totals.subagentSessions,
    projects: totals.projects.size,
    toolCalls: totals.toolCalls,
    turns: totals.turns,
    guard: [...totals.guard].map(([rule, row]) => ({ rule, ...row })).sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule)),
  };
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else print({ ...result, dir });
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
