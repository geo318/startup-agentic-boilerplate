#!/usr/bin/env node
// Makes Git worktrees that run their own code, without a second full copy of the dependencies.
//
//   worktree.mjs add <type>/<task>   check the branch out at .worktrees/<task> and set it up. A new
//                                    branch starts at the remote's {{DEFAULT_BRANCH}} and does not track it
//   worktree.mjs setup               set up the worktree this runs in: one made by Claude Code,
//                                    Codex or plain git, or one the sweep emptied
//   worktree.mjs check               exit 1 when code here would run another checkout's packages
//
// Why the check: a worktree inside the main checkout that has no node_modules, or a link to the
// main one, still runs. Node takes the packages from the main checkout, and with workspaces those
// links lead to the main checkout's own source, so tests here pass or fail on code from there.
//
// Setup copies the ignored files that .worktreeinclude names (Claude Code and the Codex app read
// the same list), then installs. npm and Yarn write every package out again, so where the disk
// can share file blocks (APFS, Btrfs, XFS) the main checkout's node_modules is cloned first and
// the install only corrects it. Bun and pnpm share files between checkouts by themselves.
//
// Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const INSTALL = "{{CMD_INSTALL}}";
const DEFAULT_BRANCH = "{{DEFAULT_BRANCH}}";
const INCLUDE = ".worktreeinclude";
const FETCH_LIMIT = 60_000;
// Installs that write a full copy of every package and keep what is already there. `npm ci` is not
// one: it deletes node_modules first.
const WRITES_COPIES = /^(?:npm (?:i|install)|yarn)\b/;
// Ignored folders that are never copied: an install or a build makes them, or they are worktrees.
const REBUILT = new Set(
  "node_modules .venv .next .turbo .expo Pods dist build coverage .worktrees worktrees".split(" "),
);
// Caches inside node_modules that belong to the checkout they were written in.
const CACHES = [".cache", ".vite"];
// Missing packages named in a message. With nothing installed it is all of them.
const SHOWN = 3;

function fail(message) {
  console.error(`worktree: ${message}`);
  process.exit(1);
}

/** Output of a git command, or null when it fails. `rest` holds arguments that may have spaces. */
function git(cwd, command, rest = [], options = {}) {
  const result = spawnSync("git", ["-C", cwd, ...command.split(" "), ...rest], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function names(output) {
  return (output ?? "").split("\0").filter(Boolean);
}

/** Every checkout of the repository, the main one first. */
function checkouts(cwd) {
  return (git(cwd, "worktree list --porcelain") ?? "")
    .split("\n\n")
    .map((block) => block.split("\n"))
    .filter((lines) => !lines.includes("bare"))
    .map(([first]) => first.slice("worktree ".length))
    .filter((path) => existsSync(path))
    .map((path) => realpathSync.native(path));
}

/** The checkout a path is in: the innermost one, since worktrees sit inside the main checkout. */
function owner(path, all) {
  return all
    .filter((root) => path === root || path.startsWith(root + sep))
    .sort((a, b) => b.length - a.length)[0];
}

/** Folders that have dependencies of their own: the root and each package. */
function packageFolders(root) {
  const manifests = [":(glob)**/package.json", ":(glob)**/pyproject.toml"];
  const listed = names(git(root, "ls-files -z --", manifests));
  return [...new Set([".", ...listed.map((path) => dirname(path))])];
}

function stats(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function isLink(path) {
  return stats(path)?.isSymbolicLink() === true;
}

function realPath(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** Packages that are links, `@scope/name` included. */
function linkedPackages(folder) {
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink()) {
      return [path];
    }
    return entry.isDirectory() && entry.name.startsWith("@") ? linkedPackages(path) : [];
  });
}

/** The folder a Python environment was made in. A copied one still runs the original. */
function environmentHome(venv) {
  try {
    const script = readFileSync(join(venv, "bin", "activate"), "utf8");
    return /VIRTUAL_ENV=["']?(\/[^"'\n]+)/.exec(script)?.[1] ?? venv;
  } catch {
    return venv;
  }
}

/** Whether a path is in a checkout of this repository other than `root`. */
function isElsewhere(path, root, all) {
  return ![undefined, root].includes(owner(path, all));
}

/** Dependency folders that are links into another checkout, or to nothing. */
function linkedFolders(root, all) {
  return packageFolders(root)
    .flatMap((folder) => ["node_modules", ".venv"].map((name) => join(root, folder, name)))
    .filter((path) => isLink(path) && isElsewhere(realPath(path) ?? all[0], root, all));
}

/** The packages a folder's package.json says it needs. */
function dependencies(folder) {
  try {
    const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
  } catch {
    return [];
  }
}

/** Where Node finds a package: in `node_modules` of this folder or of the nearest one above it. */
function installedAt(folder, name) {
  const path = join(folder, "node_modules", name);
  if (existsSync(path)) {
    return path;
  }
  return dirname(folder) === folder ? null : installedAt(dirname(folder), name);
}

/** Needed packages that Node takes from another checkout, since a worktree is inside the main one. */
function borrowed(root, all) {
  const found = packageFolders(root)
    .map((folder) => join(root, folder))
    .flatMap((folder) => dependencies(folder).map((name) => [name, installedAt(folder, name)]))
    .filter(([, path]) => path !== null && isElsewhere(path, root, all));
  const lines = [...new Map(found)].map(([name, path]) => `${name} is not installed here: ${path}`);
  const more = lines.length - SHOWN;
  return more > 0 ? [...lines.slice(0, SHOWN), `and ${more} more packages`] : lines;
}

/** What would make code in this checkout run another checkout's files. */
function problems(root, all) {
  const found = linkedFolders(root, all).map(
    (path) => `${path} is a link to ${realPath(path) ?? "a missing folder"}`,
  );
  for (const folder of packageFolders(root)) {
    const modules = join(root, folder, "node_modules");
    for (const path of isLink(modules) ? [] : linkedPackages(modules)) {
      const target = realPath(path);
      if (target !== null && isElsewhere(target, root, all)) {
        found.push(`${path} is the package in ${target}`);
      }
    }
    const venv = join(root, folder, ".venv");
    const home = isLink(venv) ? venv : environmentHome(venv);
    if (isElsewhere(home, root, all)) {
      found.push(`${venv} was copied from ${home}: delete it and sync again`);
    }
  }
  return [...found, ...borrowed(root, all)];
}

function check(root, all) {
  const found = problems(root, all);
  if (found.length > 0) {
    fail(
      [
        "code here would run another checkout's files, so its test results prove nothing:",
        ...found.map((line) => `  ${line}`),
        "To fix: {{RUNTIME}} scripts/git/worktree.mjs setup",
      ].join("\n"),
    );
  }
  console.log("worktree: runs its own code");
}

/** Installing through a link writes into the folder it leads to; `npm ci` empties that folder. */
function removeLinks(root, all) {
  for (const path of linkedFolders(root, all)) {
    unlinkSync(path);
    console.log(`worktree: removed the link ${path}`);
  }
}

/** Copies the ignored files .worktreeinclude names, such as .env. Never overwrites one. */
function copyIncluded(main, root) {
  const list = [root, main].map((path) => join(path, INCLUDE)).find((path) => existsSync(path));
  if (list === undefined) {
    return;
  }
  const find = "ls-files --others --ignored -z";
  // With --directory a wholly ignored folder is one entry, so this does not walk node_modules.
  const ignored = names(git(main, `${find} --exclude-standard --directory`))
    .filter((path) => !REBUILT.has(basename(path)))
    .map((path) => `:(literal)${path}`);
  const wanted =
    ignored.length === 0
      ? []
      : names(git(main, find, [`--exclude-from=${list}`, "--", ...ignored]));
  for (const path of wanted) {
    const to = join(root, path);
    // A file this branch does not ignore could end up in a commit.
    const isSafe = !stats(to) && git(root, "check-ignore -q --", [path]) !== null;
    if (isSafe && stats(join(main, path))?.isFile()) {
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(main, path), to);
      console.log(`worktree: copied ${path}`);
    }
  }
}

/** Whether a copy between these folders can share its blocks instead of using disk space. */
function sharesBlocks(from, to) {
  // Node cannot answer this on macOS: the forced clone below always fails there (ENOSYS). `cp -c`
  // clones on APFS, the disk format of current Macs, and falls back to a normal copy on others.
  if (process.platform === "darwin") {
    return true;
  }
  const probe = join(to, ".worktree-probe");
  try {
    copyFileSync(join(from, "package.json"), probe, constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { force: true });
  }
}

function cloneFolder(from, to) {
  // On macOS by full path: Homebrew's GNU cp has no -c.
  const [command, ...flags] =
    process.platform === "darwin" ? ["/bin/cp", "-Rpc"] : ["cp", "-a", "--reflink=always"];
  return spawnSync(command, [...flags, from, to], { stdio: "ignore" }).status === 0;
}

/** Gives npm and Yarn a node_modules to start from. Whatever cannot be cloned gets installed. */
function cloneModules(main, root) {
  if (!WRITES_COPIES.test(INSTALL)) {
    return;
  }
  if (!sharesBlocks(main, root)) {
    console.log("worktree: this disk cannot clone files, so the install writes a full copy");
    return;
  }
  for (const folder of packageFolders(root)) {
    const from = join(main, folder, "node_modules");
    const to = join(root, folder, "node_modules");
    if (!stats(from)?.isDirectory() || stats(to)) {
      continue;
    }
    const isCloned = cloneFolder(from, to);
    for (const path of isCloned ? CACHES.map((name) => join(to, name)) : [to]) {
      rmSync(path, { recursive: true, force: true });
    }
    console.log(`worktree: ${isCloned ? "cloned" : "could not clone"} ${from}`);
  }
}

function install(root) {
  if (INSTALL === "") {
    return;
  }
  console.log(`$ ${INSTALL}`);
  if (spawnSync(INSTALL, { cwd: root, shell: true, stdio: "inherit" }).status !== 0) {
    fail(`\`${INSTALL}\` failed in ${root}`);
  }
}

function setup(root, all) {
  removeLinks(root, all);
  if (root !== all[0]) {
    copyIncluded(all[0], root);
    cloneModules(all[0], root);
  }
  install(root);
  check(root, all);
}

function hasRef(cwd, ref) {
  return git(cwd, "show-ref --verify --quiet", [ref]) !== null;
}

/** Arguments of `git worktree add` for a branch: the existing one, or a new one. */
function checkoutArguments(main, branch, path) {
  if (hasRef(main, `refs/heads/${branch}`)) {
    return [path, branch];
  }
  if (hasRef(main, `refs/remotes/origin/${branch}`)) {
    return ["--track", "-b", branch, path, `origin/${branch}`];
  }
  // --no-track: tracking the default branch makes `git push` suggest pushing to it.
  const starts = [`refs/remotes/origin/${DEFAULT_BRANCH}`, `refs/heads/${DEFAULT_BRANCH}`];
  const start = starts.find((ref) => hasRef(main, ref)) ?? "HEAD";
  return ["--no-track", "-b", branch, path, start];
}

function add(branch, [main]) {
  const conventions = join(dirname(fileURLToPath(import.meta.url)), "conventions.mjs");
  const named = existsSync(conventions)
    ? spawnSync(process.execPath, [conventions, "branch", branch], { stdio: "inherit" }).status
    : 0;
  if (named !== 0) {
    process.exit(1);
  }
  const path = join(main, ".worktrees", basename(branch));
  if (stats(path)) {
    fail(`${path} exists. Work in it after running setup there, or pick another name`);
  }
  if (git(main, "check-ignore -q --", [path]) === null) {
    fail("add `.worktrees/` to .gitignore first, or the main checkout would commit it");
  }
  if (git(main, "remote get-url origin") !== null) {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    if (git(main, "fetch --quiet origin", [], { env, timeout: FETCH_LIMIT }) === null) {
      console.warn("worktree: could not fetch, so this starts from the last fetched commit");
    }
  }
  const args = ["-C", main, "worktree", "add", ...checkoutArguments(main, branch, path)];
  if (spawnSync("git", args, { stdio: "inherit" }).status !== 0) {
    process.exit(1);
  }
  setup(realpathSync.native(path), checkouts(main));
  console.log(`worktree: ready, cd ${path}`);
}

function run([command, ...args]) {
  const root = realPath(git(process.cwd(), "rev-parse --show-toplevel") ?? "");
  if (root === null) {
    fail("not inside a Git checkout");
  }
  const all = checkouts(root);
  if (command === "add" && args.length === 1) {
    add(args[0], all);
  } else if (command === "setup" && args.length === 0) {
    setup(root, all);
  } else if (command === "check" && args.length === 0) {
    check(root, all);
  } else {
    fail("usage: worktree.mjs <add <type>/<task> | setup | check>");
  }
}

run(process.argv.slice(2));
