#!/usr/bin/env node
// Keeps the documentation system honest:
//   - no unresolved scaffold placeholders or FILL markers
//   - every relative Markdown link points at a real file, and every #anchor at a real heading
//   - entry points stay inside their line budgets (warnings; errors with --strict)
//   - .agents/skills-index.md matches the installed skills (scripts/skills/index.mjs --check)
//   - every package.json dependency is named in context/library-docs.md
//   - no doc names a path or package script that is gone (scripts/checks/stale-context.mjs);
//     a doc much older than the code it names is a warning
//
//   docs-check.mjs [--root <dir>] [--strict]
//
// Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
  "coverage",
  "temp",
  // Spec Kit's own templates and scripts, vendored as-is. The specs it writes in specs/ are checked.
  ".specify",
  "worktrees",
  ".worktrees",
]);
// Upstream skills are vendored as-is; only the project's own workflow skills are checked.
const OWN_SKILLS = new Set([
  "architect",
  "architecture",
  "review",
  "recover",
  "remember",
  "lock-in",
  "pin",
  "strict-tests",
  "verify",
  "sweep",
  "docker-slim-image",
  "regex-builder",
  "security-audit",
  "data-access-audit",
  "scorecard",
  "imprint",
  "design-taste",
  "skeleton",
  "navigation",
  "page-load",
  "add-library-skill",
]);
// estimated characters / 4. AGENTS.md: +50 over 1500 for the request-cost hard defaults, +30
// for the loading-state one, +70 for the navigation hard default and its routing row, +110 for
// the verification rules (test-proof row, /verify, /lock-in, the feature map), +10 for the
// /pin line; README +20 for the feature map row.
const TOKEN_BUDGETS = { "AGENTS.md": 1830, "context/README.md": 820 };
const LINE_BUDGETS = {
  "AGENTS.md": 200,
  "context/README.md": 80,
  "context/build-plan.md": 250,
  "context/progress-tracker.md": 300,
};

// Leftover scaffold syntax: variables, if/unless/each block tags, and else.
const PLACEHOLDER = /\{\{(?:[A-Z][A-Z0-9_]*|[#/](?:if|unless|each)\b[^}]*|else)\}\}/;
const FILL_MARKER = "<!-" + "- FILL";
const LINK = /!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const HTML_ANCHOR = /<a\s+(?:id|name)="([^"]+)"/g;
const INLINE_CODE = /`[^`]*`/g;
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function isFence(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith("```") || trimmed.startsWith("~~~");
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const args = { root: process.cwd(), strict: false };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--root") {
      args.root = argv[++index];
    } else if (argv[index] === "--strict") {
      args.strict = true;
    } else {
      throw new Error(`unknown argument: ${argv[index]}`);
    }
  }
  return { ...args, root: resolve(args.root) };
}

function shouldSkip(relDir, name) {
  if (SKIP_DIRS.has(name)) {
    return true;
  }
  const parts = relDir.split("/");
  const inSkills =
    parts.at(-1) === "skills" && (parts.at(-2) === ".agents" || parts.at(-2) === ".claude");
  return inSkills && !OWN_SKILLS.has(name);
}

function filesNamed(root, matches) {
  const found = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      const relDir = relative(root, directory).split(sep).join("/");
      if (entry.isDirectory()) {
        if (!shouldSkip(relDir, entry.name)) {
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

function slugify(text) {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll("`", "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replaceAll(" ", "-");
}

const anchorCache = new Map();

function anchorsOf(file) {
  const cached = anchorCache.get(file);
  if (cached) {
    return cached;
  }
  const anchors = new Set();
  const counts = new Map();
  let fenced = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (isFence(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const base = slugify(heading[2] ?? "");
      const seen = counts.get(base) ?? 0;
      counts.set(base, seen + 1);
      anchors.add(seen === 0 ? base : `${base}-${seen}`);
    }
    for (const match of line.matchAll(HTML_ANCHOR)) {
      anchors.add(match[1]);
    }
  }
  anchorCache.set(file, anchors);
  return anchors;
}

function checkLink(root, file, target) {
  if (EXTERNAL.test(target)) {
    return null;
  }
  const hashIndex = target.indexOf("#");
  const pathPart = hashIndex >= 0 ? target.slice(0, hashIndex) : target;
  const anchor = hashIndex >= 0 ? safeDecode(target.slice(hashIndex + 1)) : "";
  const decoded = safeDecode(pathPart);
  if (anchor === null || decoded === null) {
    return `malformed link: ${target}`;
  }
  let destination = file;
  if (decoded.length > 0) {
    destination = decoded.startsWith("/") ? join(root, decoded) : resolve(dirname(file), decoded);
  }
  if (!existsSync(destination)) {
    return `broken link: ${target}`;
  }
  if (anchor && destination.endsWith(".md") && statSync(destination).isFile()) {
    if (!anchorsOf(destination).has(anchor.toLowerCase())) {
      return `missing anchor: ${target}`;
    }
  }
  return null;
}

function checkFile(root, file, errors) {
  const rel = relative(root, file).split(sep).join("/");
  const lines = readFileSync(file, "utf8").split("\n");
  let fenced = false;
  lines.forEach((line, index) => {
    const where = `${rel}:${index + 1}`;
    if (line.includes(FILL_MARKER)) {
      errors.push(`${where} — unfilled FILL marker`);
    }
    const placeholder = PLACEHOLDER.exec(line);
    if (placeholder) {
      errors.push(`${where} — unresolved placeholder ${placeholder[0]}`);
    }
    if (isFence(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced) {
      return;
    }
    for (const match of line.replace(INLINE_CODE, "").matchAll(LINK)) {
      const problem = checkLink(root, file, match[1] ?? "");
      if (problem) {
        errors.push(`${where} — ${problem}`);
      }
    }
  });
  const tokenBudget = TOKEN_BUDGETS[rel];
  const estimatedTokens = Math.ceil(lines.join("\n").length / 4);
  if (tokenBudget && estimatedTokens > tokenBudget) {
    return `${rel} has ~${estimatedTokens} tokens (budget ${tokenBudget}); move topic detail into linked docs`;
  }
  const budget = LINE_BUDGETS[rel];
  return budget !== undefined && lines.length > budget
    ? `${rel} has ${lines.length} lines (budget ${budget}); move closed items to context/history/`
    : null;
}

// The skill catalog is generated; a skill added or removed without regenerating fails here.
function checkSkillsIndex(root, errors) {
  const script = join(root, "scripts", "skills", "index.mjs");
  if (!existsSync(script) || !existsSync(join(root, ".agents", "skills"))) {
    return;
  }
  const result = spawnSync(process.execPath, [script, "--check", "--root", root], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    errors.push((result.stderr || result.stdout || "skills index check failed").trim());
  }
}

// A dependency lands with its usage notes: each one is named in backticks in library-docs.md —
// in a skill row, a docs-link row, or the tooling line. Workspace packages and @types are exempt.
function checkLibraryDocs(root, errors) {
  const docsPath = join(root, "context", "library-docs.md");
  if (!existsSync(docsPath) || !existsSync(join(root, "package.json"))) {
    return;
  }
  const docs = readFileSync(docsPath, "utf8");
  const manifests = filesNamed(root, (name) => name === "package.json").map((file) => ({
    rel: relative(root, file).split(sep).join("/"),
    json: JSON.parse(readFileSync(file, "utf8")),
  }));
  const local = new Set(manifests.map(({ json }) => json.name));
  const reported = new Set();
  for (const { rel, json } of manifests) {
    for (const name of Object.keys({ ...json.dependencies, ...json.devDependencies })) {
      if (local.has(name) || name.startsWith("@types/") || reported.has(name)) {
        continue;
      }
      reported.add(name);
      if (!docs.includes(`\`${name}\``)) {
        errors.push(
          `${rel} — \`${name}\` is not in context/library-docs.md; add its official docs, relevant skill, or a needs-no-notes entry`,
        );
      }
    }
  }
}

// A doc that names a file or script git knows was removed is wrong, whoever removed it. A doc
// that is only old next to its code may still be right, so that stays a warning, strict or not.
function checkStaleContext(root, errors, warnings) {
  const script = join(root, "scripts", "checks", "stale-context.mjs");
  if (!existsSync(script)) {
    return;
  }
  const result = spawnSync(process.execPath, [script, "--json", "--root", root], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    errors.push((result.stderr || "stale-context check failed").trim());
    return;
  }
  for (const { doc, line, kind, name, commit, date, movedTo } of report.broken) {
    const what = kind === "path" ? "path" : "package script";
    const when =
      commit === "" ? "your uncommitted changes remove it" : `removed in ${commit}, ${date}`;
    const where = movedTo ? `; it moved to \`${movedTo}\`` : "";
    errors.push(`${doc}:${line} — ${what} \`${name}\` is gone (${when}${where})`);
  }
  for (const { doc, lastChanged, commitsSince, changed } of report.outdated) {
    warnings.push(
      `${doc} was last changed ${lastChanged}; ${commitsSince} commits have touched the code it names since (${changed.slice(0, 3).join(", ")}). Read it against the code.`,
    );
  }
}

function main() {
  const { root, strict } = parseArgs(process.argv.slice(2));
  const errors = [];
  const warnings = [];
  const files = filesNamed(root, (name) => name.endsWith(".md"));
  for (const file of files) {
    const warning = checkFile(root, file, errors);
    if (warning) {
      (strict ? errors : warnings).push(warning);
    }
  }
  if (files.length === 0) {
    errors.push(
      `no Markdown files found under ${root} — wrong --root, or the scan is skipping everything`,
    );
  }
  checkSkillsIndex(root, errors);
  checkLibraryDocs(root, errors);
  checkStaleContext(root, errors, warnings);
  for (const warning of warnings) {
    console.warn(`warning: ${warning}`);
  }
  if (errors.length > 0) {
    for (const error of errors) {
      console.error(error);
    }
    console.error(`\ndocs-check: ${errors.length} problem(s) in ${files.length} Markdown files`);
    process.exit(1);
  }
  console.log(`docs-check: ${files.length} Markdown files OK`);
}

try {
  main();
} catch (error) {
  console.error(`[docs-check] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
