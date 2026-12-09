// deps-audit ships into every project and CI runs it; the audit command follows the lockfile.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

function project() {
  const dir = mkdtempSync(join(tmpdir(), "deps-audit-project-"));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", join(root, "test/fixtures/answers.json"), "--target", dir], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  return { dir };
}

test("deps-audit picks the audit from the lockfile and CI runs it", () => {
  const { dir } = project();
  assert.match(readFileSync(join(dir, ".github/workflows/ci.yml"), "utf8"), /scripts\/checks\/deps-audit\.mjs/);
  const bin = join(dir, "fake-bin");
  mkdirSync(bin);
  for (const tool of ["npm", "pnpm", "bun"]) {
    // A stand-in package manager: a shell script, and on Windows the .cmd file a real one ships as.
    if (process.platform === "win32") writeFileSync(join(bin, `${tool}.cmd`), `@echo off\r\necho ${tool} %*\r\nexit /b 4\r\n`);
    else writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*"\nexit 4\n`, { mode: 0o755 });
  }
  // Windows names the variable `Path`; setting a second `PATH` beside it would be a coin toss.
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const audit = (cwd) => spawnSync(process.execPath, [join(dir, "scripts/checks/deps-audit.mjs")], {
    cwd, encoding: "utf8", env: { ...process.env, [pathKey]: `${bin}${delimiter}${process.env[pathKey]}` },
  });
  const app = mkdtempSync(join(tmpdir(), "deps-audit-"));
  assert.equal(audit(app).status, 0, "no package.json: nothing to audit");
  writeFileSync(join(app, "package.json"), "{}");
  assert.equal(audit(app).status, 0, "no lockfile: says so, does not fail");
  for (const [lockfile, expected] of [
    ["package-lock.json", "npm audit --omit=dev --audit-level=high"],
    ["bun.lock", "bun audit --audit-level=high"],
    ["pnpm-lock.yaml", "pnpm audit --prod --audit-level high"],
  ]) {
    writeFileSync(join(app, lockfile), "");
    const result = audit(app);
    assert.equal(result.status, 4, "the audit's failure fails the check");
    assert.equal(result.stdout.trim(), expected);
  }
});
