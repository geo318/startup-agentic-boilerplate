// Shared by the project's Stop hook and the standalone plugin: finds existing code this session
// removed or rewrote that the agent's final message does not name. It cannot know what the person
// asked for; it makes sure that nothing goes without being said, and sends the agent back once to
// undo what was not asked for. It never asks the person anything.
//
// Compared with the session's first guarded call (preserve-work.mjs records it), and only for
// files this session's own tool calls touched, so a pull, another branch or somebody else's edit
// is not blamed on it. Not seen: files a script wrote, files untracked at the start, a removed
// method or line inside a file under MIN_LINES. Anything unreadable skips the check.
//
// Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { bareCommand, segments, sessionBase } from "./preserve-work.mjs";

const MIN_LINES = 20;
const MAX_SHOWN = 30;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const NOT_CODE =
  /\.(?:md|mdx|txt|lock|snap|svg)$|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|bun\.lockb)$/i;
// A named function, class or type at any depth, and a top-level constant.
const DECLARATION =
  /^\s*(?:(?:export|default|declare|abstract|async|public|private|protected|internal|static|final|pub(?:\([\w ]+\))?)\s+)*(?:function\*?|class|interface|enum|type|struct|trait|def|fn|func(?:\s+\([^)]*\))?|fun|module)\s+(?:self\.)?([A-Za-z_$][\w$]*)|^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/;

function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : "";
}

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

// The real path, also of a file that is gone: macOS reaches /private/var through /var,
// and Windows a long folder name through its short one (RUNNER~1), which only `native` expands.
function real(path) {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

// Files a shell command deletes, moves or edits in place.
function shellTargets(command, cwd) {
  const found = [];
  let dir = cwd;
  for (const tokens of segments(command)) {
    if (tokens[0] === "cd" && tokens.length === 2) {
      dir = resolve(dir, tokens[1]);
      continue;
    }
    let [name = "", ...args] = bareCommand(tokens);
    if (name === "git" && ["rm", "mv"].includes(args[0])) {
      [name, ...args] = args;
    }
    const inPlace = ["sed", "perl"].includes(name) && args.some((arg) => /^-\w*i/.test(arg));
    if (inPlace || ["rm", "unlink", "mv", "truncate"].includes(name)) {
      found.push(...args.filter((arg) => !arg.startsWith("-")).map((arg) => resolve(dir, arg)));
    }
    for (const [index, token] of tokens.entries()) {
      const target = /^\d*>(?!>|&)(.*)$/.exec(token);
      if (target && (target[1] || tokens[index + 1])) {
        found.push(resolve(dir, target[1] || tokens[index + 1]));
      }
    }
  }
  return found;
}

function patchTargets(text, cwd) {
  return [...text.matchAll(/^\*\*\* (?:Update|Delete) File: (.+)$/gm)].map(([, file]) =>
    resolve(cwd, file.trim()),
  );
}

// One transcript line, from Claude Code or a Codex rollout, as the paths its tool calls touch.
function touchedBy(entry, cwd) {
  const dir = typeof entry?.cwd === "string" ? entry.cwd : cwd;
  const content = entry?.message?.content;
  if (Array.isArray(content)) {
    return content
      .filter((item) => item?.type === "tool_use")
      .flatMap(({ name, input }) => {
        const file = input?.file_path ?? input?.notebook_path;
        if (EDIT_TOOLS.has(name) && typeof file === "string") {
          return [resolve(dir, file)];
        }
        return name === "Bash" && typeof input?.command === "string"
          ? shellTargets(input.command, dir)
          : [];
      });
  }
  const call = entry?.type === "response_item" ? entry.payload : null;
  if (!["function_call", "custom_tool_call", "local_shell_call"].includes(call?.type)) {
    return [];
  }
  let args = call.input ?? call.action ?? call.arguments ?? "";
  try {
    args = typeof args === "string" ? JSON.parse(args) : args;
  } catch {
    // A patch arrives as plain text.
  }
  const raw = typeof args === "string" ? args : (args?.command ?? args?.cmd ?? args?.input ?? "");
  const command = Array.isArray(raw) ? String(raw.at(-1) ?? "") : String(raw);
  const workdir = args?.workdir ?? args?.working_directory;
  const at = typeof workdir === "string" ? resolve(dir, workdir) : dir;
  return command.includes("*** Begin Patch")
    ? patchTargets(command, at)
    : shellTargets(command, at);
}

// The session's transcript and those of its subagents, which Claude Code keeps beside it.
function transcripts(path) {
  const nested = join(path.replace(/\.jsonl$/, ""), "subagents");
  try {
    const names = readdirSync(nested).filter((name) => name.endsWith(".jsonl"));
    return [path, ...names.map((name) => join(nested, name))];
  } catch {
    return [path];
  }
}

function touchedPaths(transcript, root) {
  const touched = new Set();
  for (const file of transcripts(transcript)) {
    for (const line of read(file).split("\n").filter(Boolean)) {
      try {
        for (const path of touchedBy(JSON.parse(line), root)) {
          touched.add(relative(root, real(path)).replaceAll("\\", "/"));
        }
      } catch {
        // A torn line; the rest still counts.
      }
    }
  }
  return touched;
}

function declarations(text) {
  const names = new Set();
  for (const line of text.split("\n")) {
    const match = DECLARATION.exec(line);
    if (match) {
      names.add(match[1] ?? match[2]);
    }
  }
  return names;
}

// Every removal or rewrite of code that existed at `base`: [{ path, what, says, lines }]. `says`
// are the words of which the final message has to use one.
function changesSince(root, base, touched) {
  const isTouched = (path) =>
    touched.has(path) ||
    path.split("/").some((_, at, parts) => touched.has(parts.slice(0, at).join("/")));
  const rows = git(
    root,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--numstat",
    "-z",
    base,
    "--",
  )
    .split("\0")
    .filter(Boolean)
    .map((row) => row.split("\t"));
  const untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z").split("\0");
  const before = (path) => declarations(git(root, "cat-file", "blob", `${base}:${path}`));
  const now = (path) => declarations(read(join(root, path)));
  // A name another changed file did not declare before only moved there.
  const arrived = new Set();
  for (const path of [...rows.map((row) => row[2]), ...untracked]) {
    if (path && !NOT_CODE.test(path)) {
      const old = before(path);
      for (const name of now(path)) {
        if (!old.has(name)) {
          arrived.add(name);
        }
      }
    }
  }
  const deleted = new Set(
    git(root, "diff", "--no-renames", "--name-only", "--diff-filter=D", "-z", base, "--").split(
      "\0",
    ),
  );
  const found = [];
  for (const [, removed, path] of rows) {
    if (removed === "0" || NOT_CODE.test(path) || !isTouched(path)) {
      continue;
    }
    const file = [path, basename(path)];
    if (deleted.has(path)) {
      found.push({ path, what: "deleted or moved", says: file });
      continue;
    }
    const kept = now(path);
    for (const name of before(path)) {
      if (!kept.has(name) && !arrived.has(name)) {
        found.push({ path, what: `\`${name}\` is gone`, says: [name] });
      }
    }
    if (Number(removed) >= MIN_LINES) {
      const lines = Number(removed);
      found.push({ path, what: `${lines} existing lines removed or rewritten`, says: file, lines });
    }
  }
  return found;
}

function mentions(message, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`).test(message);
}

// The text to send the agent back with, or null. Each finding counts once per session, whether
// the message named it or not; a file that loses MIN_LINES more counts again.
export function silentChanges(cwd, payload) {
  const message = payload.last_assistant_message;
  const base = sessionBase(cwd, payload.session_id);
  if (!base || typeof message !== "string" || typeof payload.transcript_path !== "string") {
    return null;
  }
  const root = real(git(cwd, "rev-parse", "--show-toplevel").trim() || cwd);
  const touched = touchedPaths(payload.transcript_path, root);
  if (touched.size === 0) {
    return null;
  }
  const store = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "agent-silent-change",
  ).trim();
  const known = read(store).split("\n").filter(Boolean);
  const key = ({ path, what, lines }) =>
    `${payload.session_id}\t${path}\t${lines ? "lines" : what}\t`;
  const seen = ({ lines = 0, ...finding }) =>
    known.some((entry) => {
      const start = key({ ...finding, lines });
      return entry.startsWith(start) && lines < Number(entry.slice(start.length)) + MIN_LINES;
    });
  const fresh = changesSince(root, base, touched).filter((finding) => !seen(finding));
  if (fresh.length === 0) {
    return null;
  }
  const entries = fresh.map((finding) => `${key(finding)}${finding.lines ?? 0}`);
  writeFileSync(store, `${[...known, ...entries].slice(-1000).join("\n")}\n`);
  const silent = fresh.filter(({ says }) => !says.some((word) => mentions(message, word)));
  if (silent.length === 0) {
    return null;
  }
  const more = silent.length - MAX_SHOWN;
  return [
    "You changed or removed existing code and your final message does not say so:",
    ...silent.slice(0, MAX_SHOWN).map(({ path, what }) => `  ${path}  ${what}`),
    ...(more > 0 ? [`  … ${more} more`] : []),
    "For each: did the user ask for it, or agree to it in this conversation? If not, put your own edit back (never someone else's) and offer it as a suggestion. If so, keep it. Then repeat your final message and name each one you kept, with why. Do not ask for approval of what was already asked for.",
  ].join("\n");
}
