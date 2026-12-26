#!/usr/bin/env node
// Finds documentation that no longer matches the repository it describes:
//   - a path named in a doc (in backticks, or run in a shell block) that is gone
//   - a package script named in a doc (`npm run x`, `pnpm x`) that is gone
//   - a doc that was last changed long before the code it names kept changing
//
// "Gone" means git remembers it: the path or script was in the repository and is not now,
// whether a commit removed it or the uncommitted changes do. Those are broken references and
// exit 1, with the commit and, for a moved file, where it went. A name that was never in the
// repository (an example, a file a reader is told to create, `application/json`) is not
// reported, and neither is a line that says itself that the thing is gone ("removed", "moved
// to", "no longer", "in git's history"). The third finding is a judgement and only warns.
// Reads .md, .mdx, .mdc and .rst files.
//
//   stale-context.mjs [--root <dir>] [--json] [--days 90] [--commits 10] [--history 20000]
//
// Runs under both Node and Bun; no dependencies. It reads files and asks git; it changes nothing.
//
// ponytail: it knows what git shows it. In a shallow clone (CI's default) or past the last
// --history commits, a removal is not seen and the reference is not reported. It earns its keep
// where the history is: at the agent's stop and before a push.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".turbo",
  ".vercel",
  ".expo",
  "dist",
  "build",
  "out",
  "coverage",
  "temp",
  "tmp",
  ".specify",
  "worktrees",
  ".worktrees",
]);
// Docs that are not about this repository as it is now: records of the past, plans, and files
// that are test data or templates for some other project.
const NOT_ABOUT_NOW =
  /(?:^|\/)(?:CHANGELOG|CHANGES|HISTORY|NEWS|RELEASES|release[-_]?notes|build-plan|progress-tracker|roadmap)\.[a-z]+$|(?:^|\/)(?:history|archive|specs|plans|build-plans?|adrs?|decisions|rfcs|templates?|fixtures?|__fixtures__|testdata|__snapshots__)\//i;
// Markdown inside a test folder is test data, except the README that explains the tests.
const TEST_DATA = /(?:^|\/)(?:tests?|__tests__)\/(?!(?:.*\/)?README\.[a-z]+$)/i;
// A line that says itself that the thing is gone, or not to be made, names it on purpose: it
// is not stale.
const SAYS_GONE =
  /\b(?:removed|deleted|dropped|retired|deprecated|renamed|replaced|superseded|moved|migrated|no longer|used to|formerly|previously|before the|history|don't|do not|never|instead of|rather than)\b/i;
const DOC_FILE = /\.(?:md|mdx|mdc|rst)$/i;
const DOC_SPECS = ["*.md", "*.mdx", "*.mdc", "*.rst"];
const OK_MARKER = "stale-ok";
const INLINE_CODE = /`([^`\n]+)`/g;
const SHELL_FENCE = /^(?:```|~~~)\s*(?:bash|sh|shell|zsh|console)?\s*$/i;
const NOT_A_PATH = /[*?<>{}$|=^#!&;,"'\\]|\.\.|…|:\/\/|^[-~/@]/;
const PATH_SHAPE = /^[\w.@()[\]+-]+(?:\/[\w.@()[\]+-]+)*\/?$/;
const PLACEHOLDER_SEGMENT = /^(?:[A-Z][A-Z0-9_]{2,}|foo|bar|baz|xxx|(?:your|my)-[\w-]+)$/;
const MANAGER = /^(?:npm|pnpm|yarn|bun)$/;
const RUNNERS = new Set([
  "node",
  "bun",
  "deno",
  "tsx",
  "ts-node",
  "python",
  "python3",
  "bash",
  "sh",
]);
const FLAGS_WITH_VALUE = new Set(["--filter", "-F", "-C", "--dir", "--prefix", "-w", "--cwd"]);
// What `pnpm <word>` and `yarn <word>` mean without `run`: a command of their own, or a script.
const OWN_COMMANDS = new Set(
  `add audit bin cache config create dedupe deploy dlx doctor env exec fetch help i import info
  init install install-test it link list ln ls licenses login logout node npm outdated pack patch
  patch-commit patch-remove plugin prune publish rb rebuild remove rm root run self-update server
  set setup start store test t unlink unplug up update upgrade upgrade-interactive version versions
  why workspace workspaces x`.split(/\s+/),
);
const PACKAGE_FILES = ":(glob)**/package.json";
// Paths as seen from --root, so a package inside a larger repository can be checked by itself.
const NAMES = ["--name-status", "--relative"];
const BIG = 256 * 1024 * 1024;

function parseArgs(argv) {
  const args = { root: process.cwd(), json: false, days: 90, commits: 10, history: 20_000 };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--root") {
      args.root = argv[++index];
    } else if (arg === "--json") {
      args.json = true;
    } else if (arg === "--days" || arg === "--commits" || arg === "--history") {
      const value = Number(argv[++index]);
      if (!Number.isInteger(value) || value < 1) {
        throw new Error(`${arg} takes a whole number above 0`);
      }
      args[arg.slice(2)] = value;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { ...args, root: resolve(args.root) };
}

function filesNamed(root, matches) {
  const found = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          walk(full);
        }
      } else if (entry.isFile() && matches(entry.name)) {
        found.push(full);
      }
    }
  };
  walk(root);
  return found;
}

function git(root, args) {
  const result = spawnSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: BIG,
  });
  return result.status === 0 ? result.stdout.trimEnd() : "";
}

const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);

// A path and every folder above it: "a/b/c.ts" → ["a/b/c.ts", "a/b", "a"].
function withParents(path) {
  const parts = path.split("/");
  return parts.map((_, index) => parts.slice(0, parts.length - index).join("/"));
}

// A token as a path of this repository, or null when it does not look like one.
function asPath(token) {
  const cleaned = token
    .replace(/^\.\//, "")
    .replace(/[.:,)]+$/, "")
    .replace(/:\d+(?::\d+)?$/, "");
  if (!cleaned.includes("/") || NOT_A_PATH.test(cleaned) || !PATH_SHAPE.test(cleaned)) {
    return null;
  }
  const segments = cleaned.split("/").filter(Boolean);
  if (SKIP_DIRS.has(segments[0]) || segments.some((part) => PLACEHOLDER_SEGMENT.test(part))) {
    return null;
  }
  return segments.join("/");
}

// The script a package-manager command runs, or null: `npm run x`, `pnpm x`, `yarn test`.
function scriptOf([manager, ...rest]) {
  const plain = [];
  for (let index = 0; index < rest.length; index += 1) {
    if (FLAGS_WITH_VALUE.has(rest[index])) {
      index += 1;
    } else if (!rest[index].startsWith("-")) {
      plain.push(rest[index]);
    }
  }
  const [first, second] = plain;
  const named = (name, bare) => (name && /^[\w:.-]+$/.test(name) ? { name, bare } : null);
  if (first === "run" || first === "run-script") {
    // `bun run x` and `yarn run x` fall back to an installed program too.
    return named(second, manager === "bun" || manager === "yarn");
  }
  if (first === "test" && manager !== "bun") {
    return { name: "test", bare: false };
  }
  // `pnpm x` and `yarn x` run the script x, or else the installed program x: `bare` says so.
  const shorthand = (manager === "pnpm" || manager === "yarn") && first !== undefined;
  return shorthand && !OWN_COMMANDS.has(first) ? named(first, true) : null;
}

// Every path and script one line of a doc names: inline code, or a line of a shell block.
function referencesIn(text, shell) {
  const found = { paths: [], scripts: [] };
  const chunks = shell ? [text] : [...text.matchAll(INLINE_CODE)].map((match) => match[1]);
  for (const chunk of chunks) {
    for (const command of chunk.split(/&&|\|\||[;|]/)) {
      const words = command
        .trim()
        .replace(/^\$\s+/, "")
        .split(/\s+/);
      words.forEach((word, index) => {
        if (MANAGER.test(word)) {
          const script = scriptOf(words.slice(index));
          if (script) {
            found.scripts.push(script);
          }
        }
        // In a shell block only a file handed to an interpreter counts: the other words
        // there are arguments and output, often a file the command is about to create.
        if (!shell || RUNNERS.has(words[index - 1])) {
          const path = asPath(word);
          if (path) {
            found.paths.push(path);
          }
        }
      });
    }
  }
  return found;
}

function readDoc(root, file) {
  const rel = relative(root, file).split(sep).join("/");
  const references = [];
  let fence = null;
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
        const opened = SHELL_FENCE.test(trimmed) ? "shell" : "other";
        fence = fence === null ? opened : null;
        return;
      }
      if (fence === "other" || line.includes(OK_MARKER)) {
        return;
      }
      const { paths, scripts } = referencesIn(line, fence === "shell");
      const told = SAYS_GONE.test(line);
      for (const name of paths) {
        references.push({ kind: "path", name, line: index + 1, told });
      }
      for (const { name, bare } of scripts) {
        references.push({ kind: "script", name, bare, line: index + 1, told });
      }
    });
  return { rel, file, references };
}

// Skills the skills CLI installed (skills-lock.json) describe their own upstream, not this
// repository: the folders they live in, as a test of a doc's path.
function vendoredSkills(root) {
  let names = [];
  try {
    const lock = JSON.parse(readFileSync(join(root, "skills-lock.json"), "utf8"));
    names = Object.keys(lock.skills ?? {});
  } catch {
    // No lock file, or not one we can read: nothing is vendored.
  }
  return (path) => names.some((name) => `/${path}`.includes(`/skills/${name}/`));
}

// A named path as this repository may hold it: from the root, or from the doc's own folder.
function candidates(root, doc, name) {
  const local = relative(root, join(dirname(doc.file), name))
    .split(sep)
    .join("/");
  return local === name || local.startsWith("..") ? [name] : [name, local];
}

// Every script of every package.json, and every program the packages install: a dependency's
// name (`vitest`, and `biome` for `@biomejs/biome`) and what is in node_modules/.bin. Null when
// the repository has no package.json.
function scriptsOf(root) {
  const manifests = filesNamed(root, (name) => name === "package.json");
  const scripts = new Set();
  const programs = new Set();
  for (const manifest of manifests) {
    try {
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      for (const name of Object.keys(pkg.scripts ?? {})) {
        scripts.add(name);
      }
      for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
        for (const name of Object.keys(pkg[field] ?? {})) {
          programs.add(name).add(name.slice(name.lastIndexOf("/") + 1));
        }
      }
    } catch {
      // A manifest that does not parse is another check's finding.
    }
  }
  const bin = join(root, "node_modules", ".bin");
  for (const name of existsSync(bin) ? readdirSync(bin) : []) {
    programs.add(name);
  }
  return manifests.length > 0 ? { scripts, programs } : null;
}

// The last commits, newest first, each with the files it changed: one walk of the history
// answers every question below.
function readHistory(root, limit) {
  const format = "--format=%x00%h%x09%ct";
  const log = git(root, ["log", "-n", String(limit), ...NAMES, "--no-renames", format]);
  return log
    .split("\0")
    .filter(Boolean)
    .map((block) => {
      const [head, ...lines] = block.split("\n").filter(Boolean);
      const [commit, time] = head.split("\t");
      const files = lines.map((line) => ({
        status: line[0],
        path: line.slice(line.indexOf("\t") + 1),
      }));
      return { commit, time: Number(time), files };
    });
}

// Where git says a file went in the change that removed it: the commit, or "" for the
// uncommitted changes. Only a destination that is still there is worth naming.
function movedTo(root, commit, path) {
  const show = ["show", "-M", ...NAMES, "--format=", commit];
  const renames = git(root, commit === "" ? ["diff", "-M", ...NAMES, "HEAD"] : show)
    .split("\n")
    .filter((line) => line.startsWith("R"))
    .map((line) => line.split("\t").slice(1));
  const tail = (from) => from.slice(path.length);
  const exact = renames.find(([from]) => from === path);
  const inside = renames.find(
    ([from, to]) => from.startsWith(`${path}/`) && to.endsWith(tail(from)),
  );
  const folder = inside ? inside[1].slice(0, -tail(inside[0]).length) : null;
  const target = exact ? exact[1] : folder;
  return target && existsSync(join(root, target)) ? target : null;
}

// The missing paths git remembers: path → { commit, date } ("" and null for uncommitted).
function gonePaths(root, missing, history) {
  const gone = new Map();
  const wanted = new Set(missing);
  const note = (file, entry) => {
    for (const path of withParents(file)) {
      if (wanted.has(path) && !gone.has(path)) {
        gone.set(path, entry);
      }
    }
  };
  for (const line of git(root, ["diff", "--no-renames", ...NAMES, "HEAD"]).split("\n")) {
    if (line.startsWith("D")) {
      note(line.slice(line.indexOf("\t") + 1), { commit: "", date: null });
    }
  }
  for (const { commit, time, files } of history) {
    for (const { status, path } of files) {
      if (status === "D") {
        note(path, { commit, date: day(time) });
      }
    }
  }
  return gone;
}

// The missing scripts some package.json had: name → { commit, date }, from the lines that
// removed `"name":`.
function goneScripts(root, names) {
  const gone = new Map();
  if (names.length === 0) {
    return gone;
  }
  const removed = (text, entry) => {
    for (const line of text.split("\n")) {
      const key = /^-\s*"([^"]+)"\s*:/.exec(line)?.[1];
      if (key && names.includes(key) && !gone.has(key)) {
        gone.set(key, entry);
      }
    }
  };
  removed(git(root, ["diff", "-U0", "HEAD", "--", PACKAGE_FILES]), { commit: "", date: null });
  const log = git(root, ["log", "-p", "-U0", "--format=%x00%h%x09%ct", "--", PACKAGE_FILES]);
  for (const block of log.split("\0").filter(Boolean)) {
    const [commit, time] = block.slice(0, block.indexOf("\n")).split("\t");
    removed(block, { commit, date: day(Number(time)) });
  }
  return gone;
}

// Docs whose named code kept changing long after their own last change. `named` maps each doc
// to the existing paths it names; a doc with uncommitted edits, or not in git, is left alone.
function outdatedDocs(root, named, history, { days, commits }) {
  const tracked = new Set(git(root, ["ls-files", "--", ...DOC_SPECS]).split("\n"));
  const dirty = new Set(
    git(root, ["diff", "--name-only", "--relative", "HEAD", "--", ...DOC_SPECS]).split("\n"),
  );
  const watching = new Map();
  const readers = new Map();
  for (const [doc, paths] of named) {
    // A top-level folder is too wide to say a doc describes it.
    const code = [...paths].filter((path) => !DOC_FILE.test(path) && path.includes("/"));
    if (code.length === 0 || !tracked.has(doc.rel) || dirty.has(doc.rel)) {
      continue;
    }
    watching.set(doc.rel, { edited: null, times: [], changed: new Set() });
    for (const path of code) {
      readers.set(path, [...(readers.get(path) ?? []), doc.rel]);
    }
  }
  for (const { time, files } of history) {
    const touched = new Map();
    for (const { path } of files) {
      const state = watching.get(path);
      if (state && state.edited === null) {
        state.edited = time;
      }
      for (const part of withParents(path)) {
        for (const reader of readers.get(part) ?? []) {
          touched.set(reader, (touched.get(reader) ?? new Set()).add(part));
        }
      }
    }
    for (const [reader, parts] of touched) {
      const state = watching.get(reader);
      if (state.edited === null) {
        state.times.push(time);
        for (const part of parts) {
          state.changed.add(part);
        }
      }
    }
  }
  const oldest = history.at(-1)?.time ?? 0;
  const outdated = [];
  for (const [doc, { edited, times, changed }] of watching) {
    const since = edited ?? oldest;
    if (times.length >= commits && Math.max(...times) - since >= days * 86_400) {
      outdated.push({
        doc,
        lastChanged: edited === null ? `before ${day(oldest)}` : day(edited),
        commitsSince: times.length,
        changed: [...changed],
      });
    }
  }
  return outdated;
}

function printReport({ docs, references, told, broken, outdated }) {
  for (const { doc, line, kind, name, commit, date, movedTo: target } of broken) {
    const what = kind === "path" ? "path" : "package script";
    const when =
      commit === "" ? "your uncommitted changes remove it" : `removed in ${commit}, ${date}`;
    const where = target ? `; it moved to \`${target}\`` : "";
    console.error(`${doc}:${line} — ${what} \`${name}\` is gone (${when}${where})`);
  }
  for (const { doc, lastChanged, commitsSince, changed } of outdated) {
    const more = changed.length > 3 ? `, +${changed.length - 3} more` : "";
    const names = `${changed.slice(0, 3).join(", ")}${more}`;
    console.warn(
      `warning: ${doc} was last changed ${lastChanged}; ${commitsSince} commits have touched the code it names since (${names}). Read it against the code.`,
    );
  }
  const history = told > 0 ? `, ${told} named on purpose` : "";
  console.log(
    `stale-context: ${docs} docs, ${references} references checked, ${broken.length} gone${history}, ${outdated.length} older than their code`,
  );
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const { root } = options;
  const vendored = vendoredSkills(root);
  const docs = filesNamed(root, (name) => DOC_FILE.test(name))
    .map((file) => readDoc(root, file))
    .filter(({ rel }) => !NOT_ABOUT_NOW.test(rel) && !TEST_DATA.test(rel) && !vendored(rel));
  const known = scriptsOf(root);

  // First pass: what is there. What is not is kept, to ask git about all of it at once.
  const absent = [];
  const named = new Map();
  let references = 0;
  for (const doc of docs) {
    named.set(doc, new Set());
    for (const reference of doc.references) {
      if (reference.kind === "script") {
        const program = reference.bare && known?.programs.has(reference.name);
        if (known?.scripts.has(reference.name)) {
          references += 1;
        } else if (known && !program) {
          absent.push({ doc, ...reference });
        }
        continue;
      }
      const places = candidates(root, doc, reference.name);
      const found = places.find((path) => existsSync(join(root, path)));
      if (found) {
        references += 1;
        named.get(doc).add(found);
      } else {
        absent.push({ doc, ...reference, places });
      }
    }
  }

  const broken = [];
  let told = 0;
  let outdated = [];
  if (git(root, ["rev-parse", "--is-inside-work-tree"]) === "true") {
    const history = readHistory(root, options.history);
    const missing = absent.flatMap((reference) => reference.places ?? []);
    const paths = gonePaths(root, missing, history);
    const wanted = absent.filter(({ kind }) => kind === "script").map(({ name }) => name);
    const lost = goneScripts(root, [...new Set(wanted)]);
    const ignored = (path) => git(root, ["check-ignore", "--", path]) !== "";
    for (const { doc, kind, name, line, places, told: saysSo } of absent) {
      const place = places?.find((path) => paths.has(path) && !ignored(path));
      const was = kind === "script" ? lost.get(name) : paths.get(place);
      if (was) {
        references += 1;
      }
      if (was && saysSo) {
        told += 1;
      } else if (was) {
        const target = kind === "path" ? movedTo(root, was.commit, place) : null;
        broken.push({ doc: doc.rel, line, kind, name, ...was, movedTo: target });
      }
    }
    outdated = outdatedDocs(root, named, history, options);
  }

  const report = { docs: docs.length, references, told, broken, outdated };
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }
  process.exit(broken.length > 0 ? 1 : 0);
}

try {
  main();
} catch (error) {
  console.error(`[stale-context] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
