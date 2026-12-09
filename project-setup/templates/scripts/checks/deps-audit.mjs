#!/usr/bin/env node
// Fails when a production dependency has a known high or critical advisory. The audit command
// follows the lockfile, so CI needs no per-project setting.
//
//   deps-audit.mjs        run from the repo root (CI runs it after install)
//
// Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const AUDITS = [
  ["pnpm-lock.yaml", "pnpm", ["audit", "--prod", "--audit-level", "high"]],
  // ponytail: bun audit has no production-only flag yet, so dev dependencies count too.
  ["bun.lock", "bun", ["audit", "--audit-level=high"]],
  ["bun.lockb", "bun", ["audit", "--audit-level=high"]],
  ["package-lock.json", "npm", ["audit", "--omit=dev", "--audit-level=high"]],
];

function main() {
  if (!existsSync("package.json")) {
    console.log("deps-audit: no package.json; audit this stack's dependencies with its own tool.");
    return;
  }
  const audit = AUDITS.find(([lockfile]) => existsSync(lockfile));
  if (!audit) {
    console.log(
      "deps-audit: no npm, pnpm or bun lockfile; run your package manager's audit instead.",
    );
    return;
  }
  const [, command, args] = audit;
  // On Windows npm and pnpm are .cmd files, which only a shell can start.
  const result =
    process.platform === "win32"
      ? spawnSync([command, ...args].join(" "), { stdio: "inherit", shell: true })
      : spawnSync(command, args, { stdio: "inherit" });
  process.exit(result.status ?? 1);
}

main();
