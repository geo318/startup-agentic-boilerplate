#!/usr/bin/env node
// Renders the templates in several variants and runs Biome on the scripts and the feature map,
// with each project's own biome.json, so a sync never turns a project's lint red.
//   node scripts/check-rendered-biome.mjs [path to biome binary]   (CI passes the npx-installed one)
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const biome = process.argv[2] ?? "biome";
const base = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
const variants = {
  base: {},
  "codex + ui": { CODEX: true, HAS_UI: true },
  lean: { LEAN: true },
  "adopt + codex": { ADOPT: true, CODEX: true, CLAUDE_CODE: false },
};
let failed = false;
for (const [name, flags] of Object.entries(variants)) {
  const dir = mkdtempSync(join(tmpdir(), "rendered-biome-"));
  const answers = join(dir, "answers.json");
  writeFileSync(answers, JSON.stringify({ ...base, flags: { ...base.flags, ...flags } }));
  const target = join(dir, "project");
  const scaffold = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answers, "--target", target], { encoding: "utf8" });
  if (scaffold.status !== 0) {
    console.error(`${name}: scaffold failed\n${scaffold.stderr}`);
    failed = true;
    continue;
  }
  spawnSync("git", ["init", "-q"], { cwd: target });
  if (!existsSync(join(target, "biome.json"))) {
    console.log(`${name}: no biome.json, skipped`);
    continue;
  }
  const paths = ["scripts", "context/feature-map.md"].filter((path) => existsSync(join(target, path)));
  const check = spawnSync(biome, ["check", ...paths], { cwd: target, encoding: "utf8", shell: process.platform === "win32" });
  const ok = check.status === 0;
  console.log(`${name}: ${ok ? "clean" : "Biome errors"}`);
  if (!ok) {
    console.log(`${check.stdout}${check.stderr}`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
