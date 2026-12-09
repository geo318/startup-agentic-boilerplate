#!/usr/bin/env node
// Runs the saved user-level checks against the running app: every scripts/verify/<feature>.mjs
// (written by /verify, listed in context/feature-map.md). Each one uses the app the way a person
// does, exits non-zero when what the person would see is wrong, and saves screenshots as evidence.
// When all pass on a clean, committed tree, it records a verify mark on HEAD (the pre-PR gate
// reads it).
//
//   run.mjs [feature...] [--url <base url>]
//
// Each script gets VERIFY_URL (default http://localhost:3000) and VERIFY_EVIDENCE, a folder in
// the git dir for its screenshots, and attaches to the open browser at VERIFY_CDP_URL (CI runs
// headless). Start the dev server first; this does not start one.
// Runs under both Node and Bun; no dependencies of its own.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function parseArgs(args) {
  const named = [];
  let url = process.env.VERIFY_URL ?? "http://localhost:3000";
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--url") {
      url = args[index + 1] ?? url;
      index += 1;
    } else {
      named.push(args[index]);
    }
  }
  return { named, url };
}

function main() {
  const { named, url } = parseArgs(process.argv.slice(2));
  const all = readdirSync(HERE)
    .filter((name) => name.endsWith(".mjs") && name !== "run.mjs")
    .map((name) => basename(name, ".mjs"));
  if (all.length === 0) {
    console.error(
      "No verify scripts yet. Run /verify: it drives the app like a user and saves the steps here.",
    );
    process.exit(1);
  }
  const unknown = named.filter((name) => !all.includes(name));
  if (unknown.length > 0) {
    console.error(`No verify script for: ${unknown.join(", ")}. Known: ${all.join(", ")}.`);
    process.exit(1);
  }
  const head = git(["rev-parse", "HEAD"]);
  const evidence = join(
    git(["rev-parse", "--path-format=absolute", "--git-path", "agent-evidence"]),
    head.slice(0, 12),
  );
  mkdirSync(evidence, { recursive: true });

  const failed = [];
  for (const name of named.length > 0 ? named : all) {
    console.log(`\n▶ ${name}`);
    const result = spawnSync(process.execPath, [join(HERE, `${name}.mjs`)], {
      stdio: "inherit",
      env: { ...process.env, VERIFY_URL: url, VERIFY_EVIDENCE: evidence },
    });
    if (result.status !== 0) {
      failed.push(name);
    }
  }
  const shots = existsSync(evidence) ? readdirSync(evidence) : [];
  console.log(`\nEvidence (${shots.length} files): ${evidence}`);
  if (failed.length > 0) {
    console.error(
      `Failed: ${failed.join(", ")}. What a user would see is wrong; fix the app, not the script.`,
    );
    process.exit(1);
  }
  if (named.length > 0) {
    console.log("Passed. Run without names to record the verify mark.");
    return;
  }
  if (git(["status", "--porcelain", "--untracked-files=all"]) !== "") {
    console.log("Passed, but not recorded: commit first, the mark records the committed HEAD.");
    return;
  }
  writeFileSync(
    git(["rev-parse", "--path-format=absolute", "--git-path", "agent-verify"]),
    `${head}\n`,
  );
  console.log(`Recorded verify of ${head.slice(0, 12)}.`);
}

main();
