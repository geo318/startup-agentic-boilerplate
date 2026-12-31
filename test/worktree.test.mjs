// worktree.mjs makes worktrees that run their own code: these tests run code in one, before and after.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const base = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
const windows = process.platform === "win32";
const made = [];
function tmp() {
  made.push(realpathSync.native(mkdtempSync(join(tmpdir(), "worktree-"))));
  return made.at(-1);
}
after(() => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Windows can still hold a file. A leftover folder is no reason to fail.
    }
  }
});

function put(dir, path, text) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}
function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
const run = (cwd, script, args, env = {}) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
const worktree = (cwd, ...args) => run(cwd, "scripts/git/worktree.mjs", args);

// Like `npm ci` in a workspace: empties node_modules through whatever it is, then links the packages.
const INSTALL = `import { mkdirSync, readdirSync, rmSync, symlinkSync, existsSync } from "node:fs";
if (existsSync("node_modules")) for (const name of readdirSync("node_modules")) rmSync("node_modules/" + name, { recursive: true, force: true });
mkdirSync("node_modules/@acme", { recursive: true });
symlinkSync("../../packages/core", "node_modules/@acme/core", "junction");
`;

/** A project set up from the templates, with a workspace package, installed, and pushed to an origin. */
function project({ install = "node install.mjs", flags = {} } = {}) {
  const dir = tmp();
  const answers = join(tmp(), "answers.json");
  writeFileSync(answers, JSON.stringify({ ...base, vars: { ...base.vars, CMD_INSTALL: install, CMD_LINT: "node -e 0", CMD_TYPECHECK: "node -e 0" }, flags: { ...base.flags, ...flags } }));
  const r = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answers, "--target", dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  put(dir, "package.json", '{ "private": true, "dependencies": { "@acme/core": "*" } }');
  put(dir, "packages/core/package.json", '{ "name": "@acme/core", "main": "index.js" }');
  put(dir, "packages/core/index.js", 'module.exports = "main";');
  put(dir, "apps/api/index.js", 'console.log(require("@acme/core"));');
  put(dir, "install.mjs", INSTALL);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "chore: start");
  const origin = tmp();
  git(origin, "init", "-q", "--bare", "-b", "main");
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "main");
  assert.equal(run(dir, "install.mjs", []).status, 0);
  return dir;
}
const coreUsedIn = (dir) => run(dir, "apps/api/index.js", []).stdout.trim();

test("a worktree that would run the main checkout's packages is caught, and setup makes it run its own", () => {
  const dir = project();
  const tree = join(dir, ".worktrees/task");
  git(dir, "worktree", "add", "-q", tree, "-b", "feat/task");
  put(tree, "packages/core/index.js", 'module.exports = "worktree";');

  assert.equal(coreUsedIn(tree), "main", "with no install, Node finds the main checkout's packages");
  const missing = worktree(tree, "check");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /@acme\/core is not installed here/);

  // Turborepo and Vite make a node_modules for their cache before anything is installed.
  put(tree, "node_modules/.cache/turbo/log", "");
  assert.equal(coreUsedIn(tree), "main");
  assert.match(worktree(tree, "check").stderr, /core is not installed here/);
  rmSync(join(tree, "node_modules"), { recursive: true });

  symlinkSync(join(dir, "node_modules"), join(tree, "node_modules"), "junction");
  assert.equal(coreUsedIn(tree), "main", "a linked node_modules leads to the same code");
  assert.match(worktree(tree, "check").stderr, /node_modules is a link to/);

  const setup = worktree(tree, "setup");
  assert.equal(setup.status, 0, setup.stderr);
  assert.ok(!lstatSync(join(tree, "node_modules")).isSymbolicLink());
  assert.equal(coreUsedIn(tree), "worktree");
  assert.equal(coreUsedIn(dir), "main", "the install did not reach the main checkout through the link");
  assert.equal(worktree(tree, "check").status, 0);
  assert.equal(worktree(dir, "check").status, 0);

  // A real node_modules whose workspace link still leads to the main checkout.
  rmSync(join(tree, "node_modules/@acme/core"), { recursive: true });
  symlinkSync(join(dir, "packages/core"), join(tree, "node_modules/@acme/core"), "junction");
  assert.match(worktree(tree, "check").stderr, /core is the package in/);
});

test("a package this branch needs and only the main checkout has is caught", () => {
  const dir = project();
  const tree = join(dir, ".worktrees/task");
  git(dir, "worktree", "add", "-q", tree, "-b", "feat/task");
  assert.equal(worktree(tree, "setup").status, 0);
  put(tree, "apps/api/package.json", '{ "dependencies": { "@acme/core": "*", "only-main": "1", "nowhere": "1" } }');
  git(tree, "add", "apps/api/package.json");
  assert.equal(worktree(tree, "check").status, 0, "a package that is nowhere fails by itself");

  put(dir, "node_modules/only-main/index.js", "");
  const { status, stderr } = worktree(tree, "check");
  assert.equal(status, 1);
  assert.match(stderr, /only-main is not installed here/);
  assert.doesNotMatch(stderr, /core|nowhere/);
  put(tree, "node_modules/only-main/index.js", "");
  assert.equal(worktree(tree, "check").status, 0);

  // Outside the main checkout Node cannot reach its packages, so nothing runs the wrong code.
  const outside = join(tmp(), "task");
  git(dir, "worktree", "add", "-q", outside, "-b", "feat/outside");
  assert.equal(worktree(outside, "check").status, 0);
});

test("the Stop hook sends the agent back from a worktree that is not set up", () => {
  const dir = project();
  const tree = join(dir, ".worktrees/task");
  git(dir, "worktree", "add", "-q", tree, "-b", "feat/task");
  put(tree, "packages/core/index.js", 'module.exports = "worktree";');
  const stop = () => spawnSync(process.execPath, [join(dir, "scripts/checks/agent-stop.mjs")], { cwd: dir, input: JSON.stringify({ cwd: tree }), encoding: "utf8" });
  assert.match(stop().stderr, /\$ worktree check\n.*its test results prove nothing/);
  assert.equal(worktree(tree, "setup").status, 0);
  assert.doesNotMatch(stop().stderr, /worktree check/);
});

test("add branches from the remote without tracking it and copies only the files on the list", () => {
  const dir = project();
  put(dir, ".env", "KEY=main");
  put(dir, "apps/api/.env.local", "KEY=api");
  put(dir, ".env.production", "KEY=live");
  put(dir, "node_modules/pkg/.env", "KEY=dependency");
  put(dir, "local.txt", "a local commit that is not pushed");
  git(dir, "add", "local.txt");
  git(dir, "commit", "-qm", "chore: local");
  const added = worktree(dir, "add", "feat/task");
  assert.equal(added.status, 0, added.stderr);
  assert.doesNotMatch(added.stdout + added.stderr, /KEY=/, "values are not printed");
  const tree = join(dir, ".worktrees/task");
  assert.equal(git(tree, "rev-parse", "HEAD"), git(dir, "rev-parse", "origin/main"));
  assert.equal(git(tree, "for-each-ref", "--format=%(upstream)", "refs/heads/feat/task"), "");
  assert.equal(readFileSync(join(tree, ".env"), "utf8"), "KEY=main");
  assert.equal(readFileSync(join(tree, "apps/api/.env.local"), "utf8"), "KEY=api");
  assert.ok(!existsSync(join(tree, ".env.production")));
  assert.ok(!existsSync(join(tree, "node_modules/pkg")));
  assert.equal(git(tree, "status", "--porcelain"), "");

  // Setup again: the worktree's own values stay, and a file its branch would commit is not copied.
  put(tree, ".env", "KEY=mine");
  rmSync(join(tree, "apps/api/.env.local"));
  put(tree, ".gitignore", readFileSync(join(tree, ".gitignore"), "utf8").replace(/^\.env\.\*\r?\n/m, ""));
  assert.equal(worktree(tree, "setup").status, 0);
  assert.equal(readFileSync(join(tree, ".env"), "utf8"), "KEY=mine");
  assert.ok(!existsSync(join(tree, "apps/api/.env.local")));
});

test("add checks out a branch that exists, and refuses a bad name, a taken folder and an unignored one", () => {
  const dir = project();
  git(dir, "branch", "fix/local");
  git(dir, "push", "-q", "origin", "main:refs/heads/fix/remote");
  assert.equal(worktree(dir, "add", "fix/local").status, 0);
  // From inside a worktree the new one still goes in the main checkout.
  assert.equal(worktree(join(dir, ".worktrees/local"), "add", "fix/remote").status, 0);
  assert.equal(git(join(dir, ".worktrees/remote"), "rev-parse", "--abbrev-ref", "@{upstream}"), "origin/fix/remote");
  assert.match(worktree(dir, "add", "worktree-task").stderr, /branch must use <type>/);
  assert.match(worktree(dir, "add", "feat/local").stderr, /exists/);
  put(dir, ".gitignore", "node_modules\n");
  assert.match(worktree(dir, "add", "feat/other").stderr, /add `\.worktrees\/` to \.gitignore/);
  assert.ok(!existsSync(join(dir, ".worktrees/other")));
});

test("npm starts from a clone where the disk can share blocks, and from nothing elsewhere", { skip: windows }, () => {
  const dir = project({ install: "npm install" });
  put(dir, "node_modules/pkg/index.js", "installed");
  put(dir, "node_modules/.cache/tool", "main's");
  const bin = tmp();
  writeFileSync(join(bin, "npm"), '#!/bin/sh\nls -A node_modules 2>/dev/null | tr "\\n" " " > seen.txt\nmkdir -p node_modules/@acme\n[ -e node_modules/@acme/core ] || ln -s ../../packages/core node_modules/@acme/core\n');
  chmodSync(join(bin, "npm"), 0o755);
  let clones = true;
  try {
    copyFileSync(join(dir, "package.json"), join(dir, "probe"), constants.COPYFILE_FICLONE_FORCE);
  } catch {
    // Node has no forced clone on macOS, so its failure there says nothing about the disk.
    clones = process.platform === "darwin";
  }
  rmSync(join(dir, "probe"), { force: true });
  const added = run(dir, "scripts/git/worktree.mjs", ["add", "feat/task"], { PATH: `${bin}${delimiter}${process.env.PATH}` });
  assert.equal(added.status, 0, added.stderr);
  const tree = join(dir, ".worktrees/task");
  assert.equal(readFileSync(join(tree, "seen.txt"), "utf8").trim(), clones ? "@acme pkg" : "");
  assert.match(added.stdout, clones ? /worktree: cloned / : /this disk cannot clone files/);
  assert.ok(!existsSync(join(tree, ".worktree-probe")));
  if (clones) {
    writeFileSync(join(tree, "node_modules/pkg/index.js"), "changed");
    assert.equal(readFileSync(join(dir, "node_modules/pkg/index.js"), "utf8"), "installed");
  }
});

test("a Python environment copied from another checkout is caught", { skip: windows }, () => {
  const dir = project();
  put(dir, "services/ml/pyproject.toml", "[project]\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "feat: ml");
  git(dir, "push", "-q", "origin", "main");
  assert.equal(worktree(dir, "add", "feat/task").status, 0);
  const tree = join(dir, ".worktrees/task");
  put(tree, "services/ml/.venv/bin/activate", `VIRTUAL_ENV='${dir}/services/ml/.venv'\n`);
  assert.match(worktree(tree, "check").stderr, /\.venv was copied from/);
  put(tree, "services/ml/.venv/bin/activate", `export VIRTUAL_ENV=${tree}/services/ml/.venv\n`);
  assert.equal(worktree(tree, "check").status, 0);
});

test("both presets ship the skill, its script and the list of files to copy", () => {
  for (const LEAN of [false, true]) {
    const dir = project({ flags: { LEAN } });
    const skill = readFileSync(join(dir, ".agents/skills/worktree/SKILL.md"), "utf8");
    assert.match(skill, /scripts\/git\/worktree\.mjs add/);
    assert.match(readFileSync(join(dir, ".worktreeinclude"), "utf8"), /^\.env$/m);
    for (const file of ["AGENTS.md", ".agents/README.md", ".agents/skills-index.md"]) {
      assert.match(readFileSync(join(dir, file), "utf8"), /skills\/worktree\/SKILL\.md/, file);
    }
  }
});
