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

test("the full preset routes new regexes to the builder table, for any language", () => {
  for (const TYPESCRIPT of [true, false]) {
    const read = render({ TYPESCRIPT });
    assert.match(read("AGENTS.md"), /code-standards\.md#regular-expressions/);
    const standards = read("context/code-standards.md");
    assert.match(standards, /^## Regular expressions$/m);
    for (const row of [/TypeScript.*`ts-regex-builder`/, /Python.*`pregex`/, /^\| Any other \|/m]) {
      assert.match(standards, row);
    }
    assert.match(standards, /Existing raw patterns stay as they are/);
  }
});

test("the lean preset names the builders in AGENTS.md itself", () => {
  const agents = render({ LEAN: true })("AGENTS.md");
  assert.match(agents, /`ts-regex-builder`[\s\S]*`pregex`/);
});
