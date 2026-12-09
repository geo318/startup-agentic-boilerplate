#!/usr/bin/env node
// Presets for using the gate next to another workflow tool: Superpowers, Spec Kit, or Claude
// Code's /goal. A preset is a short block of rules for the agent that says who decides what, in
// this project's own commands. It changes no hook and no setting.
//
//   use-with.mjs <superpowers|spec-kit|goal> [dir] [--write]
//
// Prints the block. --write puts it between markers into context/standards/working-with.md
// with one routing row in AGENTS.md (a project-setup project), or else into AGENTS.md or
// CLAUDE.md, and replaces an earlier copy. `goal` also prints a condition to
// paste after /goal. docs/use-with.md in the repository explains each pairing.

import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

// The project's own commands: from the setup's answers when project-setup rendered it, else
// from package.json the way the agent-guard plugin reads them.
export function context(dir) {
  const vars = readJson(join(dir, "docs/archive/project-setup.answers.json"))?.vars ?? {};
  const scripts = readJson(join(dir, "package.json"))?.scripts ?? {};
  const bun = existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"));
  const pm = existsSync(join(dir, "pnpm-lock.yaml")) ? "pnpm" : bun ? "bun" : existsSync(join(dir, "yarn.lock")) ? "yarn" : "npm";
  const run = (name) => (pm === "yarn" ? `yarn ${name}` : `${pm} run ${name}`);
  const typecheck = ["typecheck", "type-check", "tsc"].find((name) => scripts[name]);
  const hasTest = typeof scripts.test === "string" && !/no test specified/.test(scripts.test);
  const commands = {
    test: vars.CMD_TEST_CHANGED || vars.CMD_TEST || (hasTest ? (pm === "bun" ? "bun run test" : `${pm} test`) : ""),
    lint: vars.CMD_LINT || (scripts.lint ? run("lint") : ""),
    typecheck: vars.CMD_TYPECHECK || (typecheck ? run(typecheck) : ""),
  };
  // The project carries its own gate (project-setup rendered it): its skills and scripts.
  if (existsSync(join(dir, "scripts/checks/test-proof.mjs"))) {
    const runtime = vars.RUNTIME ?? (bun ? "bun" : "node");
    return { ...commands, review: "`/review`", proof: `\`${runtime} scripts/checks/test-proof.mjs --mark\`` };
  }
  return { ...commands, review: "`/agent-guard:fresh-review`", proof: "the proof command the guard names when it blocks the PR" };
}

const code = (command, fallback) => (command ? `\`${command}\`` : fallback);

export const PRESETS = {
  superpowers: {
    title: "Working with Superpowers",
    lines: ({ test, review, proof }) => [
      "Superpowers decides how the work is planned and built. The gate decides when it counts as done. When they disagree, fix what the gate reports.",
      `\`verification-before-completion\`: the run that counts is ${code(test, "the project's test command")}, unpiped, after the last code edit. The Stop hook reads the transcript for it.`,
      `\`requesting-code-review\` reviews each task. A PR also needs one fresh review of the whole branch recorded on \`HEAD\` (${review}) and the test proof (${proof}). Do both before \`finishing-a-development-branch\` pushes or opens the PR.`,
      "`finishing-a-development-branch`: a push to the default branch, a force push, `gh pr merge` and deleting a directory tree or a remote branch stop for the person's yes. Ask; do not route around the guard.",
      "`using-git-worktrees`: marks belong to the worktree that recorded them. Record them where the commit is.",
    ],
  },
  "spec-kit": {
    title: "Working with Spec Kit",
    lines: ({ test, review, proof }) => [
      "Spec Kit owns what to build: `.specify/` and `specs/<feature>/` (spec, plan, tasks). This project's context docs own what is true about the code. Link between them; do not copy one into the other.",
      "`/speckit.plan` and `/speckit.tasks`: read `AGENTS.md` and the docs it routes to first. A plan that breaks a project rule or invariant is the thing to change, and `.specify/memory/constitution.md` must not contradict them.",
      `\`/speckit.implement\`: tick a task in \`tasks.md\` only after ${code(test, "the project's test command")} ran unpiped and passed with that task's code. A ticked box is not evidence; the Stop hook checks for the run.`,
      `After the last task and before the PR: the test proof (${proof}) and a fresh review on \`HEAD\` (${review}). Give the reviewer the feature's \`spec.md\` as the request, so it reviews against the spec.`,
    ],
  },
  goal: {
    title: "Working under /goal",
    lines: ({ test }) => [
      "The `/goal` evaluator reads only this conversation: it runs nothing and opens no file. Show the proof here. Run the checks unpiped and state their exit status.",
      `The Stop hook still runs after every turn. When it sends the work back, fix that first, then go on with the goal. A goal is not met while ${code(test, "the test command")} has no passing run after the last code edit.`,
      "A one-way door (publish, deploy, merge, delete, send, pay, a push to the default branch) still needs the person. If the goal cannot be met without one, stop and say so; never look for another route.",
      "Never edit, skip or delete an existing test to meet a goal, unless the goal itself says the test is wrong.",
    ],
    extra: ({ test, lint, typecheck }) => {
      const checks = [test && `\`${test}\` exits 0, run unpiped after the last code edit`, lint && `\`${lint}\` is clean`, typecheck && `\`${typecheck}\` is clean`].filter(Boolean);
      return [
        "Condition to paste (replace the first part with what you want):",
        "",
        `/goal <what must be true when this is finished>. Proven when ${checks.length > 0 ? checks.join(", ") : "the project's checks pass, run unpiped after the last code edit"}, and the last turn ended without the Stop hook sending the work back. No existing test is edited, skipped or deleted. Or stop after 30 turns and list what is left.`,
      ].join("\n");
    },
  },
};

const marker = (name, close = "") => `<!-- ${close}agentic-boilerplate:with ${name} -->`;

export function block(name, values) {
  const preset = PRESETS[name];
  return [marker(name), `## ${preset.title}`, "", ...preset.lines(values).map((line) => `- ${line}`), marker(name, "/")].join("\n");
}

function insert(current, name, text) {
  const [open, close] = [marker(name), marker(name, "/")];
  const from = current.indexOf(open);
  const to = current.indexOf(close);
  return from !== -1 && to > from
    ? current.slice(0, from) + text + current.slice(to + close.length)
    : `${current.trimEnd()}${current.trim() === "" ? "" : "\n\n"}${text}\n`;
}

const DOC_TITLE = "# Working with other tools\n\nRules for using this project's gate next to another workflow tool. `agentic-boilerplate with <tool> --write` adds and refreshes the blocks below.\n";
const ROUTE_TASK = "A Superpowers skill, a `/speckit` command or `/goal` is active";

// A project set up by project-setup keeps AGENTS.md short and routes to context docs: the block
// goes into one of those, and AGENTS.md gets one routing row. Any other project gets the block
// in its agent instructions. An earlier copy of the block is replaced in place.
export function write(dir, name, text) {
  const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const changed = [];
  const put = (path, next) => {
    if (next !== read(path)) {
      writeFileSync(path, next);
      changed.push(path);
    }
  };
  const agents = join(dir, "AGENTS.md");
  const folder = ["context/standards", "context"].find((path) => existsSync(join(dir, path)));
  if (!folder || !existsSync(agents)) {
    const path = [agents, join(dir, "CLAUDE.md")].find(existsSync) ?? join(dir, "CLAUDE.md");
    put(path, insert(read(path), name, text));
    return { path, changed };
  }
  const doc = `${folder}/working-with.md`;
  const path = join(dir, doc);
  put(path, insert(read(path) || DOC_TITLE, name, text));
  const rules = read(agents);
  if (!rules.includes(doc)) {
    const row = `| ${ROUTE_TASK} | [working with other tools](${doc}) |`;
    const lines = rules.split("\n");
    const header = lines.findIndex((line) => /^\|\s*Task\s*\|\s*Read\s*\|/.test(line));
    let end = header;
    while (end !== -1 && end + 1 < lines.length && lines[end + 1].startsWith("|")) {
      end += 1;
    }
    put(
      agents,
      header === -1
        ? `${rules.trimEnd()}\n\n${ROUTE_TASK}: read [working with other tools](${doc}).\n`
        : [...lines.slice(0, end + 1), row, ...lines.slice(end + 1)].join("\n"),
    );
  }
  return { path, changed };
}

function main() {
  const args = process.argv.slice(2);
  const [name, target] = args.filter((arg) => !arg.startsWith("-"));
  if (!Object.hasOwn(PRESETS, name ?? "")) {
    console.error(`usage: agentic-boilerplate with <${Object.keys(PRESETS).join("|")}> [dir] [--write]`);
    process.exit(1);
  }
  const dir = resolve(target ?? ".");
  const values = context(dir);
  const text = block(name, values);
  if (args.includes("--write")) {
    const { path, changed } = write(dir, name, text);
    console.log(changed.length > 0 ? `wrote the ${name} block → ${path}${changed.length > 1 ? " (and a routing row in AGENTS.md)" : ""}` : `already up to date: ${path}`);
  } else {
    console.log(text);
  }
  const extra = PRESETS[name].extra?.(values);
  if (extra) {
    console.log(`\n${extra}`);
  }
}

// Run as a command, not imported (a package manager may reach this file through a link).
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
