// The worktree sweep deletes only rebuildable, ignored directories in worktrees nobody is using.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  chmodSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = fileURLToPath(new URL("../project-setup/templates/scripts/git/sweep.mjs", import.meta.url));
/** The image finder that sweep.mjs imports, for tests that run a changed copy of it. */
const copyImages = (folder) => copyFileSync(new URL("sweep-images.mjs", pathToFileURL(script)), join(folder, "sweep-images.mjs"));
const OLD = new Date(Date.now() - 100 * 3_600_000);

const windows = process.platform === "win32";
/** The sweep is for macOS and Linux. The limit keeps a hang from holding a CI runner. */
const test = (name, run) => nodeTest(name, { skip: windows, timeout: 120_000 }, run);

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
function put(root, path, text = "x") {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}
/** Makes everything under a path look 100 hours old. */
function age(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) age(child);
    else if (!entry.isSymbolicLink()) utimesSync(child, OLD, OLD);
  }
  utimesSync(path, OLD, OLD);
}
const ageTree = (repo, name) => {
  age(join(repo, ".worktrees", name));
  age(join(repo, ".git/worktrees", name));
};
function setup(...names) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "sweep-")));
  git(repo, "init", "-q", "-b", "main");
  put(repo, ".gitignore", "node_modules\n.venv\n.next/\n.worktrees/\n.env\n");
  put(repo, "src/a.js");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "chore: start");
  for (const name of names) {
    const tree = join(repo, ".worktrees", name);
    git(repo, "worktree", "add", "-q", tree, "-b", `feat/${name}`);
    for (const f of ["node_modules/p/i.js", "apps/api/.venv/lib/x.py", "apps/web/.next/dev/c", ".env"]) put(tree, f);
  }
  return { repo, tree: (name) => join(repo, ".worktrees", name) };
}
/** A folder with a stand-in `docker`. Without one, tests would reach the real Docker. */
function fakeDocker(body = "exit 1") {
  const bin = mkdtempSync(join(tmpdir(), "docker-"));
  writeFileSync(join(bin, "docker"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, "docker"), 0o755);
  return bin;
}
process.env.PATH = `${fakeDocker()}${delimiter}${process.env.PATH}`;
function sweep(cwd, args = ["--apply"], env = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", env: { ...process.env, CI: "", VERCEL: "", ...env } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
const deps = (tree) => ["node_modules", "apps/api/.venv", "apps/web/.next"].map((p) => existsSync(join(tree, p)));
const ALL = [true, true, true];
const NONE = [false, false, false];

test("an idle worktree loses its dependencies and builds, and keeps everything else", () => {
  const { repo, tree } = setup("old", "fresh");
  put(tree("old"), "src/a.js", "unfinished");
  put(tree("old"), "notes.md");
  ageTree(repo, "old");
  const head = git(tree("old"), "rev-parse", "HEAD");
  assert.match(sweep(repo, []), /would delete .*old\/node_modules/);
  assert.deepEqual(deps(tree("old")), ALL, "without --apply nothing is deleted");
  age(join(repo, ".git/worktrees/old"));
  sweep(repo);
  assert.deepEqual(deps(tree("old")), NONE);
  assert.deepEqual(deps(tree("fresh")), ALL);
  assert.equal(readFileSync(join(tree("old"), "src/a.js"), "utf8"), "unfinished");
  assert.ok(existsSync(join(tree("old"), "notes.md")) && existsSync(join(tree("old"), ".env")));
  assert.equal(git(tree("old"), "rev-parse", "HEAD"), head);
});

test("a worktree in use is left alone", async () => {
  const { repo, tree } = setup("locked", "running", "edited", "building", "current");
  for (const name of ["locked", "running", "edited", "building", "current"]) ageTree(repo, name);
  git(repo, "worktree", "lock", tree("locked"));
  put(tree("edited"), "src/a.js", "just now");
  put(tree("building"), "apps/web/.next/dev/cache/new");
  const child = spawn(process.execPath, ["-e", "console.log(1);setInterval(()=>{},1000)"], { cwd: join(tree("running"), "src") });
  await new Promise((done) => child.stdout.once("data", done));
  try {
    sweep(tree("current"));
  } finally {
    child.kill();
  }
  for (const name of ["locked", "running", "edited", "building", "current"]) assert.deepEqual(deps(tree(name)), ALL, name);
});

test("tracked, unignored and linked directories stay", () => {
  const { repo, tree } = setup("old");
  put(tree("old"), "vendor/node_modules/kept.js");
  git(tree("old"), "add", "-f", "vendor/node_modules/kept.js");
  put(tree("old"), "ios/Pods/unignored");
  const outside = mkdtempSync(join(tmpdir(), "shared-"));
  put(outside, "p/i.js");
  symlinkSync(outside, join(tree("old"), "apps/web/node_modules"));
  ageTree(repo, "old");
  sweep(repo);
  assert.deepEqual(deps(tree("old")), NONE);
  assert.ok(existsSync(join(tree("old"), "vendor/node_modules/kept.js")));
  assert.ok(existsSync(join(tree("old"), "ios/Pods/unignored")));
  assert.ok(existsSync(join(outside, "p/i.js")));
});

test("the primary checkout loses only a .next nobody has built for three days", () => {
  const { repo } = setup();
  put(repo, "node_modules/p/i.js");
  put(repo, "apps/web/.next/dev/c");
  put(repo, "apps/admin/.next/dev/c");
  age(join(repo, "node_modules"));
  age(join(repo, "apps/web/.next"));
  sweep(repo);
  assert.ok(existsSync(join(repo, "node_modules")));
  assert.ok(!existsSync(join(repo, "apps/web/.next")));
  assert.ok(existsSync(join(repo, "apps/admin/.next")));
});

test("a build inside other build output stays, so a deploy bundle is never left half empty", () => {
  const { repo, tree } = setup("old");
  for (const root of [repo, tree("old")]) {
    put(root, "infra/cdk.out/asset.1/.next/c");
    put(root, "infra/cdk.out/asset.1/node_modules/p/i.js");
    put(root, "ios/Pods/p");
  }
  writeFileSync(join(repo, ".git/info/exclude"), "cdk.out/\nios/\n");
  age(join(repo, "infra/cdk.out/asset.1/.next"));
  ageTree(repo, "old");
  sweep(repo);
  for (const root of [repo, tree("old")]) {
    assert.ok(existsSync(join(root, "infra/cdk.out/asset.1/.next/c")));
    assert.ok(existsSync(join(root, "infra/cdk.out/asset.1/node_modules/p/i.js")));
  }
  assert.deepEqual(deps(tree("old")), NONE);
  assert.ok(!existsSync(join(tree("old"), "ios/Pods")), "an ignored ios folder still loses Pods");
});

test("--auto works in the background and logs, and does nothing on a build machine or outside Git", async () => {
  const { repo, tree } = setup("old");
  ageTree(repo, "old");
  sweep(repo, ["--auto"], { CI: "true" });
  await new Promise((done) => setTimeout(done, 700));
  assert.deepEqual(deps(tree("old")), ALL);
  sweep(repo, ["--auto"]);
  for (let i = 0; i < 100 && deps(tree("old")).some(Boolean); i += 1) await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual(deps(tree("old")), NONE);
  await new Promise((done) => setTimeout(done, 200));
  assert.match(readFileSync(join(repo, ".git/sweep.log"), "utf8"), /deleted .*old\/node_modules/);
  assert.equal(sweep(mkdtempSync(join(tmpdir(), "plain-")), ["--auto"]), "");
});

test("work that resumes during a sweep protects its worktree", async () => {
  const { repo, tree } = setup("a", "z");
  for (let i = 0; i < 20000; i += 1) {
    if (i % 200 === 0) mkdirSync(join(tree("a"), "node_modules", `d${i / 200}`));
    writeFileSync(join(tree("a"), "node_modules", `d${Math.floor(i / 200)}`, `${i}`), "");
  }
  ageTree(repo, "a");
  ageTree(repo, "z");
  const running = spawn(process.execPath, [script, "--apply"], { cwd: repo, env: { ...process.env, CI: "" } });
  while (running.exitCode === null && existsSync(join(tree("a"), "node_modules/d0"))) await new Promise((done) => setTimeout(done, 1));
  put(tree("z"), "src/a.js", "resumed");
  if (running.exitCode === null) await new Promise((done) => running.on("close", done));
  assert.deepEqual(deps(tree("z")), ALL);
});

test("Git variables from a hook do not point it at the wrong worktree", () => {
  const { repo, tree } = setup("old", "live");
  ageTree(repo, "old");
  age(tree("live"));
  sweep(repo, ["--apply"], { GIT_DIR: join(repo, ".git/worktrees/old") });
  assert.deepEqual(deps(tree("live")), ALL);
});

// macOS has no /proc. The copy under test is told so, and lsof and ps are stand-ins.
function macSweep(repo, { lsof, pids }) {
  const bin = mkdtempSync(join(tmpdir(), "bin-"));
  const copy = join(bin, "sweep.mjs");
  copyImages(bin);
  writeFileSync(copy, readFileSync(script, "utf8").replace("/proc/self/cwd", "/nonexistent"));
  writeFileSync(join(bin, "out"), lsof);
  writeFileSync(join(bin, "lsof"), `#!/bin/sh\ncat ${bin}/out\nexit 1\n`);
  writeFileSync(join(bin, "ps"), `#!/bin/sh\nprintf '${pids.join("\\n")}\\n'\n`);
  for (const name of ["lsof", "ps"]) chmodSync(join(bin, name), 0o755);
  const env = { ...process.env, CI: "", PATH: `${bin}:${process.env.PATH}` };
  return spawnSync(process.execPath, [copy, "--apply"], { cwd: repo, encoding: "utf8", env }).stdout;
}

test("on macOS it trusts lsof only when lsof saw the processes", () => {
  const { repo, tree } = setup("old");
  ageTree(repo, "old");
  assert.match(macSweep(repo, { lsof: `p1\nfcwd\nn${repo}\n`, pids: [1, 2, 3, 4] }), /cannot see/);
  assert.match(macSweep(repo, { lsof: "", pids: [] }), /cannot see/);
  assert.match(macSweep(repo, { lsof: "p1\nfcwd\nncwd info error\n", pids: [1] }), /cannot see/);
  macSweep(repo, { lsof: `p1\nfcwd\nn${tree("old")}/src\np2\nfcwd\nn/\n`, pids: [1, 2] });
  assert.deepEqual(deps(tree("old")), ALL, "a process works in it");
  macSweep(repo, { lsof: "p1\nfcwd\nn/\np2\nfcwd\nn/\n", pids: [1, 2, 3] });
  assert.deepEqual(deps(tree("old")), NONE);
});

test("on macOS it reads folder names lsof escapes", () => {
  const { repo, tree } = setup("ლ");
  ageTree(repo, "ლ");
  macSweep(repo, { lsof: `p1\nfcwd\nn${repo}/.worktrees/\\xe1\\x83\\x9a/src\n`, pids: [1] });
  assert.deepEqual(deps(tree("ლ")), ALL);
});

test("active worktrees are judged once, however many packages they have", () => {
  const { repo, tree } = setup("a", "b", "c");
  for (const name of ["a", "b", "c"]) for (let i = 0; i < 30; i += 1) put(tree(name), `packages/p${i}/node_modules/x`);
  const bin = mkdtempSync(join(tmpdir(), "count-"));
  const real = spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho x >> ${bin}/calls\nexec ${real} "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  sweep(repo, ["--apply"], { PATH: `${bin}:${process.env.PATH}` });
  const calls = readFileSync(join(bin, "calls"), "utf8").trim().split("\n").length;
  assert.ok(calls <= 12, `${calls} git calls`);
});

test("old versions in Bun's store go, and everything still linked stays", () => {
  const { repo } = setup();
  const store = join(repo, "node_modules/.bun");
  const link = (from, name) => {
    mkdirSync(join(repo, from, ".."), { recursive: true });
    symlinkSync(join(store, name), join(repo, from));
  };
  for (const name of ["next@16.5.3+a", "next@16.3.3+b", "@x+dep@1.0.0", "only-old@1.0.0", "ws@8.0.0"]) put(store, `${name}/node_modules/p/i.js`);
  link("node_modules/next", "next@16.5.3+a/node_modules/p");
  link("node_modules/.bun/next@16.5.3+a/node_modules/@x/dep", "@x+dep@1.0.0/node_modules/p");
  link("node_modules/.bun/next@16.3.3+b/node_modules/only-old", "only-old@1.0.0/node_modules/p");
  link("a/b/c/d/e/f/g/node_modules/ws", "ws@8.0.0/node_modules/p");
  sweep(repo);
  assert.ok(existsSync(join(store, "next@16.3.3+b")), "folders from the last hour stay");
  const later = join(mkdtempSync(join(tmpdir(), "later-")), "sweep.mjs");
  copyImages(join(later, ".."));
  writeFileSync(later, readFileSync(script, "utf8").replaceAll("Date.now()", "(Date.now() + 7_200_000)"));
  const tree = join(repo, ".worktrees/linked");
  git(repo, "worktree", "add", "-q", tree);
  symlinkSync(join(repo, "node_modules"), join(tree, "node_modules"));
  spawnSync(process.execPath, [later, "--apply"], { cwd: tree });
  assert.equal(readdirSync(store).length, 5, "a linked node_modules is another checkout's");
  spawnSync(process.execPath, [later, "--apply"], { cwd: repo });
  assert.equal(readdirSync(store).length, 5, "a worktree may need what this checkout does not");
  git(repo, "worktree", "remove", "--force", tree);
  const r = spawnSync(process.execPath, [later, "--apply"], { cwd: repo, encoding: "utf8" });
  assert.match(r.stdout, /deleted 2 old package versions/);
  assert.deepEqual(readdirSync(store).sort(), ["@x+dep@1.0.0", "next@16.5.3+a", "ws@8.0.0"]);
});

/** Runs the sweep against a Docker holding these images and containers; returns what it removed. */
function dockerSweep(repo, { images, containers = [], host = "unix:///var/run/docker.sock", args }) {
  const data = mkdtempSync(join(tmpdir(), "images-"));
  put(data, "image", JSON.stringify(images));
  put(data, "container", JSON.stringify(containers));
  put(data, "removed", "");
  const bin = fakeDocker(`case "$1 $2" in
"context inspect") echo "${host}" ;;
"image ls"|"container ls") echo id ;;
"image inspect"|"container inspect") cat "${data}/$1" ;;
*) echo "$*" >> "${data}/removed" ;;
esac`);
  const output = sweep(repo, args, { PATH: `${bin}:${process.env.PATH}` });
  return { output, removed: readFileSync(join(data, "removed"), "utf8").split("\n").filter(Boolean) };
}
const image = (Id, hours, RepoTags = [], Labels = null) => ({
  Id, RepoTags, Size: 1e9, Config: { Labels },
  Created: new Date(Date.now() - hours * 3_600_000).toISOString(),
});
function commits(repo, count) {
  return Array.from({ length: count }, (_, i) => {
    git(repo, "commit", "-q", "--allow-empty", "-m", `chore: ${i}`);
    return git(repo, "rev-parse", "HEAD");
  });
}

test("old Docker images of this repository's commits go, except the newest of each name", () => {
  const { repo } = setup();
  const [a, b, c, d] = commits(repo, 4);
  git(repo, "branch", "deadbeef");
  const images = [
    image("1", 300, [`app:${a}`]),
    image("2", 200, [`app:${b}`, "app:keep"]),
    image("3", 100, [`app:${c}`]),
    image("4", 90, [`localhost:5000/api:${a}`]),
    image("5", 300, [`used:${a}`]),
    image("6", 90, [`used:${b}`]),
    image("7", 10, [`fresh:${a}`]),
    image("8", 1, [`fresh:${b}`]),
    image("9", 900, ["other:0123456789abcdef0123456789abcdef01234567"]),
    image("10", 80, ["other:latest", "postgres:17"]),
    image("11", 900, ["app:v1", "app:deadbeef"], { "org.opencontainers.image.revision": d }),
  ];
  const containers = [{ Image: "5", Config: { Labels: null } }];
  const list = dockerSweep(repo, { images, containers, args: [] });
  assert.match(list.output, new RegExp(`would delete Docker image app:${a} `));
  assert.doesNotMatch(list.output, /nothing to delete/);
  assert.deepEqual(list.removed, []);
  const { removed } = dockerSweep(repo, { images, containers });
  assert.deepEqual(removed, [`image rm app:${a}`, `image rm app:${b}`]);
});

test("untagged Docker images go only when labelled with a commit of this repository", () => {
  const { repo } = setup();
  const [a] = commits(repo, 1);
  put(repo, "docker-compose.yml", "name: shop\nservices: {}\n");
  const label = { "org.opencontainers.image.revision": a };
  const images = [
    image("ours", 90, [], label),
    image("compose", 90, [], { "com.docker.compose.project": "shop", "org.opencontainers.image.revision": "" }),
    image("foreign", 90, [], { "org.opencontainers.image.revision": "0123456789abcdef0123456789abcdef01234567" }),
    image("unknown", 90),
    image("used", 90, [], label),
    image("fresh", 2, [], label),
    { ...image("pulled", 90, [], label), RepoDigests: ["shop@sha256:1"] },
  ];
  const { removed } = dockerSweep(repo, { images, containers: [{ Image: "used", Config: { Labels: null } }] });
  assert.deepEqual(removed, ["image rm ours"]);
});

test("Docker on another machine, or not running, is left alone without a word", () => {
  const { repo } = setup();
  const [a, b] = commits(repo, 2);
  const images = [image("1", 200, [`app:${a}`]), image("2", 100, [`app:${b}`])];
  assert.deepEqual(dockerSweep(repo, { images, host: "ssh://server" }).removed, []);
  assert.equal(sweep(repo), "sweep: nothing to delete\n");
});

test("without sweep-images.mjs beside it, it still sweeps worktrees", () => {
  const { repo, tree } = setup("old");
  ageTree(repo, "old");
  const alone = join(mkdtempSync(join(tmpdir(), "alone-")), "sweep.mjs");
  copyFileSync(script, alone);
  const r = spawnSync(process.execPath, [alone, "--apply"], { cwd: repo, encoding: "utf8", env: { ...process.env, CI: "" } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(deps(tree("old")), NONE);
});

nodeTest("on Windows it does nothing, and says so when run by hand", { skip: !windows }, () => {
  const { repo, tree } = setup("old");
  ageTree(repo, "old");
  assert.equal(sweep(repo, ["--auto"]), "");
  assert.match(sweep(repo), /does nothing on Windows/);
  assert.deepEqual(deps(tree("old")), ALL);
});
