// The navigation skill ships with UI projects only, routed from the entry points with its hard default.
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const scaffold = join(root, "project-setup/scripts/scaffold.mjs");
const base = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
const skillPath = ".agents/skills/navigation";

function render({ lean, ui, next = false }) {
  const target = mkdtempSync(join(tmpdir(), "navigation-"));
  const answers = { ...base, flags: { ...base.flags, LEAN: lean, HAS_UI: ui, NEXTJS: next } };
  const answersFile = join(target, "answers.json");
  writeFileSync(answersFile, JSON.stringify(answers));
  const run = spawnSync(process.execPath, [scaffold, "--answers", answersFile, "--target", target], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return target;
}

for (const lean of [false, true]) {
  test(`navigation skill is UI-gated, routed and stated as a hard default (lean=${lean})`, () => {
    const target = render({ lean, ui: true });
    const other = render({ lean, ui: false });
    assert.ok(!existsSync(join(other, skillPath)), "projects without UI must not include the skill");
    assert.doesNotMatch(readFileSync(join(other, "AGENTS.md"), "utf8"), /navigation\/SKILL/);
    const entry = readFileSync(join(target, "AGENTS.md"), "utf8");
    assert.match(entry, /navigation\/SKILL\.md/);
    const skill = readFileSync(join(target, skillPath, "SKILL.md"), "utf8");
    assert.match(skill, /^---\nname: navigation\n/);
    assert.match(skill, /\| N9 \|/);
    assert.doesNotMatch(skill, /\{\{/);
    assert.ok(existsSync(join(target, skillPath, "scripts/measure.mjs")));
    assert.match(readFileSync(join(target, ".agents/skills-index.md"), "utf8"), /navigation/);
    assert.ok(lstatSync(join(target, ".claude/skills/navigation")).isSymbolicLink());
    assert.doesNotMatch(skill, /## In Next\.js/, "the Next.js section is NEXTJS-gated");
    const next = readFileSync(join(render({ lean, ui: true, next: true }), skillPath, "SKILL.md"), "utf8");
    assert.match(next, /## In Next\.js/);
    assert.doesNotMatch(next, /\{\{/);
  });
}
