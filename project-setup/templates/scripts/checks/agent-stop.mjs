#!/usr/bin/env node
// Claude Code Stop hook: before the agent hands back, run the fast checks on what it changed and
// return failures to it (exit 2), so code and docs are fixed in the same turn, not at push time.
// It also reads the session transcript instead of trusting the agent's word that tests ran.
//
//   Wired in .claude/settings.json → hooks.Stop. Reads the hook payload on stdin.
//
// Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
{{#if TYPESCRIPT}}
{{#unless LEAN}}
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
{{else}}
import { readFileSync } from "node:fs";
{{/unless}}
{{else}}
import { readFileSync } from "node:fs";
{{/if}}

const MAX_LINES = 30;
{{#if TYPESCRIPT}}
{{#unless LEAN}}
const CODE_FILE = /\.(?:[cm]?[jt]sx?|json)$/;
{{/unless}}
{{/if}}
const DOC_FILE = /\.(?:md|mdx|txt)$/i;
const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);
const TEST_COMMANDS = ["{{CMD_TEST_CHANGED}}", "{{CMD_TEST}}"];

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

// True when the transcript shows a code edit with no passing test run after it.
// ponytail: the transcript format is undocumented, so anything unexpected skips this check (fail
// open; pre-push and CI still run the tests). Edits made through Bash (sed, heredocs) are not seen.
function untestedEdit(transcriptPath) {
  let order = 0;
  let lastEdit = -1;
  const testRuns = [];
  const failed = new Map();
  for (const line of readLines(transcriptPath)) {
    const content = parse(line)?.message?.content;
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
      if (
        item.name === "Bash" &&
        typeof command === "string" &&
        TEST_COMMANDS.some((test) => command.includes(test))
      ) {
        testRuns.push({ id: item.id, order });
      }
    }
  }
  if (lastEdit === -1) {
    return false;
  }
  return !testRuns.some((testRun) => testRun.order > lastEdit && failed.get(testRun.id) !== true);
}

function main() {
  const payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  // Already sent back once this turn: let the agent stop instead of looping.
  if (payload.stop_hook_active === true) {
    return;
  }
  process.chdir(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());

  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    encoding: "utf8",
  });
  const committed = branchChanges();
  const changed = (status.stdout ?? "")
    .split("\n")
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3))
    .concat(committed);
  if (changed.length === 0) {
    return;
  }

  const failures = [run("docs-check", process.execPath, DOCS_CHECK)];
  if (changed.some((path) => !DOC_FILE.test(path))) {
    failures.push(runLine("{{CMD_LINT}}"));
{{#if TYPESCRIPT}}
{{#unless ADOPT}}
    failures.push(runLine("{{CMD_TYPECHECK}}"));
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
    failures.push(run(`fallow ${args.join(" ")}`, fallow, args));
  }
{{/unless}}
{{/if}}
  if (typeof payload.transcript_path === "string" && untestedEdit(payload.transcript_path)) {
    failures.push(
      `No passing \`{{CMD_TEST_CHANGED}}\` run after your last code edit. Run it and read the output.`,
    );
  }

  const found = failures.filter((failure) => failure !== null);
  if (found.length > 0) {
    console.error(
      `Checks failed on your changes. Fix them before finishing:\n\n${found.join("\n\n")}`,
    );
    process.exit(2);
  }
}

main();
