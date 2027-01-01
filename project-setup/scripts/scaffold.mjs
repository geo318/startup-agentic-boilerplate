#!/usr/bin/env node
// Renders ../templates into a target project from an answers file.
//
//   node scaffold.mjs --answers <answers.json> [--target <dir>] [--force] [--dry-run] [--sync]
//                     [--init] [--from <version|dir>] [--skip <path|piece>]… [--unskip <path|piece>]…
//
// Template syntax (deliberately tiny, no dependencies):
//   {{VAR}}                         value from answers.vars (UPPER_SNAKE only, so
//                                   GitHub's `${{ github.x }}` passes through untouched)
//   {{#if FLAG}}…{{else}}…{{/if}}   answers.flags[FLAG] === true
//   {{#unless FLAG}}…{{/unless}}    the inverse
//   {{#each APPS}}…{{/each}}        once per answers.apps entry, with its keys as vars
//   <!-- FILL: … -->                left in place for the agent to write by hand
//
// A path segment `__APP_DIR__` renders once per app. Existing files are never
// overwritten without --force; skipped paths are reported so they can be merged.
//
// Every write records sha256(rendered content) in docs/archive/project-setup.lock.json. --sync
// uses it to bring a set-up project up to date with the current templates:
//   file missing                       → created
//   file unchanged since it was written → updated to the new render
//   template unchanged since then       → left alone (the project's edits win)
//   both changed                        → three-way merge against the render the project last took:
//                                         a clean merge is written in place, a conflict is staged
//                                         (with conflict markers) at .project-setup/sync/<path>
//   both changed and no base found      → new render staged at .project-setup/sync/<path> to merge
//
// The merge base is the render the lock's hash names. It is looked for in the project's git
// history first (a committed copy with that hash), then rendered from the package version the
// lock records (`npm pack`, cached in the temp dir; `--from <dir>` points at a local copy).
//
// answers.skip lists paths, folders or named pieces (manifest.pieces) the project keeps as its
// own: sync never creates, updates or stages them. `--skip`/`--unskip` edit that list.
//
// --init is for a repository that has the setup only in part, by hand, or from long ago: it
// writes a draft answers file (from detect.mjs) when there is none and a lock baseline, and
// changes no other file. With `--from <version>` (the version the project was last brought to by
// hand) every file is recorded as that version's render, so the next sync merges three-way
// instead of staging every file the project changed.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { count } from "./usage-count.mjs";
import { sections } from "./update-notes.mjs";

const skillDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const templatesDir = join(skillDir, "templates");
const manifest = JSON.parse(readFileSync(join(templatesDir, "manifest.json"), "utf8"));

function parseArgs(argv) {
  const args = {
    target: process.cwd(),
    force: false,
    dryRun: false,
    sync: false,
    init: false,
    from: undefined,
    skip: [],
    unskip: [],
    noCount: false,
    answers: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--answers") {
      args.answers = argv[++index];
    } else if (arg === "--target") {
      args.target = argv[++index];
    } else if (arg === "--force") {
      args.force = true;
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--sync") {
      args.sync = true;
    } else if (arg === "--init") {
      args.init = true;
    } else if (arg === "--from" || arg === "--skip" || arg === "--unskip") {
      const value = argv[++index];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      if (arg === "--from") args.from = value;
      else args[arg.slice(2)].push(value);
    } else if (arg === "--no-count") {
      args.noCount = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!args.answers && !args.init) {
    throw new Error(
      "usage: scaffold.mjs --answers <file> [--target <dir>] [--force] [--dry-run] [--sync] [--init] [--from <version|dir>] [--skip <path>] [--unskip <path>] [--no-count]",
    );
  }
  if ((args.sync || args.init) && args.force) {
    throw new Error("--sync and --init exclude --force: they never overwrite local edits");
  }
  if (args.sync && args.init) {
    throw new Error("--init records a baseline; run --sync after it");
  }
  return args;
}

function loadAnswers(path) {
  return loadAnswersFrom(JSON.parse(readFileSync(path, "utf8")));
}

function loadAnswersFrom(raw) {
  const vars = raw.vars ?? {};
  const flags = raw.flags ?? {};
  const apps = Array.isArray(raw.apps) ? raw.apps : [];
  const skip = raw.skip ?? [];
  if (!Array.isArray(skip) || skip.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
    throw new Error("skip must be a list of paths, folders or piece names");
  }
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value !== "string") {
      throw new Error(`vars.${key} must be a string`);
    }
  }
  for (const [key, value] of Object.entries(flags)) {
    if (typeof value !== "boolean") {
      throw new Error(`flags.${key} must be a boolean`);
    }
  }
  for (const [key, value] of Object.entries(vars)) {
    const unsafe = UNSAFE_VALUE_CHARACTERS.find((character) => value.includes(character));
    if (unsafe && (key.startsWith("CMD_") || STRUCTURED_VARS.has(key))) {
      throw new Error(
        `vars.${key} contains ${JSON.stringify(unsafe)}; it is written into JSON and YAML. Wrap the command in a package script and use that instead.`,
      );
    }
  }
  for (const app of apps) {
    const dir = app.APP_DIR;
    const segments = typeof dir === "string" ? dir.split("/") : [];
    const unsafe = segments.some((segment) => segment === "" || segment === "." || segment === "..");
    if (typeof dir !== "string" || dir.startsWith("/") || unsafe) {
      throw new Error(`apps[].APP_DIR must be a relative sub-directory like "apps/web" (got ${JSON.stringify(dir)})`);
    }
  }
  return { raw, vars, flags, apps, skip };
}

// Values rendered into .claude/settings.json, workflow YAML, and JS string literals. The
// templates quote them, so only characters that break a double-quoted string are refused.
// AUTH_PACKAGE_PATTERNS is deliberately absent: its value is YAML list content with quotes.
const STRUCTURED_VARS = new Set(["RUNTIME", "DEFAULT_BRANCH"]);
const UNSAFE_VALUE_CHARACTERS = ['"', "\\", "\n", "\r"];
const LEFTOVER_BLOCK_TAG = /\{\{(?:[#/](?:if|unless|each)\b[^}]*|else)\}\}/;

const OWN_LINE_TAG =
  /^[ \t]*(\{\{(?:#if [!A-Z0-9_]+|#unless [A-Z0-9_]+|#each [A-Z0-9_]+|\/if|\/unless|\/each|else)\}\})[ \t]*\r?\n/gm;
const EACH_BLOCK = /\{\{#each ([A-Z0-9_]+)\}\}([\s\S]*?)\{\{\/each\}\}/g;
const INNERMOST_CONDITIONAL = /\{\{#(if|unless) ([A-Z0-9_]+)\}\}((?:(?!\{\{#(?:if|unless) )[\s\S])*?)\{\{\/\1\}\}/;
const VARIABLE = /\{\{([A-Z][A-Z0-9_]*)\}\}/g;

function render(text, context, missing) {
  let output = text.replace(OWN_LINE_TAG, "$1");

  output = output.replace(EACH_BLOCK, (_, listName, body) => {
    if (listName !== "APPS") {
      missing.add(`#each ${listName}`);
      return "";
    }
    return context.apps
      .map((app) => render(body, { ...context, vars: { ...context.vars, ...appVars(app) } }, missing))
      .join("");
  });

  for (;;) {
    const match = INNERMOST_CONDITIONAL.exec(output);
    if (!match) {
      break;
    }
    const [whole, kind, flag, body] = match;
    const [whenTrue, whenFalse = ""] = body.split("{{else}}");
    const enabled = context.flags[flag] === true;
    const keep = (kind === "if") === enabled ? whenTrue : whenFalse;
    output = output.slice(0, match.index) + keep + output.slice(match.index + whole.length);
  }

  return output.replace(VARIABLE, (whole, name) => {
    const value = context.vars[name];
    if (value === undefined) {
      missing.add(name);
      return whole;
    }
    return value;
  });
}

function flagHolds(expression, flags) {
  if (expression.startsWith("!")) {
    return flags[expression.slice(1)] !== true;
  }
  return flags[expression] === true;
}

function included(relPath, flags, manifest) {
  if (relPath.startsWith("lean/")) return flags.LEAN === true;
  if (flags.LEAN === true && relPath === ".fallowrc.json") return false;
  if (
    flags.LEAN === true &&
    relPath.endsWith(".md") &&
    ![
      "CLAUDE.md",
      "REVIEW.md",
      ".agents/skills/remember/SKILL.md",
      ".agents/skills/strict-tests/SKILL.md",
      ".agents/skills/sweep/SKILL.md",
      ".agents/skills/worktree/SKILL.md",
      ".github/pull_request_template.md",
      "docs/archive/product-brief.md",
    ].includes(relPath) &&
    !relPath.startsWith(".agents/skills/design-taste/") &&
    !relPath.startsWith(".agents/skills/page-load/") &&
    !relPath.startsWith(".agents/skills/skeleton/") &&
    !relPath.startsWith(".agents/skills/navigation/") &&
    !relPath.startsWith(".agents/skills/scorecard/") &&
    !relPath.startsWith(".agents/skills/regex-builder/")
  )
    return false;
  return manifest.when.every(
    (rule) => !(relPath === rule.path || relPath.startsWith(`${rule.path}/`)) || flagHolds(rule.flag, flags),
  );
}

function outputPath(relPath, manifest) {
  relPath = relPath.replace(/^lean\//, "");
  const name = basename(relPath);
  const renamed = manifest.rename[name];
  return renamed ? join(dirname(relPath), renamed) : relPath;
}

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

// APP_ROOT_REL lets a per-app file link back to the repository root ("apps/web" → "../../").
function appVars(app) {
  const depth = app.APP_DIR.split("/").filter((segment) => segment.length > 0).length;
  return { ...app, APP_ROOT_REL: "../".repeat(depth) };
}

function isExecutable(relPath, manifest) {
  return manifest.executable.some((prefix) => relPath.startsWith(prefix));
}

function linkClaudeSkills(target, dryRun, report) {
  const skillsDir = join(target, ".agents", "skills");
  if (!existsSync(skillsDir)) {
    return;
  }
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const link = join(target, ".claude", "skills", entry.name);
    const exists = existsSync(link) || lstatSafe(link);
    if (exists) {
      continue;
    }
    if (!dryRun) {
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(join("..", "..", ".agents", "skills", entry.name), link);
    }
    report.linked.push(relative(target, link));
  }
}

// The catalog is generated by the project's own script. An existing index (e.g. a hand-written
// one in an adopted repo) is left alone and reported instead.
function generateSkillsIndex(target, report) {
  const script = join(target, "scripts", "skills", "index.mjs");
  const index = join(target, ".agents", "skills-index.md");
  if (!existsSync(script)) {
    return;
  }
  if (existsSync(index)) {
    report.skipped.push(`${relative(target, index)} (regenerate with scripts/skills/index.mjs)`);
    return;
  }
  const result = spawnSync(process.execPath, [script, "--root", target], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`skills index generation failed: ${(result.stderr || result.stdout).trim()}`);
  }
  report.created.push(relative(target, index));
}

const LOCK_PATH = join("docs", "archive", "project-setup.lock.json");
const SYNC_DIR = join(".project-setup", "sync");

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

// Lock = { "$meta": { generator, templatesHash, version? }, "<path>": sha256(rendered), … }. $meta
// records which template set wrote the files (no timestamps, so renders stay reproducible).
// `version` is the package's, when the skill runs from the package: the update pull request
// reads it to show the changelog since then. A copied skill folder has none.
function readLock(target) {
  const path = join(target, LOCK_PATH);
  const { $meta, ...files } = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  lockMeta = $meta;
  return files;
}
let lockMeta;

function packageVersion(hash) {
  // Same templates as last time: keep what the lock says, so a package bump that changed no
  // template changes no file in the project either.
  if (lockMeta?.templatesHash === hash) {
    return typeof lockMeta.version === "string" ? { version: lockMeta.version } : {};
  }
  try {
    const pkg = JSON.parse(readFileSync(join(skillDir, "..", "package.json"), "utf8"));
    return pkg.name === "@geo318/agentic-boilerplate" && typeof pkg.version === "string" ? { version: pkg.version } : {};
  } catch {
    return {};
  }
}

function templatesHash(directory = templatesDir) {
  const parts = walk(directory)
    .map((file) => relative(directory, file).split(sep).join("/"))
    .sort()
    .map((rel) => `${rel}\0${sha256(readFileSync(join(directory, rel), "utf8"))}`);
  return sha256(parts.join("\n"));
}

// Which of the sync outcomes in the header applies to an existing file.
function syncAction(current, rendered, locked) {
  if (current === rendered) {
    return "same";
  }
  if (locked === sha256(current)) {
    return "update";
  }
  if (locked === sha256(rendered)) {
    return "keep";
  }
  return "merge";
}

function lstatSafe(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

// Refuse output links before any write, including links in ancestor directories.
// The explicitly selected target itself may be a symlink; paths below it may not.
function checkOutputPath(target, path) {
  for (let probe = path; probe !== target; probe = dirname(probe)) {
    if (probe === dirname(probe)) throw new Error(`output escapes target: ${path}`);
    let stat;
    try {
      stat = lstatSync(probe);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error(`refusing symlinked output: ${probe}`);
    if (stat.isFile() && stat.nlink > 1) throw new Error(`refusing hardlinked output: ${probe}`);
  }
}



// Every output file of one template set, rendered on demand: `render()` is only called for the
// files a mode needs, so a variable missing from a file the run skips stops nothing.
function renderTree(directory, man, answers, missing) {
  const context = { vars: answers.vars, flags: answers.flags, apps: answers.apps };
  const items = [];
  let excluded = 0;
  for (const file of walk(directory)) {
    const relPath = relative(directory, file).split(sep).join("/");
    if (relPath === "manifest.json" || !included(relPath, answers.flags, man)) {
      excluded += 1;
      continue;
    }
    const perApp = relPath.includes("__APP_DIR__");
    const targets = perApp
      ? answers.apps.map((app) => ({
          path: relPath.replaceAll("__APP_DIR__", app.APP_DIR),
          context: { ...context, vars: { ...context.vars, ...appVars(app) } },
        }))
      : [{ path: relPath, context }];
    for (const item of targets) {
      const shown = outputPath(item.path, man).split(sep).join("/");
      items.push({
        relPath,
        shown,
        executable: isExecutable(item.path, man),
        render: () => {
          const content = render(readFileSync(file, "utf8"), item.context, missing);
          const leftover = LEFTOVER_BLOCK_TAG.exec(content);
          if (leftover) missing.add(`unbalanced ${leftover[0]} in ${relPath}`);
          return content;
        },
      });
    }
  }
  return { items, excluded };
}

// answers.skip entries are output paths, folders, or names of manifest.pieces.
function skipMatcher(skip, man) {
  const prefixes = skip.flatMap((entry) => man.pieces?.[entry] ?? [entry]).map((path) => path.replace(/\/+$/, ""));
  return (shown) => prefixes.some((prefix) => shown === prefix || shown.startsWith(`${prefix}/`));
}

function editSkip(skip, add, remove) {
  const next = skip.filter((entry) => !remove.includes(entry));
  for (const entry of add) if (!next.includes(entry)) next.push(entry);
  return next;
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

// The templates of an older package version, for merge bases: a local folder (a checkout, an
// unpacked package, or a skill folder), or a published version fetched once with `npm pack` into
// the temp dir. Null when it cannot be had; the sync then stages instead of merging.
function olderTemplates(from) {
  if (!from) return null;
  if (!VERSION.test(from)) {
    const folder = resolve(from);
    for (const candidate of [join(folder, "project-setup", "templates"), join(folder, "templates"), folder]) {
      if (existsSync(join(candidate, "manifest.json"))) {
        let version;
        try {
          version = JSON.parse(readFileSync(join(candidate, "..", "..", "package.json"), "utf8")).version;
        } catch {}
        return { dir: candidate, version: typeof version === "string" ? version : undefined };
      }
    }
    throw new Error(`--from ${from}: no templates/manifest.json there (give a version like 0.1.14 or a package folder)`);
  }
  if (process.env.AGENTIC_BOILERPLATE_OFFLINE === "1") return null;
  const cache = join(tmpdir(), `agentic-boilerplate-${from}`);
  const dir = join(cache, "package", "project-setup", "templates");
  if (!existsSync(join(dir, "manifest.json"))) {
    rmSync(cache, { recursive: true, force: true });
    mkdirSync(cache, { recursive: true });
    const options = { encoding: "utf8", timeout: 120_000, shell: process.platform === "win32" };
    const pack = spawnSync("npm", ["pack", `@geo318/agentic-boilerplate@${from}`, "--pack-destination", cache, "--silent"], options);
    const tarball = pack.status === 0 && readdirSync(cache).find((name) => name.endsWith(".tgz"));
    if (!tarball) return null;
    if (spawnSync("tar", ["-xzf", tarball, "-C", cache], { ...options, cwd: cache }).status !== 0) return null;
    if (!existsSync(join(dir, "manifest.json"))) return null;
  }
  return { dir, version: from };
}

function olderRenders(older, answers) {
  const man = JSON.parse(readFileSync(join(older.dir, "manifest.json"), "utf8"));
  const renders = new Map();
  for (const item of renderTree(older.dir, man, answers, new Set()).items) {
    try {
      renders.set(item.shown, item.render());
    } catch {}
  }
  return renders;
}

function git(cwd, args) {
  return spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

// The committed copy of `path` whose content hashes to `hash`: the render the project last took,
// as long as it was committed before anyone edited it (the usual case after a setup or a sync).
function baseFromHistory(target, path, hash) {
  // Paths relative to target (`rev:./path`): git resolves them, so Windows short temp names never matter.
  const commits = git(target, ["rev-list", "--max-count=200", "HEAD", "--", path]);
  if (commits.status !== 0) return null;
  for (const commit of commits.stdout.split("\n").filter(Boolean)) {
    const shown = git(target, ["show", `${commit}:./${path}`]);
    if (shown.status === 0 && sha256(shown.stdout) === hash) return shown.stdout;
  }
  return null;
}

// git merge-file: { clean, text } or null when git is not there.
function mergeThreeWay(current, base, next, labels) {
  const scratch = mkdtempSync(join(tmpdir(), "project-setup-merge-"));
  try {
    const paths = ["current", "base", "next"].map((name) => join(scratch, name));
    [current, base, next].forEach((text, index) => writeFileSync(paths[index], text));
    const result = spawnSync("git", ["merge-file", "-p", "--diff3", "-L", labels[0], "-L", labels[1], "-L", labels[2], ...paths], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error || result.status === null || result.status < 0 || result.status > 127) return null;
    return { clean: result.status === 0, text: result.stdout };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function currentVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(skillDir, "..", "package.json"), "utf8"));
    return pkg.name === "@geo318/agentic-boilerplate" && typeof pkg.version === "string" ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

function writeLock(target, lock, meta) {
  const sorted = {
    $meta: meta,
    ...Object.fromEntries(Object.entries(lock).sort(([a], [b]) => a.localeCompare(b))),
  };
  mkdirSync(dirname(join(target, LOCK_PATH)), { recursive: true });
  writeFileSync(join(target, LOCK_PATH), `${JSON.stringify(sorted, null, 2)}\n`);
}

function writeAnswers(path, raw) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`);
}

// --from auto: the released version whose render matches the most files as they are now — the
// version the project was last brought to, by hand or otherwise. Versions come from the
// changelog; at most MAX_PROBED, newest first, so an old drifted repo costs a dozen small downloads.
const MAX_PROBED = 12;
function closestVersion(target, answers) {
  let changelog = "";
  try {
    changelog = readFileSync(join(skillDir, "..", "CHANGELOG.md"), "utf8");
  } catch {}
  const versions = sections(changelog).map(([version]) => version).slice(0, MAX_PROBED);
  const current = new Map();
  const read = (shown) => {
    if (!current.has(shown)) {
      const path = join(target, shown);
      current.set(shown, existsSync(path) ? readFileSync(path, "utf8") : null);
    }
    return current.get(shown);
  };
  let best = null;
  for (const version of versions) {
    const older = version === currentVersion() ? { dir: templatesDir, version } : olderTemplates(version);
    if (!older) continue;
    let matches = 0;
    for (const [shown, text] of olderRenders(older, answers)) if (read(shown) === text) matches += 1;
    console.log(`  ${version}: ${matches} files match`);
    if (!best || matches > best.matches) best = { ...older, matches };
  }
  if (best) console.log(`closest version: ${best.version} (${best.matches} files match)`);
  return best;
}

const DEFAULT_ANSWERS = join("docs", "archive", "project-setup.answers.json");

// --init: answers (drafted by detect.mjs when missing) and a lock baseline; no other file changes.
function init(args, target) {
  const answersPath = resolve(args.answers ?? join(target, DEFAULT_ANSWERS));
  const unknowns = [];
  let drafted = null;
  if (!existsSync(answersPath)) {
    const detect = spawnSync(process.execPath, [join(skillDir, "scripts", "detect.mjs"), "--target", target], {
      encoding: "utf8",
    });
    if (detect.status !== 0) throw new Error(`detect.mjs failed: ${(detect.stderr || detect.stdout).trim()}`);
    const found = JSON.parse(detect.stdout);
    unknowns.push(...found.unknowns);
    drafted = { ...found.draftAnswers, skip: [] };
    if (!args.dryRun) writeAnswers(answersPath, drafted);
  }
  const answers = drafted ? loadAnswersFrom(drafted) : loadAnswers(answersPath);
  const skip = editSkip(answers.skip, args.skip, args.unskip);
  if (skip.join("\n") !== answers.skip.join("\n") && !args.dryRun) {
    answers.raw.skip = skip;
    writeAnswers(answersPath, answers.raw);
  }
  answers.flags.AGENT_HOOKS = answers.flags.CLAUDE_CODE === true || answers.flags.CODEX === true;
  checkOutputPath(target, join(target, LOCK_PATH));
  const lock = readLock(target);
  const skipped = skipMatcher(skip, manifest);
  const older = args.from === "auto" ? closestVersion(target, answers) : olderTemplates(args.from);
  if (args.from && !older) throw new Error(`--from ${args.from}: could not fetch that version (offline?)`);
  const oldRenders = older ? olderRenders(older, answers) : new Map();
  const missing = new Set();
  const plan = { same: [], baseline: [], differs: [], absent: [], optedOut: [] };
  for (const item of renderTree(templatesDir, manifest, answers, missing).items) {
    if (skipped(item.shown)) {
      delete lock[item.shown];
      plan.optedOut.push(item.shown);
      continue;
    }
    const destination = join(target, item.shown);
    if (!existsSync(destination)) {
      plan.absent.push(item.shown);
      continue;
    }
    const current = readFileSync(destination, "utf8");
    const content = item.render();
    if (current === content) {
      lock[item.shown] = sha256(content);
      plan.same.push(item.shown);
    } else if (oldRenders.has(item.shown)) {
      lock[item.shown] = sha256(oldRenders.get(item.shown));
      plan.baseline.push(item.shown);
    } else {
      delete lock[item.shown];
      plan.differs.push(item.shown);
    }
  }
  const version = older?.version;
  if (!args.dryRun) writeLock(target, lock, {
    generator: "project-setup",
    ...(older ? { templatesHash: templatesHash(older.dir) } : {}),
    ...(version ? { version } : {}),
  });

  const list = (title, paths, mark) => {
    if (paths.length === 0) return;
    console.log(`\n${title} (${paths.length}):`);
    for (const path of paths) console.log(`  ${mark} ${path}`);
  };
  const wrote = args.dryRun ? "[dry-run] would write" : "wrote";
  console.log(`${drafted ? `${wrote} a draft of` : "kept"} ${relative(target, answersPath)}; ${wrote} ${LOCK_PATH}`);
  console.log(`same as the current templates: ${plan.same.length}`);
  if (older) console.log(`recorded as the ${version ?? args.from} render, merged three-way at the next sync: ${plan.baseline.length}`);
  list("different, no base: the next sync stages the new render for a merge by hand", plan.differs, "!");
  list("not in this repository: the next sync creates them unless you skip them", plan.absent, "+");
  list("kept as the project's own (skip)", plan.optedOut, "-");
  if (unknowns.length > 0 || missing.size > 0) {
    console.log("\nfill in the answers file:");
    for (const name of [...unknowns, ...[...missing].map((name) => `vars.${name}`)]) console.log(`  ? ${name}`);
  }
  console.log(
    "\nNext: check the flags in the answers file, skip what the project keeps as its own (--skip <path|piece>),\nthen run sync --dry-run and sync.",
  );
  if (manifest.pieces) console.log(`pieces: ${Object.keys(manifest.pieces).join(", ")}`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = resolve(args.target);
  if (args.init) {
    init(args, target);
    return;
  }
  const answersPath = resolve(args.answers);
  const answers = loadAnswers(answersPath);
  const skip = editSkip(answers.skip, args.skip, args.unskip);
  // The guard and the Stop hook serve both harnesses: render them when either one is used.
  answers.flags.AGENT_HOOKS = answers.flags.CLAUDE_CODE === true || answers.flags.CODEX === true;
  const report = { created: [], updated: [], merged: [], conflict: [], merge: [], skipped: [], optedOut: [], linked: [] };
  checkOutputPath(target, join(target, LOCK_PATH));
  const lock = readLock(target);
  const firstRender = lockMeta === undefined && Object.keys(lock).length === 0;
  const missing = new Set();
  const pending = [];
  const skipped = skipMatcher(skip, manifest);
  const newVersion = currentVersion();
  const nowHash = templatesHash();

  // The base renders are made once, and only when a file needs a merge.
  let oldRenders;
  let baseVersion = args.from ?? lockMeta?.version;
  const olderRender = (shown) => {
    if (oldRenders === undefined) {
      oldRenders = new Map();
      // Same templates as the lock records: the current set is the base, nothing to fetch.
      const older =
        !args.from && lockMeta?.templatesHash === nowHash ? { dir: templatesDir, version: baseVersion } : olderTemplates(baseVersion);
      if (older) {
        baseVersion = older.version ?? baseVersion;
        oldRenders = olderRenders(older, answers);
      }
    }
    return oldRenders.get(shown);
  };

  // Render everything in memory first: a missing variable or unbalanced block writes nothing,
  // so the fix never needs --force over half-rendered files.
  const tree = renderTree(templatesDir, manifest, answers, missing);
  for (const item of tree.items) {
    const { shown, executable } = item;
    if (skipped(shown)) {
      delete lock[shown];
      report.optedOut.push(shown);
      continue;
    }
    const destination = join(target, shown);
    const exists = existsSync(destination);
    if (exists && !args.force && !args.sync) {
      report.skipped.push(shown);
      continue;
    }
    const content = item.render();
    if (!exists || args.force) {
      pending.push({ destination, content, executable, lockKey: shown });
      report.created.push(shown);
      continue;
    }
    const current = readFileSync(destination, "utf8");
    const action = syncAction(current, content, lock[shown]);
    if (action === "same") {
      lock[shown] = sha256(content);
    } else if (action === "update") {
      pending.push({ destination, content, executable, lockKey: shown });
      report.updated.push(shown);
    } else if (action === "merge") {
      const locked = lock[shown];
      const older = olderRender(shown);
      const base =
        (locked && baseFromHistory(target, shown, locked)) ??
        (older !== undefined && (!locked || sha256(older) === locked) ? older : null);
      const merged =
        base === null
          ? null
          : mergeThreeWay(current, base, content, [
              "this project",
              `template ${baseVersion ?? "(last sync)"}`,
              `template ${newVersion ?? "(now)"}`,
            ]);
      // lock the new render so the next sync sees "template unchanged" and the merged file wins
      lock[shown] = sha256(content);
      if (merged?.clean) {
        if (merged.text !== current) {
          pending.push({ destination, content: merged.text, executable, lockKey: shown, lockHash: lock[shown] });
          report.merged.push(shown);
        }
      } else if (merged) {
        pending.push({ destination: join(target, SYNC_DIR, shown), content: merged.text, executable });
        report.conflict.push(shown);
      } else {
        pending.push({ destination: join(target, SYNC_DIR, shown), content, executable });
        report.merge.push(shown);
      }
    }
  }

  if (missing.size > 0) {
    console.error(`unresolved template variables or blocks: ${[...missing].join(", ")}`);
    console.error("Nothing was written. Fix the answers file (or template) and rerun.");
    process.exit(1);
  }

  for (const item of pending) checkOutputPath(target, item.destination);
  checkOutputPath(target, join(target, ".agents", "skills-index.md"));
  if (answers.flags.CLAUDE_CODE === true && answers.flags.CLAUDE_SKILL_LINKS !== false)
    checkOutputPath(target, join(target, ".claude", "skills"));

  if (!args.dryRun) {
    if (skip.join("\n") !== answers.skip.join("\n")) {
      answers.raw.skip = skip;
      writeAnswers(answersPath, answers.raw);
    }
    for (const item of pending) {
      mkdirSync(dirname(item.destination), { recursive: true });
      writeFileSync(item.destination, item.content);
      if (item.executable) {
        chmodSync(item.destination, 0o755);
      }
      if (item.lockKey) {
        lock[item.lockKey] = item.lockHash ?? sha256(item.content);
      }
    }
    writeLock(target, lock, { generator: "project-setup", templatesHash: nowHash, ...packageVersion(nowHash) });
    // What the update pull request's notes list. Kept out of git by the project's .gitignore.
    const reportPath = join(target, ".project-setup", "report.json");
    rmSync(reportPath, { force: true });
    const { merged, conflict, merge } = report;
    if (args.sync && merged.length + conflict.length + merge.length > 0) {
      mkdirSync(dirname(reportPath), { recursive: true });
      writeFileSync(reportPath, `${JSON.stringify({ merged, conflict, staged: merge }, null, 2)}\n`);
    }
  }

  if (answers.flags.CLAUDE_CODE === true && answers.flags.CLAUDE_SKILL_LINKS !== false) {
    linkClaudeSkills(target, args.dryRun, report);
  }

  if (!args.dryRun) {
    generateSkillsIndex(target, report);
  }

  const prefix = args.dryRun ? "[dry-run] would create" : "created";
  console.log(`${prefix} ${report.created.length} files in ${target}`);
  for (const path of report.created) {
    console.log(`  + ${path}`);
  }
  if (report.updated.length > 0) {
    console.log(`updated ${report.updated.length} files untouched since they were rendered:`);
    for (const path of report.updated) {
      console.log(`  ~ ${path}`);
    }
  }
  if (report.merged.length > 0) {
    console.log(`merged ${report.merged.length} files changed here and in the templates (clean three-way merge):`);
    for (const path of report.merged) {
      console.log(`  ≈ ${path}`);
    }
  }
  if (report.conflict.length > 0) {
    console.log(
      `\nconflict in ${report.conflict.length} files — ${SYNC_DIR}/<path> holds the merge with conflict markers; resolve it, copy it over the file, then delete .project-setup/:`,
    );
    for (const path of report.conflict) {
      console.log(`  ! ${path}`);
    }
  }
  if (report.merge.length > 0) {
    console.log(
      `\nmerge ${report.merge.length} files changed both here and in the templates — diff each against ${SYNC_DIR}/<path>, merge, then delete .project-setup/:`,
    );
    for (const path of report.merge) {
      console.log(`  ! ${path}`);
    }
  }
  if (report.optedOut.length > 0) {
    console.log(`left out ${report.optedOut.length} files the project keeps as its own (answers.skip)`);
  }
  if (report.linked.length > 0) {
    console.log(`linked ${report.linked.length} skills into .claude/skills`);
  }
  if (report.skipped.length > 0) {
    console.log(`\nskipped ${report.skipped.length} existing files (merge by hand or rerun with --force):`);
    for (const path of report.skipped) {
      console.log(`  = ${path}`);
    }
  }
  console.log(`excluded ${tree.excluded} templates by flags`);
  if (args.sync) {
    console.log(
      lockMeta?.templatesHash === nowHash
        ? "templates: unchanged since the last render"
        : `templates: changed since the last render (${lockMeta?.templatesHash?.slice(0, 12) ?? "no record — rendered by an older version"} → ${nowHash.slice(0, 12)})`,
    );
  }
  console.log(
    args.sync
      ? report.conflict.length + report.merge.length > 0
        ? "\nNext: merge the listed files, delete .project-setup/, then run scripts/checks/docs-check.mjs."
        : "\nNext: review the diff, then run scripts/checks/docs-check.mjs."
      : "\nNext: replace every <!-- FILL: … --> marker, then run scripts/checks/docs-check.mjs.",
  );
  // Anonymous usage count (see usage-count.mjs): a project's first render, and each applied sync.
  if (!args.dryRun && !args.noCount && (args.sync || firstRender)) {
    count(args.sync ? "sync" : "setup");
  }
}

// Run as a command, not imported.
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(`[scaffold] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
