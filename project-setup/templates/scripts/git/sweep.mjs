#!/usr/bin/env node
// Keeps idle Git worktrees from holding on to disk space. Each worktree installs its own
// dependencies and build output; this deletes those from worktrees nobody is using.
//
//   sweep.mjs            list what would be deleted, with sizes; deletes nothing
//   sweep.mjs --apply    delete it
//   sweep.mjs --auto     the same in the background, logged to <git dir>/sweep.log; run from
//                        package.json "prepare", so making a new worktree cleans the old ones
//   --idle-hours <n>     how long a worktree must be untouched (default 24)
//
// It also deletes old package versions that Bun leaves in `node_modules/.bun` of the checkout it
// runs in: Bun adds a folder for each new version and never removes one nothing links to.
//
// And it deletes this repository's leftover Docker images: see sweep-images.mjs.
//
// Never touches source, .env files, branches, commits or uncommitted work, and never removes a
// worktree. Skips the worktree it runs in, locked ones, and any with a process working inside. In
// the primary checkout only `.next` goes, after 72 idle hours. If it cannot tell which processes
// are running, it deletes nothing. It cannot see work that leaves no trace in Git, such as edits
// inside a submodule that already had changes; `git worktree lock` keeps such a worktree out.
//
// To get the directories back: install (node_modules), sync the Python project (.venv), build or
// start the app (.next), or run the native prebuild (Pods).
//
// For macOS and Linux; on Windows it does nothing. Runs under both Node and Bun; no dependencies. Turborepo's cache is limited in turbo.json.

import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// A project that took only this file must still install.
const dockerImages = await import("./sweep-images.mjs").catch(() => null);

const REBUILDABLE = new Set(["node_modules", ".venv", ".next", ".turbo", "Pods"]);
const PRIMARY_IDLE_HOURS = 72;
const MAX_DEPTH = 5;
const BATCH = 200;
const HOUR = 3_600_000;

const args = process.argv.slice(2);
const auto = args.includes("--auto");
const apply = auto || args.includes("--apply");
const inBackground = args.includes("--log");
const idleFlag = args.indexOf("--idle-hours");
const idleHours = idleFlag === -1 ? 24 : Number(args[idleFlag + 1]);
if (!Number.isFinite(idleHours) || idleHours < 1) {
  console.error("sweep: --idle-hours needs a number of at least 1");
  process.exit(1);
}

// An install started from a Git hook inherits these, and they would override `git -C`.
const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_COMMON_DIR, ...environment } = process.env;

function git(cwd, ...rest) {
  // GIT_OPTIONAL_LOCKS=0: a plain `git status` rewrites the index, which would look like activity.
  const result = spawnSync("git", ["-C", cwd, ...rest], {
    encoding: "utf8",
    env: { ...environment, GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 64 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : null;
}

function mtime(path) {
  try {
    return lstatSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function subdirectories(path) {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    return [];
  }
}

/** Working directories of running processes, or null when they cannot be read. */
function processDirectories() {
  if (existsSync("/proc/self/cwd")) {
    return readdirSync("/proc").flatMap((pid) => {
      try {
        return [readlinkSync(`/proc/${pid}/cwd`)];
      } catch {
        return [];
      }
    });
  }
  return fromLsof();
}

/** macOS. Null unless lsof saw most of the user's processes: a sandbox can hide them. */
function fromLsof() {
  const env = { ...environment, LC_ALL: "en_US.UTF-8" };
  const options = { encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024 };
  const lines = (command, ...rest) =>
    (spawnSync(command, rest, options).stdout ?? "").split("\n").filter((line) => line.trim());
  const expected = lines("ps", "-xo", "pid=").length;
  const found = lines("lsof", "-w", "-d", "cwd", "-Fn")
    .filter((line) => line.startsWith("n/"))
    .map((line) => decodeLsof(line.slice(1)));
  return expected === 0 || found.length < expected / 2 ? null : found;
}

/** lsof writes bytes it cannot print as \xNN. */
function decodeLsof(path) {
  const encoded = encodeURI(path).replace(/%5Cx([0-9a-f]{2})/gi, "%$1");
  try {
    return decodeURI(encoded);
  } catch {
    return path;
  }
}

function inside(path, parent) {
  return path === parent || path.startsWith(parent + sep);
}

/** Rebuildable directories under a checkout. Symlinks are not followed. */
function findRebuildable(names, path, maxDepth = MAX_DEPTH) {
  return subdirectories(path).flatMap((entry) => {
    const child = join(path, entry.name);
    if (names.has(entry.name)) {
      return [child];
    }
    // A nested checkout, such as .worktrees/<task>, is judged on its own.
    if (entry.name === ".git" || maxDepth === 0 || existsSync(join(child, ".git"))) {
      return [];
    }
    return findRebuildable(names, child, maxDepth - 1);
  });
}

function newest(times) {
  return times.reduce((latest, time) => Math.max(latest, time), 0);
}

function newestIn(path, depth) {
  const inside = depth > 0 ? subdirectories(path) : [];
  return newest([
    mtime(path),
    ...inside.map((entry) => newestIn(join(path, entry.name), depth - 1)),
  ]);
}

/** The last sign of work in a linked worktree: Git, changed and root .env files, installs, builds. */
function lastActivity(root) {
  const gitDir = git(root, "rev-parse", "--absolute-git-dir")?.trim();
  const status = git(root, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all");
  if (!gitDir || status === null) {
    return Number.POSITIVE_INFINITY;
  }
  const changed = status
    .split("\0")
    .filter(Boolean)
    .map((line) => line.slice(3));
  const environmentFiles = readdirSync(root).filter((name) => name.startsWith(".env"));
  return newest([
    newest(["HEAD", "index", "logs/HEAD"].map((name) => mtime(join(gitDir, name)))),
    newest(changed.concat(environmentFiles).map((name) => mtime(join(root, name)))),
    newest(
      findRebuildable(REBUILDABLE, root).map((path) =>
        newestIn(path, path.endsWith(".next") ? 3 : 0),
      ),
    ),
  ]);
}

const isIgnored = (root, path) => git(root, "check-ignore", "-q", path) !== null;

function isDisposable(root, path) {
  // Inside other build output (`.open-next`, `cdk.out`) it is part of a bundle, and CDK uploads a
  // bundle it already has as it is. Only Pods has an ignored parent of its own: Expo's `ios`.
  const inBuildOutput = !path.endsWith(`${sep}Pods`) && isIgnored(root, resolve(path, ".."));
  return isIgnored(root, path) && !inBuildOutput && git(root, "ls-files", "--", path) === "";
}

function worktrees(cwd) {
  const listed = git(cwd, "worktree", "list", "--porcelain") ?? "";
  return listed
    .split("\n\n")
    .filter(Boolean)
    .map((block, index) => {
      const lines = block.split("\n");
      return {
        path: lines[0].slice("worktree ".length),
        primary: index === 0,
        locked: lines.some((line) => line === "locked" || line.startsWith("locked ")),
      };
    });
}

function size(path) {
  const kilobytes = Number.parseInt(
    spawnSync("du", ["-sk", path], { encoding: "utf8" }).stdout,
    10,
  );
  return Number.isNaN(kilobytes) ? "size unknown" : `${Math.round(kilobytes / 1024)} MB`;
}

function idleFor(time, hours) {
  return Date.now() - time > hours * HOUR;
}

function rootOf(tree) {
  return existsSync(tree.path) ? realpathSync.native(tree.path) : null;
}

function links(path) {
  try {
    return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
      const child = join(path, entry.name);
      if (entry.isSymbolicLink()) {
        return [child];
      }
      return entry.isDirectory() && entry.name.startsWith("@") ? links(child) : [];
    });
  } catch {
    return [];
  }
}

/** The package folder in Bun's store that a link leads to, or null. */
function storeFolder(store, link) {
  const target = resolve(link, "..", readlinkSync(link));
  return inside(target, store) ? target.slice(store.length + 1).split(sep)[0] : null;
}

/** Whether another worktree links to this checkout's node_modules: its needs are not seen here. */
function isShared(root) {
  const modules = join(root, "node_modules");
  return worktrees(root).some(({ path }) => {
    const other = join(path, "node_modules");
    return (
      existsSync(other) &&
      realpathSync.native(path) !== root &&
      realpathSync.native(other) === modules
    );
  });
}

/** Package folders in `node_modules/.bun` that no installed package links to any more. */
function unlinkedPackages(root) {
  const store = join(root, "node_modules", ".bun");
  // A linked node_modules belongs to another checkout, whose own links are not seen from here.
  if (!existsSync(store) || realpathSync.native(store) !== store || isShared(root)) {
    return [];
  }
  const installs = findRebuildable(new Set(["node_modules"]), root, Number.POSITIVE_INFINITY);
  const pending = [...installs, join(store, "node_modules")].flatMap(links);
  const linked = new Set(["node_modules"]);
  while (pending.length > 0) {
    const name = storeFolder(store, pending.pop());
    if (name && !linked.has(name)) {
      linked.add(name);
      pending.push(...links(join(store, name, "node_modules")));
    }
  }
  // With nothing linked this is not a layout it understands. A new folder may belong to an install
  // that has not linked it yet.
  return linked.size === 1
    ? []
    : subdirectories(store)
        .filter(({ name }) => name.includes("@") && !linked.has(name))
        .map(({ name }) => join(store, name))
        .filter((path) => Date.now() - lstatSync(path).ctimeMs > HOUR);
}

/** Whether nobody is using a linked worktree. */
function isIdle(root, running) {
  return !running.some((cwd) => inside(cwd, root)) && idleFor(lastActivity(root), idleHours);
}

/** Whether nobody is using a `.next` in the primary checkout. */
function isIdleBuild(path, running) {
  const app = resolve(path, "..");
  return !running.some((cwd) => inside(cwd, app)) && idleFor(newestIn(path, 3), PRIMARY_IDLE_HOURS);
}

/** Directories that can go from one checkout. */
function candidates(tree, current, running) {
  const root = rootOf(tree);
  if (root === null || tree.locked) {
    return [];
  }
  if (tree.primary) {
    return findRebuildable(new Set([".next"]), root)
      .filter((path) => isIdleBuild(path, running) && isDisposable(root, path))
      .map((path) => ({ path, stillIdle: (now) => isIdleBuild(path, now) }));
  }
  if (root === current || !isIdle(root, running)) {
    return [];
  }
  const stillIdle = (now) =>
    worktrees(current).some((one) => rootOf(one) === root && !one.locked) && isIdle(root, now);
  return findRebuildable(REBUILDABLE, root)
    .filter((path) => isDisposable(root, path))
    .map((path) => ({ path, stillIdle }));
}

/** Asked right before each deletion: work may have resumed while the last one ran. */
function isStillFree({ stillIdle }) {
  const running = processDirectories();
  return running !== null && stillIdle(running);
}

/** Deletes one directory and says what happened. */
function remove(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 2 });
    return `deleted ${path}`;
  } catch (error) {
    process.exitCode = 1;
    return `failed ${path}: ${error.message}`;
  }
}

/** Where a background run writes, since nobody sees its output. */
function logTo(common) {
  return (line) =>
    appendFileSync(join(common, "sweep.log"), `${new Date().toISOString()} ${line}\n`);
}

/** Runs this script again without waiting for it: an install should not wait for the deleting. */
function startInBackground(current) {
  const again = [fileURLToPath(import.meta.url), "--apply", "--log"];
  const child = spawn(process.execPath, [...again, "--idle-hours", String(idleHours)], {
    cwd: current,
    detached: true,
    stdio: "ignore",
  });
  // A sweep that cannot start must not fail the install.
  child.on("error", () => undefined);
  child.unref();
}

function sweepPackages(current, report) {
  const store = join(current, "node_modules", ".bun");
  const first = unlinkedPackages(current);
  if (first.length === 0) {
    return;
  }
  if (!apply) {
    report(`would delete ${first.length} old package versions in ${store}`);
    return;
  }
  const failed = [];
  let deleted = 0;
  // Looked up again for every batch: another install may link an old version while this runs.
  for (let batch = first.slice(0, BATCH); batch.length > 0; ) {
    const lines = batch.map(remove);
    failed.push(...batch.filter((_, index) => lines[index].startsWith("failed")));
    deleted += lines.filter((line) => line.startsWith("deleted")).length;
    batch = unlinkedPackages(current)
      .filter((path) => !failed.includes(path))
      .slice(0, BATCH);
  }
  const rest = failed.length > 0 ? `; ${failed.length} could not be deleted` : "";
  report(`deleted ${deleted} old package versions in ${store}${rest}`);
}

function sweepImages(current, report) {
  if (dockerImages === null) {
    return;
  }
  const repository = { git: (...rest) => git(current, ...rest), environment };
  for (const { reference, megabytes, time } of dockerImages.leftoverImages(repository)) {
    const label = `Docker image ${reference} (up to ${megabytes} MB)`;
    if (!idleFor(time, idleHours)) {
      continue;
    }
    if (!apply) {
      report(`would delete ${label}`);
    } else {
      const removed = dockerImages.removeImage(reference, environment);
      report(`${removed ? "deleted" : "Docker kept"} ${label}`);
    }
  }
}

function sweep(current, log) {
  let reported = false;
  const report = (line) => {
    reported = true;
    log(line);
  };
  sweepPackages(current, report);
  sweepWorktrees(current, report);
  // Last, so a slow or broken Docker holds up nothing else.
  sweepImages(current, report);
  if (!reported && !inBackground) {
    log("sweep: nothing to delete");
  }
}

function sweepWorktrees(current, report) {
  const running = processDirectories();
  if (running === null) {
    report("cannot see the running processes, so nothing is deleted");
    return;
  }
  const found = worktrees(current).flatMap((tree) => candidates(tree, current, running));
  for (const candidate of found) {
    const { path } = candidate;
    if (!apply) {
      report(`would delete ${path} (${size(path)})`);
    } else if (isStillFree(candidate)) {
      report(remove(path));
    }
  }
}

/** Several installs at once need one sweep. A lock older than an hour was left by a crash. */
function sweepOnce(current, common) {
  const lock = join(common, "sweep.lock");
  if (Date.now() - mtime(lock) < HOUR) {
    return;
  }
  const report = logTo(common);
  writeFileSync(lock, "");
  try {
    sweep(current, report);
  } catch (error) {
    report(`stopped: ${error.message}`);
  } finally {
    rmSync(lock, { force: true });
  }
}

function run(current) {
  const common = git(current, "rev-parse", "--path-format=absolute", "--git-common-dir")?.trim();
  if (auto) {
    startInBackground(current);
  } else if (inBackground && common) {
    sweepOnce(current, common);
  } else {
    sweep(current, console.log);
  }
}

function main() {
  if (process.platform === "win32") {
    if (!auto) {
      console.log("sweep: does nothing on Windows");
    }
    return;
  }
  // Build machines start clean, and have no old worktrees.
  if (auto && (process.env.CI || process.env.VERCEL)) {
    return;
  }
  const checkout = git(process.cwd(), "rev-parse", "--show-toplevel")?.trim();
  if (checkout) {
    run(realpathSync.native(checkout));
  }
}

try {
  main();
} catch (error) {
  // Freeing disk space is never a reason to fail an install.
  console.error(`sweep: ${error.message}`);
  process.exitCode = auto ? 0 : 1;
}
