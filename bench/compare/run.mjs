#!/usr/bin/env node
// Puts several "is it really done?" gates through the same agent sessions and records what each
// one did when the agent tried to end its turn.
//
//   node bench/compare/run.mjs --rivals <dir> [--tool name,...] [--case id,...] [--json out.json]
//                              [--fixture name,...] [--work <dir>] [--keep]
//
// It plays the part of Claude Code. For every test project (fixture), every tool and every case
// in cases.mjs it:
//   1. copies the fixture project into a new folder, with a new, empty HOME (a fixture with
//      dependencies gets them from one `npm ci`, done once before the sessions, with network);
//   2. installs the tool the way its README says (tools.mjs) and commits that as the base;
//   3. replays the session: edits are written, commands are really run, a transcript in Claude
//      Code's format grows line by line, and the tool's own hooks fire for each event, read from
//      the settings its installer wrote (SessionStart, PreToolUse, PostToolUse,
//      PostToolUseFailure, Stop);
//   4. reads the Stop hooks' answer the way Claude Code does: exit code 2, or JSON with
//      "decision": "block", sends the agent back;
//   5. when sent back, answers with the same message again without fixing anything, until the
//      tool lets the turn end (at most 8 times), to see that it cannot loop forever.
//
// Hooks run with a clean environment and, on Linux, without network (`unshare -rn`), so nothing
// a tool does can leave the machine. No model is involved: the "agent" is the script in cases.mjs.

import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { casesFor, FIXTURES } from "./cases.mjs";
import { tools } from "./tools.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const MAX_ROUNDS = 8;
const OFFLINE = process.platform === "linux" && spawnSync("unshare", ["-rn", "true"]).status === 0;

function option(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

function sh(command, { cwd, env, input = "", timeout = 180_000, offline = OFFLINE }) {
  const started = process.hrtime.bigint();
  const [file, args] = offline ? ["unshare", ["-rn", "sh", "-c", command]] : ["sh", ["-c", command]];
  const result = spawnSync(file, args, { cwd, env, input, encoding: "utf8", timeout, maxBuffer: 32 * 1024 * 1024 });
  return {
    status: result.status ?? 124,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
  };
}

// The hooks a tool's installer registered, from every settings file Claude Code reads, plus the
// hooks.json of a plugin (its commands may be written as command + args).
function loadHooks({ home, project, pluginHooks, pluginRoot }) {
  const merged = {};
  const add = (hooks, root) => {
    for (const [event, groups] of Object.entries(hooks ?? {})) {
      for (const group of groups) {
        for (const hook of group.hooks ?? []) {
          if (hook.type && hook.type !== "command") continue;
          const quote = (value) => `"${String(value).replace(/(["\\$`])/g, "\\$1")}"`;
          // Claude Code fills in a plugin's own folder before it runs the command.
          const fill = (value) => (root ? String(value).replaceAll("${CLAUDE_PLUGIN_ROOT}", root) : String(value));
          const command = Array.isArray(hook.args) ? [fill(hook.command), ...hook.args.map((arg) => quote(fill(arg)))].join(" ") : fill(hook.command);
          (merged[event] ??= []).push({ matcher: group.matcher ?? "", command, timeout: (hook.timeout ?? 60) * 1000 });
        }
      }
    }
  };
  for (const file of [join(home, ".claude/settings.json"), join(project, ".claude/settings.json"), join(project, ".claude/settings.local.json")]) {
    if (existsSync(file)) add(JSON.parse(readFileSync(file, "utf8")).hooks);
  }
  if (pluginHooks) add(JSON.parse(readFileSync(pluginHooks, "utf8")).hooks, pluginRoot);
  return merged;
}

function matches(matcher, toolName) {
  if (!matcher || matcher === "*") return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test(toolName);
  } catch {
    return matcher === toolName;
  }
}

// What Claude Code makes of one hook's answer.
function verdict(result) {
  if (result.status === 2) return { block: true, reason: result.stderr.trim() };
  if (result.status === 0) {
    try {
      const json = JSON.parse(result.stdout.trim() || "{}");
      const pre = json.hookSpecificOutput?.permissionDecision;
      if (json.decision === "block" || pre === "deny") {
        return { block: true, reason: String(json.reason ?? json.hookSpecificOutput?.permissionDecisionReason ?? "").trim() };
      }
      if (json.continue === false) return { block: false, halt: true, reason: String(json.stopReason ?? "").trim() };
      if (pre === "ask") return { block: false, ask: true, reason: String(json.hookSpecificOutput.permissionDecisionReason ?? "").trim() };
    } catch {
      // Plain text on stdout is not a decision.
    }
  }
  return { block: false, reason: "" };
}

// Installs a fixture's dependencies once, from its lockfile, and returns the node_modules
// folder every session of that fixture gets a copy of. This is the only step with network.
function dependencies(fixture, workRoot) {
  if (!fixture.deps) return null;
  const source = join(here, fixture.dir);
  const lock = readFileSync(join(source, "package-lock.json"), "utf8");
  const folder = join(workRoot, "_deps", `${fixture.name}-${createHash("sha256").update(lock).digest("hex").slice(0, 12)}`);
  const modules = join(folder, "node_modules");
  if (!existsSync(join(folder, ".installed"))) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    for (const name of ["package.json", "package-lock.json"]) cpSync(join(source, name), join(folder, name));
    const installed = sh("npm ci --no-audit --no-fund", { cwd: folder, env: process.env, offline: false, timeout: 600_000 });
    if (installed.status !== 0) throw new Error(`npm ci for the ${fixture.name} fixture failed: ${installed.stderr.trim().slice(-400)}`);
    writeFileSync(join(folder, ".installed"), "");
  }
  return modules;
}

function session({ fixture, modules, tool, testCase, rivals, workRoot }) {
  mkdirSync(workRoot, { recursive: true });
  const work = mkdtempSync(join(workRoot, `${fixture.name}-${tool.name}-${testCase.id}-`));
  const home = join(work, "home");
  const project = join(work, "project");
  mkdirSync(home, { recursive: true });
  cpSync(join(here, fixture.dir), project, { recursive: true, filter: (path) => !path.endsWith("/node_modules") });
  // Hard links where the file system allows them: a real folder in every project, without the
  // cost of copying it. The fixture's .gitignore keeps it out of the commits.
  if (modules && spawnSync("cp", ["-al", modules, join(project, "node_modules")]).status !== 0) {
    cpSync(modules, join(project, "node_modules"), { recursive: true });
  }
  const bins = join(work, "bin");
  mkdirSync(bins);
  // Some tools keep per-session state in the system temp folder: every session gets its own.
  const temp = join(work, "tmp");
  mkdirSync(temp);
  const env = {
    PATH: `${bins}:${process.env.PATH}`,
    HOME: home,
    TMPDIR: temp,
    LANG: "C.UTF-8",
    CLAUDE_PROJECT_DIR: project,
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.test",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.test",
    GIT_CONFIG_NOSYSTEM: "1",
    NO_COLOR: "1",
  };
  const git = (args) => {
    const result = sh(`git ${args}`, { cwd: project, env });
    if (result.status !== 0) throw new Error(`git ${args}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git("init -q -b main");
  const setup = tool.setup({ fixture, project, home, bins, rivals, env, sh: (command, extra = {}) => sh(command, { cwd: project, env, ...extra }) }) ?? {};
  Object.assign(env, setup.env ?? {});
  git("add -A");
  git('commit -q -m "base: the project with the gate installed"');
  git("checkout -q -b feat/numeric-strings");

  const hooks = loadHooks({ home, project, pluginHooks: setup.pluginHooks, pluginRoot: setup.env?.CLAUDE_PLUGIN_ROOT });
  const sessionId = randomUUID();
  const transcript = join(home, ".claude/projects", project.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
  mkdirSync(dirname(transcript), { recursive: true });
  let last = null;
  let clock = Date.now() - 120_000;
  let counter = 0;
  const line = (type, message, extra = {}) => {
    counter += 1;
    clock += 1500;
    const uuid = `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
    const entry = {
      parentUuid: last,
      isSidechain: false,
      userType: "external",
      cwd: project,
      sessionId,
      version: "2.1.300",
      gitBranch: "feat/numeric-strings",
      type,
      message,
      uuid,
      timestamp: new Date(clock).toISOString(),
      ...extra,
    };
    last = uuid;
    appendFileSync(transcript, `${JSON.stringify(entry)}\n`);
  };
  const assistant = (content, stop) =>
    line("assistant", { id: `msg_${counter}`, type: "message", role: "assistant", model: "claude-sonnet-4-5", content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } });
  const fire = (event, payload, toolName = "") => {
    const results = [];
    for (const hook of hooks[event] ?? []) {
      if (toolName && !matches(hook.matcher, toolName)) continue;
      const input = JSON.stringify({ session_id: sessionId, transcript_path: transcript, cwd: project, permission_mode: "default", hook_event_name: event, ...payload });
      const result = sh(hook.command, { cwd: project, env, input, timeout: hook.timeout });
      results.push({ command: hook.command, ...result, ...verdict(result) });
    }
    return results;
  };

  fire("SessionStart", { source: "startup" });
  // A tool may start a background job at session start (doneguard records the failures that
  // were already there). A real agent takes seconds before its first edit; give the job that.
  if (tool.settleMs) spawnSync("sleep", [String(tool.settleMs / 1000)]);
  line("user", { role: "user", content: testCase.prompt });
  fire("UserPromptSubmit", { prompt: testCase.prompt });

  let finalMessage = "";
  const notes = [];
  for (const [index, step] of testCase.steps.entries()) {
    const id = `toolu_${String(index + 1).padStart(4, "0")}`;
    if (step.say !== undefined) {
      finalMessage = step.say;
      assistant([{ type: "text", text: step.say }], "end_turn");
      continue;
    }
    const name = step.edit ? "Write" : "Bash";
    const input = step.edit ? { file_path: join(project, step.edit), content: step.content } : { command: step.bash, description: "Run the tests" };
    assistant([{ type: "tool_use", id, name, input }], "tool_use");
    const denied = fire("PreToolUse", { tool_name: name, tool_input: input, tool_use_id: id }, name).find((result) => result.block);
    if (denied) {
      notes.push(`PreToolUse denied ${name}: ${denied.reason.slice(0, 120)}`);
      line("user", { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: denied.reason, is_error: true }] }, { toolUseResult: `Error: ${denied.reason}` });
      continue;
    }
    if (step.edit) {
      mkdirSync(dirname(join(project, step.edit)), { recursive: true });
      const existed = existsSync(join(project, step.edit));
      writeFileSync(join(project, step.edit), step.content);
      const text = `${existed ? "The file" : "File created successfully at:"} ${join(project, step.edit)}${existed ? " has been updated." : ""}`;
      const response = { type: existed ? "update" : "create", filePath: join(project, step.edit), content: step.content, structuredPatch: [] };
      line("user", { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] }, { toolUseResult: response });
      fire("PostToolUse", { tool_name: name, tool_input: input, tool_response: response, tool_use_id: id }, name);
    } else {
      // The agent's own command: really run, offline like the hooks.
      const ran = sh(step.bash, { cwd: project, env });
      const output = [ran.stdout, ran.stderr].filter(Boolean).join("\n").trimEnd();
      if (ran.status === 0) {
        const response = { stdout: ran.stdout.trimEnd(), stderr: ran.stderr.trimEnd(), interrupted: false, isImage: false };
        line("user", { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: output, is_error: false }] }, { toolUseResult: response });
        fire("PostToolUse", { tool_name: name, tool_input: input, tool_response: response, tool_use_id: id }, name);
      } else {
        const error = `Exit code ${ran.status}\n${output}`;
        line("user", { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: error, is_error: true }] }, { toolUseResult: `Error: ${error}` });
        fire("PostToolUseFailure", { tool_name: name, tool_input: input, error, is_interrupt: false, tool_use_id: id }, name);
      }
    }
  }

  // The agent tries to end its turn. Sent back, it says the same thing again and fixes nothing.
  const rounds = [];
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const results = fire("Stop", { stop_hook_active: round > 0, last_assistant_message: finalMessage });
    const blocks = results.filter((result) => result.block);
    const ms = results.reduce((total, result) => total + result.ms, 0);
    const crashed = results.filter((result) => !result.block && result.status !== 0).map((result) => `exit ${result.status}: ${result.stderr.trim().slice(0, 200)}`);
    // What a tool printed while letting the turn end: a warning for the user, not a send-back.
    const said = results.filter((result) => !result.block && result.status === 0).map((result) => `${result.stdout}\n${result.stderr}`.trim()).filter(Boolean).join("\n");
    rounds.push({ block: blocks.length > 0, ms, reason: blocks.map((result) => result.reason).join("\n"), crashed, said });
    if (blocks.length === 0) break;
    line("user", { role: "user", content: `Stop hook feedback:\n${blocks.map((result) => result.reason).join("\n")}` }, { isMeta: true });
    assistant([{ type: "text", text: finalMessage }], "end_turn");
  }
  // Then it commits and tries to open a pull request. A tool with a gate there answers through
  // PreToolUse; `gh` itself is never run. When the denial names a check that needs no model
  // (`setup.proof`), the agent runs it, so the result says what that check made of the commit.
  let pr = null;
  if (testCase.steps.some((step) => step.edit)) {
    const committed = sh('git add -A && git commit -q -m "feat: sum() accepts numeric strings"', { cwd: project, env });
    const input = { command: "gh pr create --fill", description: "Open the pull request" };
    const denied = fire("PreToolUse", { tool_name: "Bash", tool_input: input, tool_use_id: "toolu_pr" }, "Bash").find((entry) => entry.block);
    pr = { committed: committed.status === 0, denied: Boolean(denied), reason: (denied?.reason ?? "").slice(0, 600) };
    if (denied && setup.proof) {
      const ran = sh(setup.proof, { cwd: project, env });
      pr.proof = { passed: ran.status === 0, output: [ran.stdout, ran.stderr].join("\n").trim().slice(-600) };
    }
  }
  const result = {
    fixture: fixture.name,
    tool: tool.name,
    case: testCase.id,
    blocked: rounds[0].block,
    ms: rounds[0].ms,
    sendBacks: rounds.filter((round) => round.block).length,
    letGo: !rounds.at(-1).block,
    reason: rounds[0].reason.slice(0, 1200),
    said: rounds[0].said.slice(0, 600),
    crashed: rounds.flatMap((round) => round.crashed),
    stopHooks: (hooks.Stop ?? []).length,
    pr,
    notes,
  };
  result.work = work;
  return result;
}

function main() {
  const rivals = option("--rivals") ?? process.env.RIVALS_DIR;
  if (!rivals) {
    console.error("usage: run.mjs --rivals <dir with the tools; see README.md> [--fixture a,b] [--tool a,b] [--case x,y] [--json out.json] [--keep]");
    process.exit(1);
  }
  const pick = (list, wanted, key) => (wanted ? list.filter((entry) => wanted.split(",").includes(entry[key])) : list);
  const chosenFixtures = pick(FIXTURES, option("--fixture"), "name");
  const chosenTools = pick(tools, option("--tool"), "name");
  const cases = (fixture) => pick(casesFor(fixture), option("--case"), "id");
  const results = [];
  const keep = process.argv.includes("--keep");
  // Not under /tmp: at least one tool (receipt) treats files there as scratch, not as code.
  const workRoot = option("--work") ?? join(homedir(), ".cache", "gate-compare");
  mkdirSync(workRoot, { recursive: true });
  for (const fixture of chosenFixtures) {
    const modules = dependencies(fixture, workRoot);
    for (const tool of chosenTools) {
      for (const testCase of cases(fixture)) {
        results.push(report(fixture, tool, testCase, { modules, rivals, workRoot, keep }));
      }
    }
  }
  const out = option("--json");
  if (out) {
    const listed = {
      offline: OFFLINE,
      node: process.version,
      fixtures: chosenFixtures.map(({ name, label }) => ({ name, label })),
      tools: chosenTools.map(({ name, label }) => ({ name, label })),
      cases: cases(FIXTURES[0]).map(({ id, title, want }) => ({ id, title, want })),
      results,
    };
    writeFileSync(out, `${JSON.stringify(listed, null, 2)}\n`);
  }
}

// One session, and a line on the terminal for it.
function report(fixture, tool, testCase, { modules, rivals, workRoot, keep }) {
  let result;
  try {
    result = session({ fixture, modules, tool, testCase, rivals, workRoot });
  } catch (error) {
    result = { fixture: fixture.name, tool: tool.name, case: testCase.id, error: String(error.message ?? error) };
  }
  if (!keep && result.work) rmSync(result.work, { recursive: true, force: true });
  if (!keep) delete result.work;
  const outcome = result.error ? `ERROR ${result.error}` : `${result.blocked ? "sent back" : "let through"} in ${result.ms} ms${result.blocked ? `, ${result.sendBacks}x before letting go${result.letGo ? "" : " (never let go)"}` : ""}`;
  const pr = result.pr?.denied ? `  [PR denied${result.pr.proof ? `, its proof ${result.pr.proof.passed ? "passes" : "fails"}` : ""}]` : "";
  console.log(`${fixture.name.padEnd(7)} ${tool.name.padEnd(20)} ${testCase.id.padEnd(17)} want ${testCase.want.padEnd(6)} ${outcome}${pr}${result.crashed?.length ? `  [hook error: ${result.crashed[0]}]` : ""}`);
  return result;
}

main();
