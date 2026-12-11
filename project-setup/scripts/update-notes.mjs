#!/usr/bin/env node
// The body of the monthly update pull request: which package version the templates come from,
// what changed since the version the project last took, and which files need a merge by hand.
//
//   update-notes.mjs [dir] [--from <version>]
//
// `--from` is the version in the project's lock file before the sync ($meta.version); without it
// only the newest version's changes are shown. Prints markdown. Reads files only.

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const VERSION = /^\d+\.\d+\.\d+$/;
const MAX_SECTIONS = 6;
const MAX_CHARS = 30_000;

function newer(a, b) {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

// The changelog's sections for released versions, newest first: [version, text under its heading].
export function sections(changelog) {
  const found = [];
  for (const part of changelog.split(/^## /m).slice(1)) {
    const [heading, ...rest] = part.split("\n");
    const version = heading.trim().split(/\s/)[0];
    if (VERSION.test(version)) {
      found.push([version, rest.join("\n").trim()]);
    }
  }
  return found.sort(([a], [b]) => newer(b, a));
}

function walk(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

export function notes({ changelog, version, from, staged, merged = [], conflict = [] }) {
  const all = sections(changelog);
  const since = VERSION.test(from ?? "") ? all.filter(([found]) => newer(found, from) > 0) : all.slice(0, 1);
  const shown = since.slice(0, MAX_SECTIONS);
  const lines = [
    `Brings this project's agent setup up to date with the templates of \`@geo318/agentic-boilerplate\` ${version}${VERSION.test(from ?? "") && from !== version ? ` (it was set up from ${from})` : ""}.`,
    "",
    "Files you never edited are updated, files only you changed are left alone, and files you both changed are merged three-way where the changes do not overlap. Nobody merges this pull request for you: read the diff, run the checks, and merge it when it is right.",
  ];
  if (merged.length > 0) {
    lines.push(
      "",
      "### Merged with your edits",
      "",
      "You and the templates both changed these files and the changes did not overlap, so both are in. Read these diffs first.",
      "",
      ...merged.map((path) => `- \`${path}\``),
    );
  }
  const markers = staged.filter((path) => conflict.includes(path));
  const plain = staged.filter((path) => !conflict.includes(path));
  if (staged.length > 0) {
    lines.push("", "### Needs a merge by hand", "");
    if (markers.length > 0) {
      lines.push(
        "Your edits and the template's overlap here. `.project-setup/sync/<path>` holds the merge with conflict markers: resolve them, copy the file over the real one (or ask your agent to), then delete `.project-setup/sync/` from this branch.",
        "",
        ...markers.map((path) => `- \`${path}\``),
      );
    }
    if (plain.length > 0) {
      lines.push(
        ...(markers.length > 0 ? [""] : []),
        "No earlier render of these files was found to merge against. Each new template version is under `.project-setup/sync/`. Merge what you want into the real file (or ask your agent to), then delete `.project-setup/sync/` from this branch.",
        "",
        ...plain.map((path) => `- \`${path}\``),
      );
    }
  }
  if (shown.length > 0) {
    lines.push("", "### What changed in the templates");
    let used = 0;
    for (const [found, text] of shown) {
      const room = MAX_CHARS - used;
      if (room <= 0) {
        break;
      }
      const body = text.length > room ? `${text.slice(0, room)}\n\n…cut here; the rest is in the changelog.` : text;
      used += body.length;
      lines.push("", `<details${shown.length === 1 ? " open" : ""}>`, `<summary>${found}</summary>`, "", body, "", "</details>");
    }
    if (since.length > shown.length) {
      lines.push("", `And ${since.length - shown.length} older versions: see the package's \`CHANGELOG.md\`.`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--from");
  const from = at === -1 ? "" : (args[at + 1] ?? "");
  const dir = resolve(args.find((arg, index) => !arg.startsWith("-") && (at === -1 || index !== at + 1)) ?? ".");
  const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const staged = join(dir, ".project-setup", "sync");
  let report = {};
  try {
    report = JSON.parse(read(join(dir, ".project-setup", "report.json")) || "{}");
  } catch {}
  process.stdout.write(
    notes({
      changelog: read(join(packageRoot, "CHANGELOG.md")),
      version: JSON.parse(read(join(packageRoot, "package.json")) || "{}").version ?? "",
      from,
      staged: existsSync(staged) ? walk(staged).sort() : [],
      merged: Array.isArray(report.merged) ? report.merged : [],
      conflict: Array.isArray(report.conflict) ? report.conflict : [],
    }),
  );
}

// Run as a command, not imported (a package manager may reach this file through a link).
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
