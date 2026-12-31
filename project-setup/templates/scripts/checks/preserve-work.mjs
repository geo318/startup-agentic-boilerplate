// Shared by the project hooks and the standalone plugin. No model or transcript trust.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// ponytail: heuristic shell parsing (heredocs dropped, a quoted string kept as one unquoted token,
// split on operators outside quotes, `cd` followed). It catches ordinary commands, not obfuscation;
// git hooks and CI are the backstop.
export function segments(command) {
  const text = command.replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\s*\1\b/g, "");
  const found = [];
  let tokens = [];
  let token = null;
  let quote = "";
  let quoteAt = -1;
  const endToken = () => {
    if (token !== null) {
      tokens.push(token);
    }
    token = null;
  };
  const endSegment = () => {
    endToken();
    if (tokens.length > 0) {
      found.push(tokens);
    }
    tokens = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote !== "") {
      if (char === quote) {
        quote = "";
      } else {
        token += char === "\\" && quote === '"' ? (text[++index] ?? "") : char;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
      quoteAt = index;
      token ??= "";
    } else if (char === "#" && token === null) {
      // A comment runs to the end of the line; its apostrophes open no quote.
      index = text.includes("\n", index) ? text.indexOf("\n", index) - 1 : text.length;
    } else if (char === "\\") {
      token = (token ?? "") + (text[++index] ?? "");
    } else if (char === ";" || char === "|" || char === "\n" || text.startsWith("&&", index)) {
      endSegment();
      index += char === "&" ? 1 : 0;
    } else if (/\s/.test(char)) {
      endToken();
    } else {
      token = (token ?? "") + char;
    }
  }
  // An unclosed quote would hide the rest of the command: read that quote as a plain character.
  if (quote !== "") {
    return segments(text.slice(0, quoteAt) + text.slice(quoteAt + 1));
  }
  endSegment();
  return found;
}

export function gitCall(tokens, cwd) {
  const at = tokens.indexOf("git");
  if (at === -1) {
    return null;
  }
  let dir = cwd;
  let index = at + 1;
  while (index < tokens.length && tokens[index].startsWith("-")) {
    if (tokens[index] === "-C") {
      dir = resolve(dir, tokens[index + 1] ?? ".");
    }
    index += tokens[index] === "-C" || tokens[index] === "-c" ? 2 : 1;
  }
  return { sub: tokens[index], args: tokens.slice(index + 1), dir };
}

const RUNNERS = new Set(["sudo", "env", "exec", "time", "npx", "bunx", "rtk", "command"]);
// `FOO=1 npx -y vercel --prod` is `vercel --prod`.
export function bareCommand(tokens) {
  let rest = tokens;
  while (rest.length > 0) {
    if (/^\w+=/.test(rest[0]) || RUNNERS.has(rest[0])) {
      rest = rest.slice(rest[0] === "rtk" && rest[1] === "proxy" ? 2 : 1);
      while (rest[0]?.startsWith("-")) {
        rest = rest.slice(1);
      }
    } else if ((rest[0] === "pnpm" || rest[0] === "yarn") && rest[1] === "dlx") {
      rest = rest.slice(2);
    } else {
      return rest;
    }
  }
  return rest;
}

const SCRATCH =
  /^(?:\.\/)?(?:[\w.-]+\/)*(?:node_modules|dist|build|out|coverage|\.next|\.turbo|\.cache|tmp|temp)\/?$|^\/tmp\/|^\$\{?TMPDIR/;
const CONTROL =
  /(?:^|\/)(?:\.claude\/(?:agent-guard|settings(?:\.local)?)\.json|\.codex\/(?:hooks\.json|config\.toml)|\.githooks\/.*|scripts\/checks\/(?:agent-guard|agent-stop|preserve-work|test-proof)\.mjs|plugins\/agent-guard\/(?:scripts|hooks)\/.*)$/;
const TEST = /(?:^|\/)(?:__tests__|tests?|spec|e2e)\/|(?:[._](?:test|spec)\.|\/test_|^test_)/;
const ASSERT = /\b(?:expect|assert(?:\.\w+)?|require\.\w+|self\.assert\w+)\s*\(|^\s*assert\s+/gm;
const ask = (reason, rule = "preserve-work") => [
  "ask",
  rule,
  `${reason}. Proceed only with explicit user approval for this change. Do not bypass the guard.`,
];

// A caution for the agent, not a prompt for the person: see cautionOnce.
export const warn = (reason, check, rule = "preserve-work") => [
  "warn",
  rule,
  `${reason}. ${check} This is a caution for you, not a refusal, so do not ask the user about it. If the command is part of what they asked for, run exactly the same command again and it goes through.`,
];
const CHECK_WORK =
  "Check first (`git status`) that no uncommitted work, yours or someone else's, is lost; commit or copy it if so.";

function git(cwd, ...args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : null;
}

// Only exempt disposable paths outside tracked work, even in a checkout under /tmp.
function scratch(path, cwd) {
  if (!SCRATCH.test(path) || path.split("/").includes("..")) {
    return false;
  }
  const root = git(cwd, "rev-parse", "--show-toplevel")?.trim();
  if (!root) {
    return false;
  }
  if (!path.startsWith("/")) {
    return git(cwd, "ls-files", "--", path) === "";
  }
  const absolute = resolve(cwd, path);
  if (absolute === root || root.startsWith(`${absolute}/`)) {
    return false;
  }
  return !absolute.startsWith(`${root}/`) && !existsSync(absolute);
}

export function shellRisks(tokens, cwd, depth = 0) {
  const [exe = "", ...args] = bareCommand(tokens);
  const name = exe.split("/").pop();
  if (/^(?:ba|z|da|k)?sh$/.test(name) && /^-\w*c$/.test(args[0]) && depth < 4) {
    return segments(args[1] ?? "").flatMap((part) => shellRisks(part, cwd, depth + 1));
  }
  if (
    (["rm", "unlink", "rmdir", "truncate"].includes(name) &&
      args.some(
        (arg, i) => (!arg.startsWith("-") || args.slice(0, i).includes("--")) && !scratch(arg, cwd),
      )) ||
    (name === "find" && (args.includes("-delete") || args.includes("rm"))) ||
    (name === "xargs" && args.includes("rm"))
  ) {
    return [ask("This can delete or truncate existing files", "one-way-delete")];
  }
  // Kept until the end, so a caution never hides something that must ask.
  const warnings = [];
  // Common shell writes that bypass Edit and Write.
  for (const [i, token] of tokens.entries()) {
    const redirect = /^\d*>(?!>)(.*)$/.exec(token);
    const target = redirect && (redirect[1] || tokens[i + 1]);
    if (target && CONTROL.test(target)) {
      return [ask("This can change the safeguards themselves")];
    }
    if (target && regularFile(resolve(cwd, target))) {
      warnings.push(warn("Shell redirection can overwrite existing work", CHECK_WORK));
    }
  }
  if (
    (["tee", "cp", "mv"].includes(name) ||
      (["sed", "perl"].includes(name) && args.some((arg) => /^-\w*i/.test(arg)))) &&
    args.some((arg) => CONTROL.test(arg))
  ) {
    return [ask("This can change the safeguards themselves")];
  }
  const destination = args.at(-1);
  if (["tee", "cp", "mv"].includes(name) && destination && regularFile(resolve(cwd, destination))) {
    warnings.push(warn("This can overwrite an existing file", CHECK_WORK));
  }
  if (name !== "git") {
    return warnings;
  }
  if (args.some((arg) => /^(?:agentguard\.approvedTree|core\.hooksPath)(?:=|$)/i.test(arg))) {
    return [ask("Only the user can approve a guarded commit or change the Git hooks")];
  }
  const { sub, args: flags } = gitCall([name, ...args], cwd);
  const has = (...options) => options.some((option) => flags.includes(option));
  const force = has("--force") || flags.some((arg) => /^-[a-zA-Z]*f/.test(arg));
  // What Git cannot bring back asks the person.
  if (
    (sub === "reset" && has("--hard", "--merge", "--keep")) ||
    (sub === "clean" && !has("--dry-run") && !flags.some((arg) => /^-[a-zA-Z]*n/.test(arg))) ||
    (sub === "stash" && ["clear", "drop"].includes(flags[0])) ||
    (sub === "worktree" && flags[0] === "remove" && force) ||
    (sub === "rm" && force)
  ) {
    return [ask(`git ${sub} can discard existing work`)];
  }
  // Routine steps that lose work only when done carelessly caution the agent.
  if (
    (sub === "restore" && (!has("-S", "--staged") || has("-W", "--worktree", "-SW", "-WS"))) ||
    (sub === "checkout" &&
      (force ||
        has("--", ".") ||
        flags.some((arg) => !arg.startsWith("-") && existsSync(resolve(cwd, arg))))) ||
    (sub === "switch" && (force || has("--discard-changes"))) ||
    (sub === "branch" && (has("-D") || (force && has("-d", "--delete")))) ||
    (sub === "rm" && !has("--dry-run", "-n"))
  ) {
    if (flags.some((arg) => CONTROL.test(arg))) {
      return [ask("This can change the safeguards themselves")];
    }
    warnings.push(warn(`git ${sub} can discard existing work`, CHECK_WORK));
  }
  return warnings;
}

function editRisk(path, before, after) {
  if (CONTROL.test(path)) {
    return ask("This edits the safeguards themselves");
  }
  const skip =
    /\b(?:it|test|describe|suite)\.(?:skip|only|fixme)\b|@pytest\.mark\.(?:skip|xfail)\b|\bpytest\.skip\(|\bt\.Skip(?:Now|f)?\(|#\[ignore\b|@(?:Disabled|Ignore)\b/g;
  if (TEST.test(path) && (after.match(skip)?.length ?? 0) > (before.match(skip)?.length ?? 0)) {
    return ask("This skips or focuses tests");
  }
  if (!before.trim()) {
    return null;
  }
  if (!after.trim() || (before.split("\n").length >= 21 && after.length < before.length / 2)) {
    return ask("This removes most or all of an existing block");
  }
  const assertions = (text) =>
    text
      .split("\n")
      .filter((line) => !/^\s*(?:\/\/|#|\*|\/\*)/.test(line))
      .join("\n")
      .match(ASSERT)?.length ?? 0;
  if (TEST.test(path) && assertions(before) > assertions(after)) {
    return ask("This removes test assertions");
  }
  return null;
}

function regularFile(path) {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function read(path) {
  try {
    return regularFile(path) ? readFileSync(path, "utf8") : "";
  } catch {
    return "";
  }
}

function sessionFile(cwd, id) {
  if (!id) {
    return null;
  }
  const dir = git(cwd, "rev-parse", "--absolute-git-dir")?.trim();
  return (
    dir && join(dir, `agent-preserve-${createHash("sha256").update(String(id)).digest("hex")}`)
  );
}

// The hook output that reaches the agent before a command runs is a deny. So a caution denies a
// command once per agent and lets the repeat through. True when this is the first time.
export function cautionOnce(payload, cwd) {
  const file = sessionFile(cwd, JSON.stringify(["caution", payload.session_id, payload.agent_id]));
  // The command alone: a retry may carry a new description.
  const input = payload.tool_input;
  const call = JSON.stringify([payload.tool_name, input?.command ?? input]);
  const key = createHash("sha256").update(call).digest("hex");
  if (!file || read(file).split("\n").includes(key)) {
    return false;
  }
  try {
    appendFileSync(file, `${key}\n`);
    return true;
  } catch {
    return false; // Cannot remember it: let the command run instead of refusing it forever.
  }
}

// stash create records tracked files (including uncommitted work) without updating
// refs/stash, changing the working tree, or adding untracked files to the index.
function remember(cwd, id) {
  const file = sessionFile(cwd, id);
  if (!file || existsSync(file)) {
    return;
  }
  const tree = git(
    cwd,
    "-c",
    "user.name=Guard",
    "-c",
    "user.email=guard@localhost",
    "stash",
    "create",
  );
  const base = tree?.trim() || git(cwd, "rev-parse", "--verify", "HEAD")?.trim();
  if (base) {
    try {
      writeFileSync(file, base, { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") {
        throw error;
      }
    }
  }
}

export function protectWork(payload, cwd) {
  remember(cwd, payload.session_id);
  if (payload.session_id && payload.agent_id) {
    remember(cwd, workerKey(payload));
  }
  const input = payload.tool_input ?? {};
  const tool = payload.tool_name;
  const command =
    typeof input === "string" ? input : (input.command ?? input.patch ?? input.cmd ?? "");
  const risks = [];
  if (
    typeof command === "string" &&
    (tool === "apply_patch" || command.includes("*** Begin Patch"))
  ) {
    for (const section of command.split(/^\*\*\* (?=(?:Add|Update|Delete) File: )/m)) {
      const [header, ...lines] = section.split(/\r?\n/);
      if (header.startsWith("Delete File: ")) {
        return [ask("This patch deletes a file")];
      }
      const path = header.match(/^(?:Add|Update) File: (.+)/)?.[1];
      if (!path) {
        continue;
      }
      const delta = (prefix) =>
        lines
          .filter((line) => line.startsWith(prefix))
          .map((line) => line.slice(1))
          .join("\n");
      risks.push(editRisk(path.replaceAll("\\", "/"), delta("-"), delta("+")));
      if (lines.some((line) => line.startsWith("*** Move to: ") && CONTROL.test(line.slice(13)))) {
        risks.push(ask("This replaces a safeguard"));
      }
    }
  } else if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool)) {
    const path = String(input.file_path ?? input.notebook_path ?? "").replaceAll("\\", "/");
    if (tool === "NotebookEdit" && input.edit_mode === "delete") {
      return [ask("This deletes a notebook cell")];
    }
    if (tool === "Write") {
      risks.push(editRisk(path, read(resolve(cwd, path)), input.content ?? ""));
    } else {
      for (const edit of input.edits ?? [input]) {
        risks.push(editRisk(path, edit.old_string ?? "", edit.new_string ?? ""));
      }
    }
  }
  return risks.filter(Boolean).slice(0, 1);
}

function workerKey(payload) {
  return JSON.stringify([payload.session_id, payload.agent_id]);
}

// The commit that holds the tracked files as they were at the session's first guarded call.
export function sessionBase(cwd, id) {
  const file = sessionFile(cwd, id);
  const base = file ? read(file).trim() : "";
  return /^[0-9a-f]{40,64}$/.test(base) ? base : "";
}

// Check before the green cache and the clean-tree shortcut. A commit on the
// default branch can leave both unchanged from a previous successful stop.
export function checkLoss(cwd, payload) {
  const worker = payload.hook_event_name === "SubagentStop" && payload.agent_id;
  const file = sessionFile(cwd, worker ? workerKey(payload) : payload.session_id);
  const base = file && read(file).trim();
  if (!base || !/^[0-9a-f]{40,64}$/.test(base)) {
    return null;
  }
  cwd = git(cwd, "rev-parse", "--show-toplevel")?.trim() || cwd;
  const losses = lossesBetween(cwd, base);
  if (!losses.length) {
    return null;
  }
  return [
    "Review possible loss of existing work before finishing:",
    ...losses.slice(0, 30),
    "Check the user's explicit request. Restore only your own unintended changes. Preserve other people's edits. Disclose authorized removals or ask about unresolved ones.",
  ].join("\n");
}

// The commit check compares immutable trees. Unstaged edits cannot cover up a staged loss.
function lossesBetween(cwd, base, tree) {
  const diff = (...options) =>
    git(
      cwd,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "-M",
      "-z",
      ...options,
      base,
      ...(tree ? [tree] : []),
      "--",
    );
  const deleted = diff("--name-only", "--diff-filter=DT");
  const modified = diff("--numstat", "--diff-filter=MR");
  if (deleted === null || modified === null) {
    return ["Could not verify tracked work against its baseline."];
  }
  const losses = deleted
    .split("\0")
    .filter(Boolean)
    .map((path) => `deleted ${JSON.stringify(path)} (or changed file type)`);
  // With --numstat -z, a rename has an empty path followed by two NUL-delimited names.
  const fields = modified.split("\0").values();
  for (const entry of fields) {
    if (!entry) {
      continue;
    }
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(entry);
    const [, added, removed, name] = match ?? [];
    const original = name === "" ? fields.next().value : name;
    const path = name === "" ? fields.next().value : name;
    if (!original || !path) {
      return ["Could not parse the Git changes."];
    }
    const net = Number(removed) - Number(added);
    const testPath = TEST.test(original) ? original : path;
    const test = tree && TEST.test(testPath) && added !== "-";
    if (tree && (CONTROL.test(original) || CONTROL.test(path))) {
      losses.push(`changed safeguards in ${JSON.stringify(path)}`);
      continue;
    }
    if (!test && !(net >= 20 || (net > 0 && added === "0"))) {
      continue;
    }
    const before = git(cwd, "cat-file", "blob", `${base}:${original}`);
    if (before === null) {
      losses.push(`Could not inspect ${JSON.stringify(path)}`);
      continue;
    }
    const count = before.split("\n").length - Number(before.endsWith("\n"));
    if (net === count || (net >= 20 && net >= count / 2)) {
      losses.push(`${JSON.stringify(path)} lost ${net} of ${count} lines`);
    } else if (test) {
      const after = git(cwd, "cat-file", "blob", `${tree}:${path}`);
      const risk =
        after === null ? ask("Could not inspect staged tests") : editRisk(testPath, before, after);
      if (risk) {
        losses.push(`${JSON.stringify(path)} ${risk[2]}`);
      }
    }
  }
  return losses;
}

function checkStaged(cwd) {
  const tree = git(cwd, "write-tree")?.trim();
  if (!tree) {
    throw new Error("Could not read the staged tree.");
  }
  const base = git(cwd, "rev-parse", "--verify", "HEAD^{tree}")?.trim();
  if (!base) {
    if (
      git(cwd, "symbolic-ref", "-q", "HEAD") &&
      git(cwd, "rev-parse", "--verify", "HEAD") === null
    ) {
      return;
    }
    throw new Error("Could not read the previous commit.");
  }
  const losses = lossesBetween(cwd, base, tree);
  if (!losses.length || git(cwd, "config", "--get", "agentguard.approvedTree")?.trim() === tree) {
    return;
  }
  console.error(
    [
      "Commit blocked. Review the staged diff for possible loss of work.",
      ...losses.slice(0, 30),
      "Only a person who requested these changes should approve this exact staged tree.",
      `After review, run git -c agentguard.approvedTree=${tree} commit with your usual commit options.`,
    ].join("\n"),
  );
  process.exit(1);
}

// This repository uses the same policy directly, without scaffolding itself.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.includes("--staged")) {
    checkStaged(process.cwd());
    process.exit(0);
  }
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const cwd = payload.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const codex = process.argv.includes("--codex");
  if (process.argv.includes("--stop")) {
    const reason = checkLoss(cwd, payload);
    if (reason && !payload.stop_hook_active) {
      console.error(reason);
      process.exit(2);
    }
    if (codex) {
      process.stdout.write("{}");
    }
  } else {
    const risks = protectWork(payload, cwd);
    const command = payload.tool_input?.command ?? payload.tool_input?.cmd;
    if (payload.tool_name === "Bash" && typeof command === "string") {
      let dir = cwd;
      for (const tokens of segments(command)) {
        if (tokens[0] === "cd" && tokens.length === 2) {
          dir = resolve(dir, tokens[1]);
        } else {
          risks.push(...shellRisks(tokens, dir));
          const call = gitCall(bareCommand(tokens), dir);
          if (
            (call?.sub === "commit" && call.args.some((arg) => /^-[a-zA-Z]*n/.test(arg))) ||
            (["commit", "push"].includes(call?.sub) && call.args.includes("--no-verify"))
          ) {
            risks.push(ask("This skips Git safety checks"));
          }
          if (
            call?.sub === "push" &&
            call.args.some((arg) => /^(?:--force|-f$|\+|--delete$|-d$|:)/.test(arg))
          ) {
            risks.push(ask("This push can remove remote work"));
          }
        }
      }
    }
    const asks = risks.filter(([decision]) => decision === "ask");
    const cautions = asks.length === 0 && risks.length > 0 && cautionOnce(payload, cwd);
    if (asks.length > 0 || cautions) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: codex || cautions ? "deny" : "ask",
            permissionDecisionReason: (asks[0] ?? risks[0])[2],
          },
        }),
      );
    } else if (codex) {
      process.stdout.write("{}");
    }
  }
}
