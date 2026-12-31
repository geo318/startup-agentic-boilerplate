// Both presets steer new regexes to a builder library, whatever the language.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");

function render(flags) {
  const dir = mkdtempSync(join(tmpdir(), "regex-builders-"));
  const base = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  const answers = join(dir, "answers.json");
  writeFileSync(answers, JSON.stringify({ ...base, flags: { ...base.flags, ...flags } }));
  const target = join(dir, "project");
  const result = spawnSync(
    process.execPath,
    [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answers, "--target", target],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  return (path) => readFileSync(join(target, path), "utf8");
}

const SKILL = ".agents/skills/regex-builder/SKILL.md";

test("both presets steer new regexes to a builder and ship the skill, whatever the language", () => {
  for (const flags of [{ TYPESCRIPT: true }, { TYPESCRIPT: false }, { LEAN: true }]) {
    const read = render(flags);
    assert.match(read("AGENTS.md"), /New regex: strongly prefer[^]*?regex-builder\/SKILL\.md/);
    assert.match(read(".agents/skills-index.md"), /regex-builder/);
    const skill = read(SKILL);
    for (const file of ["typescript", "python", "other-languages"]) {
      assert.ok(skill.includes(`references/${file}.md`), file);
      assert.ok(read(`.agents/skills/regex-builder/references/${file}.md`).length > 0);
    }
  }
});

test("the full preset states the rule in the code standards and leaves existing patterns alone", () => {
  const standards = render({ LEAN: false })("context/code-standards.md");
  assert.match(standards, /^## Regular expressions$/m);
  assert.match(standards, /`ts-regex-builder`[^]*`pregex`/);
  assert.match(standards, /Existing raw patterns stay as they are/);
});
