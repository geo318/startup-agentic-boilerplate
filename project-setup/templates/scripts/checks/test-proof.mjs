#!/usr/bin/env node
// Proves that the branch's tests test the branch. In a scratch worktree of the committed HEAD it
// runs the changed test files (they must pass), then takes the branch's source changes out and
// runs them again (at least one must fail). A test that passes either way restates the code or
// never reaches it, so a green run of it proves nothing.
//
//   test-proof.mjs [--base <ref>] [--command "<test command with {files}>"] [--mark]
//
//   --mark      on success, record that HEAD was proven (the pre-PR gate reads it)
//   --command   how to run only some test files; {files} is replaced by them. Default: the
//               project's test command with the files appended.
//
// Uncommitted changes are not part of the proof. Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

const TEST = "{{CMD_TEST}}";
const DEFAULT_BRANCH = "{{DEFAULT_BRANCH}}";
const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const MAX_LINES = 30;

function argument(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? null : (process.argv[at + 1] ?? null);
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function quote(path) {
  return /^[\w./@-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}

function testCommand(files) {
  const list = files.map(quote).join(" ");
  const custom = argument("--command");
  if (custom) {
    return custom.includes("{files}") ? custom.replace("{files}", list) : `${custom} ${list}`;
  }
  // npm passes arguments to the script only after `--`; pnpm, yarn and bun pass them as they are.
  return `${TEST}${/^npm (?:test|run )/.test(TEST) ? " --" : ""} ${list}`;
}

function runTests(files, cwd) {
  const command = testCommand(files);
  const result = spawnSync(command, [], {
    cwd,
    shell: true,
    encoding: "utf8",
    env: { ...process.env, CI: "1", NO_COLOR: "1" },
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`
    .split("\n")
    .filter((line) => line.trim() !== "");
  return { command, passed: result.status === 0, tail: output.slice(-MAX_LINES).join("\n") };
}

// Links each installed package into the scratch worktree. A workspace package (a link back into
// the repository) is pointed at its copy in the worktree, so taking a change out reaches it too.
function linkModules(from, to, root, worktree) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    if (entry.name.startsWith("@") && entry.isDirectory()) {
      linkModules(source, join(to, entry.name), root, worktree);
      continue;
    }
    let target = source;
    if (entry.isSymbolicLink()) {
      const real = realpathSync(source);
      if (real.startsWith(`${root}${sep}`) && !real.includes(`${sep}node_modules${sep}`)) {
        target = join(worktree, relative(root, real));
      }
    }
    symlinkSync(target, join(to, entry.name));
  }
}

// The scratch worktree has no dependencies of its own: link every node_modules folder in.
function linkDependencies(root, worktree, rel = "", depth = 0) {
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === ".git") {
      continue;
    }
    const path = join(rel, entry.name);
    if (entry.name === "node_modules") {
      if (existsSync(join(worktree, rel)) && !existsSync(join(worktree, path))) {
        linkModules(join(root, path), join(worktree, path), root, worktree);
      }
    } else if (depth < 3 && !entry.name.startsWith(".")) {
      linkDependencies(root, worktree, path, depth + 1);
    }
  }
}

// Runs the changed tests on HEAD, then without the source changes. Returns why the proof failed,
// or null; the caller removes the worktree either way.
function prove({ base, tests, sources, root, worktree }) {
  linkDependencies(realpathSync(root), worktree);
  const files = tests.map(({ path }) => path);
  const green = runTests(files, worktree);
  if (!green.passed) {
    return `The changed tests fail on HEAD itself, so there is nothing to prove yet:\n$ ${green.command}\n${green.tail}`;
  }
  if (sources.length === 0) {
    console.log("Only tests changed and they pass; no source change to take out.");
    return null;
  }
  const mergeBase = git(["merge-base", base, "HEAD"], root);
  for (const { status, path } of sources) {
    if (status === "A") {
      rmSync(join(worktree, path), { force: true });
    } else {
      git(["checkout", mergeBase, "--", path], worktree);
    }
  }
  const red = runTests(files, worktree);
  if (red.passed) {
    return [
      "These tests pass with or without the branch's source changes, so they prove nothing about them:",
      ...files.map((file) => `  ${file}`),
      "Make at least one assert what the change does, as a caller or user sees it.",
      `$ ${red.command}  (sources reverted to ${mergeBase.slice(0, 12)})`,
    ].join("\n");
  }
  console.log(
    `Proven: the changed tests pass on HEAD and fail without the source changes.\n${red.tail.split("\n").slice(-5).join("\n")}`,
  );
  return null;
}

function changes(base, cwd) {
  const lines = git(["diff", "--name-status", "--no-renames", `${base}...HEAD`], cwd).split("\n");
  return lines.filter(Boolean).map((line) => {
    const [status, path] = line.split("\t");
    return { status, path };
  });
}

function record(root) {
  const head = git(["rev-parse", "HEAD"], root);
  writeFileSync(
    git(["rev-parse", "--path-format=absolute", "--git-path", "agent-proof"], root),
    `${head}\n`,
  );
  console.log(`Recorded proof of ${head.slice(0, 12)}.`);
}

function main() {
  const root = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (!root) {
    fail("Not inside a git repository.");
  }
  const base =
    argument("--base") ??
    [`origin/${DEFAULT_BRANCH}`, DEFAULT_BRANCH].find(
      (ref) => git(["rev-parse", "--verify", "--quiet", ref], root) !== "",
    );
  if (!base) {
    fail(`No base to compare with: pass --base <ref>.`);
  }
  if (git(["status", "--porcelain"], root) !== "") {
    console.log("Uncommitted changes are not part of the proof; it checks the committed HEAD.");
  }
  const changed = changes(base, root).filter(({ path }) => CODE_FILE.test(path));
  const tests = changed.filter(({ path, status }) => TEST_FILE.test(path) && status !== "D");
  const sources = changed.filter(({ path }) => !TEST_FILE.test(path));
  const mark = process.argv.includes("--mark");

  if (tests.length === 0) {
    console.log(
      sources.length === 0
        ? "No code changed; nothing to prove."
        : "No test changed. New behavior and bug fixes need a test that fails without them; a pure refactor needs none (the reviewer judges which this is).",
    );
    if (mark) {
      record(root);
    }
    return;
  }

  const worktree = mkdtempSync(join(tmpdir(), "test-proof-"));
  rmSync(worktree, { recursive: true, force: true });
  if (
    spawnSync("git", ["worktree", "add", "--quiet", "--detach", worktree, "HEAD"], { cwd: root })
      .status !== 0
  ) {
    fail("Could not create a scratch worktree.");
  }
  let problem = null;
  try {
    problem = prove({ base, tests, sources, root, worktree });
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", worktree], { cwd: root });
    rmSync(worktree, { recursive: true, force: true });
  }
  if (problem) {
    fail(problem);
  }
  if (mark) {
    record(root);
  }
}

main();
