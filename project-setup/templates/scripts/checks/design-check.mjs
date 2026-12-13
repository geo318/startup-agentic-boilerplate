#!/usr/bin/env node
// design-check: holds design drift at its baseline. Every finding the repository has today is
// recorded in the baseline; a new one, or one that grows, fails. What it measures, and the
// principle each one stands for (design-principles.md says what each means here):
//
//   size        a file over its rule's line limit (SRP: one reason to change). A transport rule
//               with a lower limit keeps routes thin (BLL stays out of the transport layer).
//   one-home    the same list of three or more values (statuses, roles, kinds) written out in
//               two files: a status union and a SQL CHECK, a UI select and a schema (DRY: one
//               home for each piece of knowledge).
//   branching   one property compared with string literals in many places in one file
//               (open/closed: a new variant means editing every branch; use an exhaustive
//               switch or a Record keyed by the union).
//   single-impl an interface or abstract class with exactly one implementation, declared
//               outside the places ports live (YAGNI: one implementation is justified only at an
//               I/O boundary, where the test fake is the second).
//   forbid      a pattern the project bans in some paths, from design-check.json: a route that
//               builds a repository, a repository that throws a domain error (BLL/DAL).
//
// Usage:
//   design-check.mjs                 check the whole tree (CI, pre-push)
//   design-check.mjs --files a b     report only findings that touch these files (Stop hook)
//   design-check.mjs --base <ref>    also fail a baseline entry added or raised since <ref> (CI)
//   design-check.mjs --update        lower the baseline to today's numbers; never raises one
//   design-check.mjs --init          record every finding as the first baseline (adopting a
//                                    codebase); refuses once the baseline holds any finding
//
// Config: design-check.json at the repository root; no config means nothing to check. Only the
// developer accepts a finding: they add it to the baseline with "accepted": { "<rule> <key>":
// "<reason>" }, new since the base, which --base prints for the reviewer. Runs under both Node
// and Bun; no dependencies.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const CONFIG_FILE = "design-check.json";
const ACCEPTED = "accepted";
const DEFAULT_EXCLUDE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/.next/**",
  "**/coverage/**",
  "**/generated/**",
  "**/migrations/**",
  "**/drizzle/**",
  "**/fixtures/**",
  "**/__tests__/**",
  "**/test/**",
  "**/tests/**",
  "**/*.test.*",
  "**/*.spec.*",
  "**/*.d.ts",
  "**/*.min.*",
  ".agents/**",
  "scripts/checks/**",
];
const DEFAULT_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rb",
  ".java",
  ".kt",
  ".cs",
  ".rs",
  ".php",
  ".ex",
  ".exs",
  ".swift",
  ".dart",
  ".scala",
  ".sql",
];
// Layout and styling vocabulary: lists made only of these words are UI options, not domain
// knowledge, and are left alone.
const LAYOUT_WORDS = new Set(
  "top bottom left right center start end middle baseline stretch between around evenly xs sm md lg xl 2xl default primary secondary tertiary destructive outline ghost link muted subtle solid soft horizontal vertical row column asc desc true false none auto a b c d e".split(
    " ",
  ),
);
// A value worth a single home looks like an identifier: a status, role, kind or code.
const TOKEN = String.raw`(?:"[\w.:/@-]{1,60}"|'[\w.:/@-]{1,60}')`;
const COMPARE = "(?:===|!==|==|!=)";
const PROPERTY_FIRST = new RegExp(String.raw`\.([A-Za-z_]\w*)\s*${COMPARE}\s*${TOKEN}`, "g");
const LITERAL_FIRST = new RegExp(
  String.raw`${TOKEN}\s*${COMPARE}\s*[\w$.?]*\.([A-Za-z_]\w*)\b`,
  "g",
);
const TYPE_KEYS = /\b(?:Pick|Omit|Exclude|Extract|Record)<[^<>;]*$/;
const DECLARATION = /\b(?:interface|abstract\s+class)\s+([A-Z]\w*)/g;
const IMPLEMENTS = /\bimplements\s+([\w\s,.<>]+?)\s*[{(]/g;
const EXTENDS = /\bclass\s+\w+(?:<[^>]*>)?\s+extends\s+([A-Z]\w*)/g;

function fail(message) {
  console.error(`design-check: ${message}`);
  process.exit(2);
}

function readJson(path, fallback) {
  if (!existsSync(path)) {
    return fallback;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return fail(`${path} is not valid JSON: ${error.message}`);
  }
}

// `**` crosses folders, `*` and `?` stay inside one, `{a,b}` is either.
function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      out += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") {
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else if (char === "{") {
      const end = glob.indexOf("}", i);
      const options = glob
        .slice(i + 1, end)
        .split(",")
        .map((option) => option.replace(/[.+^$()|[\]\\]/g, "\\$&"));
      out += `(?:${options.join("|")})`;
      i = end;
    } else {
      out += char.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}

function matcher(globs) {
  const patterns = (globs ?? []).map(globToRegExp);
  return (path) => patterns.some((pattern) => pattern.test(path));
}

function parseArgs(argv) {
  const files = [];
  let mode = "check";
  let base = null;
  let collecting = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--update" || arg === "--init") {
      mode = arg.slice(2);
      collecting = false;
    } else if (arg === "--base") {
      base = argv[++i] ?? fail("--base needs a git ref");
      collecting = false;
    } else if (arg === "--files") {
      collecting = true;
    } else if (collecting) {
      files.push(arg.replaceAll("\\", "/"));
    } else {
      fail(`unknown argument ${arg}`);
    }
  }
  return { mode, base, files: collecting ? files : null };
}

/** The baseline's rules and their entries, without the developer's acceptance notes. */
function ruleEntries(baseline) {
  return Object.entries(baseline).filter(([rule]) => rule !== ACCEPTED);
}

// An entry added or raised since the base needs a reason the developer wrote in this change; a
// reason already on the base would excuse every later raise.
function raisedSince(base, baselinePath, baseline) {
  const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
  if (git("rev-parse", "--verify", "--quiet", `${base}^{commit}`).status !== 0) {
    fail(`unknown base ${base} (fetch it, e.g. checkout with fetch-depth: 0)`);
  }
  // Loosening a rule removes findings without touching the baseline: show the reviewer.
  if (git("diff", "--quiet", base, "--", CONFIG_FILE).status === 1) {
    console.log(`! ${CONFIG_FILE} changed since ${base}: review the rule changes.`);
  }
  const shown = git("show", `${base}:${baselinePath}`);
  if (shown.status !== 0) {
    return 0;
  }
  let was;
  try {
    was = JSON.parse(shown.stdout);
  } catch {
    return 0;
  }
  let raised = 0;
  for (const [rule, entries] of ruleEntries(baseline)) {
    for (const [key, now] of Object.entries(entries)) {
      const before = was[rule]?.[key];
      if (before !== undefined && now <= before) {
        continue;
      }
      const label = `${rule} ${key}`;
      const reason = String(baseline[ACCEPTED]?.[label] ?? "").trim();
      if (reason !== "" && reason !== String(was[ACCEPTED]?.[label] ?? "").trim()) {
        console.log(`! accepted on purpose: ${label}: ${reason}`);
      } else {
        console.error(
          `✗ baseline raised since ${base}: ${label} (${before ?? "absent"} → ${now}). Only the developer accepts a finding, with a reason under "${ACCEPTED}".`,
        );
        raised++;
      }
    }
  }
  return raised;
}

function trackedFiles() {
  try {
    const out = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return out.split("\0").filter(Boolean);
  } catch {
    return fail("git ls-files failed; run it from the repository root.");
  }
}

function lineCount(text) {
  if (text === "") {
    return 0;
  }
  const lines = text.split("\n").length;
  return text.endsWith("\n") ? lines - 1 : lines;
}

function sizeFindings(config, sources) {
  const findings = [];
  for (const rule of config.size ?? []) {
    const inRule = matcher(rule.include ?? ["**"]);
    for (const [path, text] of sources) {
      const lines = lineCount(text);
      if (inRule(path) && lines > rule.max) {
        findings.push({
          rule: "size",
          key: `${rule.name}:${path}`,
          count: lines,
          files: [path],
          message: `${path} has ${lines} lines (${rule.name} limit ${rule.max}). It may not grow: put new behaviour in its own file, by reason to change [SRP]`,
        });
      }
    }
  }
  return findings;
}

function oneHomeFindings(config, sources) {
  const options = config.oneHome ?? {};
  const minItems = options.minItems ?? 3;
  const ignored = new Set(
    (options.ignore ?? []).map((list) => [...new Set(list)].sort().join(",")),
  );
  const words = new Set([...LAYOUT_WORDS, ...(options.ignoreWords ?? [])]);
  const list = new RegExp(String.raw`${TOKEN}(?:\s*[,|]\s*${TOKEN}){${minItems - 1},}`, "g");
  const token = new RegExp(TOKEN, "g");
  const homes = new Map();
  for (const [path, text] of sources) {
    for (const match of text.matchAll(list)) {
      // Key lists of a type helper (`Pick<T, "a" | "b">`) name fields, not domain values.
      if (TYPE_KEYS.test(text.slice(Math.max(0, match.index - 80), match.index))) {
        continue;
      }
      const values = [...new Set(match[0].match(token).map((value) => value.slice(1, -1)))].sort();
      const key = values.join(",");
      if (
        values.length < minItems ||
        ignored.has(key) ||
        values.every((value) => words.has(value))
      ) {
        continue;
      }
      if (!homes.has(key)) {
        homes.set(key, new Set());
      }
      homes.get(key).add(path);
    }
  }
  const findings = [];
  for (const [key, paths] of homes) {
    if (paths.size > 1) {
      const files = [...paths].sort();
      findings.push({
        rule: "one-home",
        key,
        count: files.length,
        files,
        message: `[${key.split(",").join(", ")}] is written out in ${files.length} files: ${files.join(", ")}. Give it one home and import it; derive SQL checks and unions from it [DRY]`,
      });
    }
  }
  return findings;
}

function branchingFindings(config, sources) {
  const max = config.branching?.max ?? 8;
  const findings = [];
  for (const [path, text] of sources) {
    const counts = new Map();
    for (const pattern of [PROPERTY_FIRST, LITERAL_FIRST]) {
      for (const match of text.matchAll(pattern)) {
        counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
      }
    }
    for (const [property, count] of counts) {
      if (count > max) {
        findings.push({
          rule: "branching",
          key: `${path}#${property}`,
          count,
          files: [path],
          message: `${path} compares .${property} with a literal ${count} times (limit ${max}). Dispatch once: an exhaustive switch or a Record keyed by the union [OCP]`,
        });
      }
    }
  }
  return findings;
}

function singleImplementationFindings(config, sources, allSources) {
  const allowed = matcher(config.singleImplementation?.allow ?? []);
  const declared = new Map();
  for (const [path, text] of sources) {
    for (const match of text.matchAll(DECLARATION)) {
      if (!allowed(path)) {
        declared.set(match[1], path);
      }
    }
  }
  // Test fakes count: a port with a fake has two implementations.
  const implementations = new Map();
  const count = (name) => implementations.set(name, (implementations.get(name) ?? 0) + 1);
  for (const [, text] of allSources) {
    for (const match of text.matchAll(IMPLEMENTS)) {
      for (const name of match[1].replace(/<[^>]*>/g, "").split(",")) {
        count(name.trim().split(".").pop());
      }
    }
    for (const match of text.matchAll(EXTENDS)) {
      count(match[1]);
    }
  }
  const findings = [];
  for (const [name, path] of declared) {
    if (implementations.get(name) === 1) {
      findings.push({
        rule: "single-impl",
        key: `${name}@${path}`,
        count: 1,
        files: [path],
        message: `${name} (${path}) has one implementation and is not a port. Inline it, or move it where ports live if it is an I/O boundary [YAGNI]`,
      });
    }
  }
  return findings;
}

function forbidFindings(config, sources) {
  const findings = [];
  for (const rule of config.forbid ?? []) {
    const inRule = matcher(rule.include ?? ["**"]);
    const pattern = new RegExp(rule.pattern, "g");
    for (const [path, text] of sources) {
      if (!inRule(path)) {
        continue;
      }
      const hits = [...text.matchAll(pattern)].length;
      if (hits > 0) {
        findings.push({
          rule: "forbid",
          key: `${rule.name}:${path}`,
          count: hits,
          files: [path],
          message: `${path}: ${rule.message} (${hits}x)${rule.principle ? ` [${rule.principle}]` : ""}`,
        });
      }
    }
  }
  return findings;
}

function collect(config) {
  const extensions = config.extensions ?? DEFAULT_EXTENSIONS;
  const excluded = matcher([...DEFAULT_EXCLUDE, ...(config.exclude ?? [])]);
  const code = trackedFiles().filter((path) => extensions.some((ext) => path.endsWith(ext)));
  const allSources = new Map();
  for (const path of code) {
    if (existsSync(path)) {
      allSources.set(path, readFileSync(path, "utf8"));
    }
  }
  const sources = new Map([...allSources].filter(([path]) => !excluded(path)));
  return [
    ...sizeFindings(config, sources),
    ...oneHomeFindings(config, sources),
    ...branchingFindings(config, sources),
    ...singleImplementationFindings(config, sources, allSources),
    ...forbidFindings(config, sources),
  ];
}

function toBaseline(findings) {
  const baseline = {};
  for (const finding of findings) {
    baseline[finding.rule] ??= {};
    baseline[finding.rule][finding.key] = finding.count;
  }
  for (const rule of Object.keys(baseline)) {
    baseline[rule] = Object.fromEntries(
      Object.entries(baseline[rule]).sort(([a], [b]) => a.localeCompare(b)),
    );
  }
  return baseline;
}

function main() {
  const { mode, base, files } = parseArgs(process.argv.slice(2));
  if (!existsSync(CONFIG_FILE)) {
    console.log(`design-check: no ${CONFIG_FILE}; nothing to check.`);
    return;
  }
  const config = readJson(CONFIG_FILE, {});
  const baselinePath = config.baseline ?? "context/design-baseline.json";
  const findings = collect(config);

  if (mode === "init") {
    // An empty baseline (a template synced into a repository that already has code) may be filled.
    const held = ruleEntries(readJson(baselinePath, {})).some(
      ([, entries]) => Object.keys(entries).length > 0,
    );
    if (held) {
      fail(
        `${baselinePath} already holds findings; --init only records a first baseline. Use --update to lower it.`,
      );
    }
    writeFileSync(baselinePath, `${JSON.stringify(toBaseline(findings), null, 2)}\n`);
    console.log(`design-check: recorded ${findings.length} existing findings in ${baselinePath}.`);
    return;
  }

  const baseline = readJson(baselinePath, {});
  const fresh = [];
  const improved = [];
  for (const finding of findings) {
    const allowed = baseline[finding.rule]?.[finding.key];
    if (allowed === undefined || finding.count > allowed) {
      fresh.push({ ...finding, allowed });
    }
  }
  const current = toBaseline(findings);
  for (const [rule, entries] of ruleEntries(baseline)) {
    for (const [key, allowed] of Object.entries(entries)) {
      const now = current[rule]?.[key];
      if (now === undefined || now < allowed) {
        improved.push(`${rule} ${key}: ${allowed} → ${now ?? 0}`);
      }
    }
  }

  if (mode === "update") {
    // Lower only: keep every baseline entry at the smaller of then and now, drop the resolved.
    const lowered = {};
    for (const [rule, entries] of ruleEntries(baseline)) {
      for (const [key, allowed] of Object.entries(entries)) {
        const now = current[rule]?.[key];
        if (now !== undefined) {
          lowered[rule] ??= {};
          lowered[rule][key] = Math.min(now, allowed);
        }
      }
    }
    // A reason stays while its entry does: CI reads it against the base.
    const reasons = Object.entries(baseline[ACCEPTED] ?? {}).filter(([label]) => {
      const [rule, ...key] = label.split(" ");
      return lowered[rule]?.[key.join(" ")] !== undefined;
    });
    if (reasons.length > 0) {
      lowered[ACCEPTED] = Object.fromEntries(reasons);
    }
    writeFileSync(baselinePath, `${JSON.stringify(lowered, null, 2)}\n`);
    console.log(`design-check: baseline lowered (${improved.length} improvements locked in).`);
  } else if (improved.length > 0) {
    console.log(
      `design-check: ${improved.length} improvements; run with --update to lock them in:`,
    );
    for (const line of improved) {
      console.log(`  ↓ ${line}`);
    }
  }

  const raised = base ? raisedSince(base, baselinePath, baseline) : 0;
  const touched = files ? new Set(files) : null;
  const reported = touched
    ? fresh.filter((finding) => finding.files.some((path) => touched.has(path)))
    : fresh;
  if (reported.length === 0 && raised === 0) {
    console.log(`design-check: ${findings.length} findings, none new or grown.`);
    return;
  }
  for (const finding of reported) {
    const was = finding.allowed === undefined ? "new" : `was ${finding.allowed}`;
    console.error(`✗ ${finding.rule} (${was}): ${finding.message}`);
  }
  console.error(
    `design-check: ${reported.length} new or grown, ${raised} raised in the baseline. Fix the design. If it should stay, stop and ask the developer: only they accept a finding, in ${baselinePath} with a reason under "${ACCEPTED}".`,
  );
  process.exit(1);
}

main();
