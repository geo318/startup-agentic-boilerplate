// `agentic-boilerplate with <tool>`: the rules for using the gate next to Superpowers, Spec Kit
// or /goal, written in the project's own commands, and where they land.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { block, context, PRESETS } from "../project-setup/scripts/use-with.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = (...args) => spawnSync(process.execPath, [join(root, "bin/cli.mjs"), "with", ...args], { encoding: "utf8" });
const count = (text, part) => text.split(part).length - 1;

test("every preset is a short block of one-line rules between its markers", () => {
  const values = context(mkdtempSync(join(tmpdir(), "with-empty-")));
  for (const name of Object.keys(PRESETS)) {
    const text = block(name, values);
    const lines = text.split("\n");
    assert.equal(lines[0], `<!-- agentic-boilerplate:with ${name} -->`);
    assert.equal(lines.at(-1), `<!-- /agentic-boilerplate:with ${name} -->`);
    assert.ok(lines.filter((line) => line.startsWith("- ")).length <= 5, `${name}: at most five rules`);
    assert.ok(text.length < 1500, `${name}: ${text.length} characters is too much to load every session`);
    assert.doesNotMatch(text, /undefined|\[object|``/);
  }
  assert.equal(cli("nope").status, 1);
  assert.match(cli("nope").stderr, /with <superpowers\|spec-kit\|goal>/);
});

test("a project-setup project gets the blocks in one routed context doc, in its own commands, and docs-check stays clean", () => {
  const dir = mkdtempSync(join(tmpdir(), "with-setup-"));
  const answersPath = join(root, "test/fixtures/answers.json");
  assert.equal(spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersPath, "--target", dir, "--no-count"]).status, 0);
  mkdirSync(join(dir, "docs/archive"), { recursive: true });
  writeFileSync(join(dir, "docs/archive/project-setup.answers.json"), readFileSync(answersPath));
  const before = readFileSync(join(dir, "AGENTS.md"), "utf8");

  for (const name of ["superpowers", "spec-kit", "goal", "superpowers"]) {
    assert.equal(cli(name, dir, "--write").status, 0);
  }
  const doc = readFileSync(join(dir, "context/standards/working-with.md"), "utf8");
  for (const name of Object.keys(PRESETS)) {
    assert.equal(count(doc, `<!-- agentic-boilerplate:with ${name} -->`), 1, `${name} is there once`);
  }
  assert.match(doc, /recorded on `HEAD` \(`\/review`\) and the test proof \(`node scripts\/checks\/test-proof\.mjs --mark`\)/);
  assert.match(doc, /the run that counts is `npm test`, unpiped/);
  const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
  assert.equal(count(agents, "context/standards/working-with.md"), 1, "one routing row, however often it runs");
  assert.equal(agents.split("\n").length, before.split("\n").length + 1, "AGENTS.md grows by that row only");
  assert.match(agents, /\| Task \| Read \|\n\| --- \| --- \|\n(?:\|.*\n)*\| A Superpowers skill.*\|\n(?!\|)/, "the row closes the routing table");
  assert.match(cli("goal", dir, "--write").stdout, /already up to date/);

  // Spec Kit's vendored folder is not this project's documentation; the specs it writes are.
  mkdirSync(join(dir, ".specify/templates"), { recursive: true });
  writeFileSync(join(dir, ".specify/templates/spec-template.md"), "# [FEATURE]\n\nSee [missing](./nowhere.md).\n");
  mkdirSync(join(dir, "specs/001-upload"), { recursive: true });
  writeFileSync(join(dir, "specs/001-upload/spec.md"), "# Upload\n\nSee [the plan](./plan-that-is-missing.md).\n");
  const check = spawnSync(process.execPath, [join(dir, "scripts/checks/docs-check.mjs")], { cwd: dir, encoding: "utf8" });
  const output = check.stdout + check.stderr;
  assert.doesNotMatch(output, /\.specify/);
  assert.match(output, /specs[\\/]001-upload[\\/]spec\.md.*plan-that-is-missing/);
  assert.doesNotMatch(output, /working-with\.md/, "the new doc has no dead link or placeholder");
  assert.doesNotMatch(output, /AGENTS\.md.*(?:budget|lines|tokens)/i, "and AGENTS.md stays inside its budget");
});

test("any other project gets the block in its agent instructions, refreshed in place", () => {
  const dir = mkdtempSync(join(tmpdir(), "with-plain-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "vitest run", lint: "eslint .", typecheck: "tsc --noEmit" } }));
  writeFileSync(join(dir, "pnpm-lock.yaml"), "");
  writeFileSync(join(dir, "CLAUDE.md"), "# Rules\n\nBe kind.\n");
  assert.match(cli("superpowers", dir, "--write").stdout, /CLAUDE\.md/);
  const first = readFileSync(join(dir, "CLAUDE.md"), "utf8");
  assert.match(first, /^# Rules\n\nBe kind\.\n\n<!-- agentic-boilerplate:with superpowers -->\n## Working with Superpowers\n/);
  assert.match(first, /`pnpm test`, unpiped/);
  assert.match(first, /`\/agent-guard:fresh-review`/);

  // The project's test command changed, and someone wrote below the block: only the block moves.
  writeFileSync(join(dir, "CLAUDE.md"), `${first}\n## Mine\n\nKeep this.\n`);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { lint: "eslint ." } }));
  assert.equal(cli("superpowers", dir, "--write").status, 0);
  const second = readFileSync(join(dir, "CLAUDE.md"), "utf8");
  assert.equal(count(second, "## Working with Superpowers"), 1);
  assert.match(second, /the project's test command, unpiped/);
  assert.match(second, /<!-- \/agentic-boilerplate:with superpowers -->\n\n## Mine\n\nKeep this\.\n$/);

  // AGENTS.md wins over CLAUDE.md when both exist; with neither, CLAUDE.md is created.
  writeFileSync(join(dir, "AGENTS.md"), "# Agents\n");
  assert.match(cli("spec-kit", dir, "--write").stdout, /AGENTS\.md/);
  assert.match(readFileSync(join(dir, "AGENTS.md"), "utf8"), /## Working with Spec Kit/);
  const bare = mkdtempSync(join(tmpdir(), "with-bare-"));
  assert.equal(cli("goal", bare, "--write").status, 0);
  assert.match(readFileSync(join(bare, "CLAUDE.md"), "utf8"), /^<!-- agentic-boilerplate:with goal -->\n## Working under \/goal\n/);
});

test("`with goal` prints a condition that names the project's checks and writes nothing without --write", () => {
  const dir = mkdtempSync(join(tmpdir(), "with-goal-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "vitest run", lint: "eslint .", typecheck: "tsc --noEmit" } }));
  const result = cli("goal", dir);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /\n\/goal <what must be true when this is finished>\. Proven when `npm test` exits 0, run unpiped after the last code edit, `npm run lint` is clean, `npm run typecheck` is clean, and the last turn ended without the Stop hook sending the work back\./);
  assert.match(result.stdout, /Or stop after 30 turns/);
  assert.ok(result.stdout.split("\n").find((line) => line.startsWith("/goal")).length < 4000, "inside /goal's 4,000 character limit");
  assert.equal(existsSync(join(dir, "CLAUDE.md")), false);
});
