#!/usr/bin/env node
// agentic-boilerplate install [dir|--global] [--link] [--force]  → link (devDependency) or copy the skill into .agents/skills
// agentic-boilerplate sync [dir] [--dry-run] [--skip p] [--unskip p] [--from v] → take in template updates (three-way merge)
// agentic-boilerplate sync --init [dir] [--from <version|auto>] [--skip p] → record a baseline for a repo set up by hand or long ago
// agentic-boilerplate update-notes [dir] [--from <version>]        → the body of the monthly update pull request
// agentic-boilerplate with <superpowers|spec-kit|goal> [dir] [--write] → rules for using the gate next to that tool
// agentic-boilerplate stats                                       → public anonymous usage counts
// agentic-boilerplate audit [--days 30] [--project dir] [--json]  → what agent-guard would have caught in past Claude Code sessions
// agentic-boilerplate evidence publish|comment [...]              → carry HEAD's marks to the PR comment (agent-guard plugin users)
// agentic-boilerplate stale [dir] [--json] [--days 90] [--commits 10] → docs that name paths or scripts the repository no longer has
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { count, FINGERPRINT_SEARCH, totals } from "../project-setup/scripts/usage-count.mjs";

const skill = resolve(dirname(fileURLToPath(import.meta.url)), "../project-setup");
const [cmd, ...rest] = process.argv.slice(2);
const flags = rest.filter((a) => a.startsWith("-"));
const dir = rest.find((a) => !a.startsWith("-"));
const fail = (msg) => { console.error(msg); process.exit(1); };

if (cmd === "install") {
  const global = flags.includes("--global") || flags.includes("-g");
  const target = global ? homedir() : resolve(dir ?? fail("usage: agentic-boilerplate install <dir>|--global [--link] [--force]"));
  const dest = join(target, ".agents/skills/project-setup");
  const claude = join(target, ".claude/skills/project-setup");
  for (const p of [dest, claude]) {
    if (!existsSync(p) && !lstatSync(p, { throwIfNoEntry: false })) continue;
    if (!flags.includes("--force")) fail(`already installed: ${p} (rerun with --force to replace)`);
    rmSync(p, { recursive: true, force: true });
  }
  mkdirSync(dirname(dest), { recursive: true });
  mkdirSync(dirname(claude), { recursive: true });
  // Installed as a dependency of the target: link into node_modules so `npm update` updates the skill.
  const dep = join(target, "node_modules/@geo318/agentic-boilerplate/project-setup");
  const linked = !global && existsSync(dep);
  // A Windows symlink needs Developer Mode or an admin shell; a junction does not, and Node
  // turns its target into an absolute path. Elsewhere the type is ignored.
  const link = (to, from) => symlinkSync(to, from, "junction");
  if (linked) link(relative(dirname(dest), dep), dest);
  else if (flags.includes("--link")) link(skill, dest);
  else cpSync(skill, dest, { recursive: true });
  link("../../.agents/skills/project-setup", claude);
  console.log(`installed → ${dest}${linked ? " (linked to node_modules)" : ""}\nClaude Code link → ${claude}`);
  if (!flags.includes("--no-count")) count("install");
} else if (cmd === "sync") {
  // Values follow --from, --skip and --unskip; the one other bare argument is the directory.
  const passed = [];
  let target = ".";
  for (let index = 0; index < rest.length; index++) {
    if (/^--(from|skip|unskip)$/.test(rest[index])) passed.push(rest[index], rest[++index] ?? "");
    else if (rest[index].startsWith("-")) passed.push(rest[index]);
    else target = rest[index];
  }
  target = resolve(target);
  const answers = join(target, "docs/archive/project-setup.answers.json");
  const init = passed.includes("--init");
  if (!init && !existsSync(answers))
    fail(`no ${relative(process.cwd(), answers) || answers} here.\nA repository set up by hand, adapted, or from an old version: run \`agentic-boilerplate sync --init ${relative(process.cwd(), target) || "."} --from auto\` once first.`);
  const args = [join(skill, "scripts/scaffold.mjs"), "--answers", answers, "--target", target, ...(init ? [] : ["--sync"]), ...passed];
  process.exit(spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1);
} else if (cmd === "audit") {
  // Read-only and offline: it only reads the session logs Claude Code already keeps on this machine.
  const audit = resolve(dirname(fileURLToPath(import.meta.url)), "../plugins/agent-guard/scripts/audit.mjs");
  process.exit(spawnSync(process.execPath, [audit, ...rest], { stdio: "inherit" }).status ?? 1);
} else if (cmd === "evidence") {
  // For projects that use the agent-guard plugin and so have no scripts/checks/evidence.mjs.
  // `publish` pushes one ref to the project's own remote; nothing else leaves the machine.
  const evidence = resolve(dirname(fileURLToPath(import.meta.url)), "../plugins/agent-guard/scripts/evidence.mjs");
  process.exit(spawnSync(process.execPath, [evidence, ...rest], { stdio: "inherit" }).status ?? 1);
} else if (cmd === "stale") {
  // Read-only and offline, in any git repository: nothing has to be set up first.
  const args = [join(skill, "templates/scripts/checks/stale-context.mjs")];
  let root = ".";
  for (let index = 0; index < rest.length; index++) {
    if (/^--(days|commits|history)$/.test(rest[index])) args.push(rest[index], rest[++index] ?? "");
    else if (rest[index].startsWith("-")) args.push(rest[index]);
    else root = rest[index];
  }
  process.exit(spawnSync(process.execPath, [...args, "--root", resolve(root)], { stdio: "inherit" }).status ?? 1);
} else if (cmd === "update-notes") {
  process.exit(spawnSync(process.execPath, [join(skill, "scripts/update-notes.mjs"), ...rest], { stdio: "inherit" }).status ?? 1);
} else if (cmd === "with") {
  process.exit(spawnSync(process.execPath, [join(skill, "scripts/use-with.mjs"), ...rest], { stdio: "inherit" }).status ?? 1);
} else if (cmd === "stats") {
  try {
    for (const { event, count: total } of await totals()) console.log(`${event.padEnd(8)}${total ?? "no counter yet"}`);
    console.log(`\nPublic projects set up with it (sign in to GitHub to search code):\n${FINGERPRINT_SEARCH}`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
} else {
  fail("usage: agentic-boilerplate install <dir>|--global [--link] [--force] [--no-count]\n       agentic-boilerplate sync [dir] [--dry-run] [--skip <path|piece>] [--unskip <path|piece>] [--no-count]\n       agentic-boilerplate sync --init [dir] [--from <version|auto>] [--skip <path|piece>]\n       agentic-boilerplate stats\n       agentic-boilerplate audit [--days 30] [--project <dir>] [--json]\n       agentic-boilerplate stale [dir] [--json] [--days 90] [--commits 10]\n       agentic-boilerplate with <superpowers|spec-kit|goal> [dir] [--write]\n       agentic-boilerplate update-notes [dir] [--from <version>]\n       agentic-boilerplate evidence publish [--remote origin] [--only review,proof] | comment [--require review,proof]");
}
