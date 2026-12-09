import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, lstatSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const cli = path("../bin/cli.mjs");
const windows = process.platform === "win32";
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

test("install copies the skill, refuses to overwrite, and --force replaces", () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-"));
  assert.equal(run("install", dir).status, 0);
  assert.ok(existsSync(join(dir, ".agents/skills/project-setup/SKILL.md")));
  assert.ok(existsSync(join(dir, ".claude/skills/project-setup/SKILL.md")));
  assert.notEqual(run("install", dir).status, 0);
  assert.equal(run("install", dir, "--force").status, 0);
});

test("install links to the skill in node_modules when it is a dependency", () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-"));
  cpSync(path("../project-setup"), join(dir, "node_modules/@geo318/agentic-boilerplate/project-setup"), { recursive: true });
  assert.equal(run("install", dir).status, 0);
  const link = join(dir, ".agents/skills/project-setup");
  const dependency = join(dir, "node_modules/@geo318/agentic-boilerplate/project-setup");
  // Windows gets a junction, which stores the absolute path; elsewhere the link stays relative.
  if (windows) assert.equal(realpathSync(link), realpathSync(dependency));
  else assert.equal(readlinkSync(link), "../../node_modules/@geo318/agentic-boilerplate/project-setup");
  assert.ok(existsSync(join(dir, ".claude/skills/project-setup/SKILL.md")));
  rmSync(join(dir, "node_modules"), { recursive: true });
  const index = path("../project-setup/templates/scripts/skills/index.mjs");
  assert.equal(spawnSync(process.execPath, [index, "--root", dir], { encoding: "utf8" }).status, 0, "dangling link before npm install");
});

test("--global copies even when the home directory has the package installed", () => {
  const home = mkdtempSync(join(tmpdir(), "cli-"));
  cpSync(path("../project-setup"), join(home, "node_modules/@geo318/agentic-boilerplate/project-setup"), { recursive: true });
  assert.equal(spawnSync(process.execPath, [cli, "install", "--global"], { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } }).status, 0);
  assert.ok(!lstatSync(join(home, ".agents/skills/project-setup")).isSymbolicLink());
});

test("sync fails outside a project-setup project", () => {
  assert.notEqual(run("sync", mkdtempSync(join(tmpdir(), "cli-"))).status, 0);
});
