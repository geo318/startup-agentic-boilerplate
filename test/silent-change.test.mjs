import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const gate = join(root, "plugins/agent-guard/scripts/gate.mjs");
const OLD = "export function total(items) {\n  return items.length;\n}\n\nexport function discount(price) {\n  return price * 0.9;\n}\n";
const long = (word) => Array.from({ length: 60 }, (_, at) => `  "${word}${at}",`).join("\n");

// A repository, one session in it, and a Stop with a final message. `hook` runs either copy.
function session(hook = (name) => [gate, name]) {
  const dir = mkdtempSync(join(tmpdir(), "silent-change-"));
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q", "-b", "main");
  const write = (path, text) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const transcript = join(mkdtempSync(join(tmpdir(), "silent-log-")), "s.jsonl");
  const lines = [];
  const call = (name, payload) =>
    spawnSync(process.execPath, hook(name), {
      cwd: dir,
      input: JSON.stringify({ session_id: "s", cwd: dir, transcript_path: transcript, ...payload }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_OPTION_MODE: "strict" },
    });
  const used = (name, input, file = transcript) => {
    lines.push({ file, line: JSON.stringify({ type: "assistant", cwd: dir, message: { content: [{ type: "tool_use", id: "1", name, input }] } }) });
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `${lines.filter((entry) => entry.file === file).map((entry) => entry.line).join("\n")}\n`);
  };
  const edit = (path, text, file) => {
    write(path, text);
    used("Edit", { file_path: join(dir, path) }, file);
  };
  const start = () => {
    git("add", ".");
    git("commit", "-qm", "start");
    assert.equal(call("guard", { tool_name: "Bash", tool_input: { command: "git status" } }).status, 0);
  };
  const stop = (message) => {
    const result = call("stop", { last_assistant_message: message });
    if (result.status === 2) call("stop", { last_assistant_message: message, stop_hook_active: true });
    return result.stderr;
  };
  return { dir, git, write, edit, used, start, stop, transcript };
}

test("a function removed without a word is sent back once", () => {
  const { edit, write, start, stop } = session();
  write("src/cart.js", OLD);
  start();
  edit("src/cart.js", OLD.replace("items.length", "items.size"));
  assert.equal(stop("Fixed the count."), "", "a small asked-for edit is fine");
  edit("src/cart.js", OLD.split("\n\n")[0]);
  const sent = stop("Fixed the count.");
  assert.match(sent, /src\/cart\.js {2}`discount` is gone/);
  assert.doesNotMatch(sent, /`total`/);
  assert.equal(stop("Fixed the count."), "", "once per finding");
});

test("a removal the final message names passes, and stays passed", () => {
  const { edit, write, start, stop } = session();
  write("src/cart.js", OLD);
  start();
  edit("src/cart.js", OLD.split("\n\n")[0]);
  assert.equal(stop("Removed `discount` from the cart, as you asked."), "");
  assert.equal(stop("Anything else?"), "");
});

test("a function moved to another file is not gone; a renamed one is", () => {
  const { edit, write, start, stop } = session();
  write("src/cart.js", OLD);
  start();
  const [total, discount] = OLD.split("\n\n");
  edit("src/cart.js", total);
  edit("src/price.js", discount);
  assert.equal(stop("Done."), "");
  edit("src/price.js", discount.replace("discount", "applyDiscount"));
  assert.match(stop("Done."), /`discount` is gone/);
});

test("an unrelated function of the same name in another changed file hides nothing", () => {
  const { edit, write, start, stop } = session();
  write("src/cart.js", OLD);
  write("src/other.js", OLD);
  start();
  edit("src/cart.js", OLD.split("\n\n")[0]);
  edit("src/other.js", OLD.replace("0.9", "0.8"));
  assert.match(stop("Done."), /src\/cart\.js {2}`discount` is gone/);
});

test("a Codex shell call edits relative to its own workdir", () => {
  const { dir, write, start, stop, transcript } = session();
  write("src/cart.js", OLD);
  start();
  write("src/cart.js", OLD.split("\n\n")[0]);
  const args = JSON.stringify({ cmd: "sed -i /discount/d cart.js", workdir: join(dir, "src") });
  writeFileSync(transcript, `${JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "1", arguments: args } })}\n`);
  assert.match(stop("Done."), /`discount` is gone/);
});

test("a rewrite and shell deletions have to name their files", () => {
  const { dir, edit, used, write, start, stop } = session();
  write("src/list.js", `export const list = [\n${long("a")}\n];\n`);
  write("src/old/a.js", "export const a = 1;\n");
  write("src/b.js", "export const b = 1;\n");
  start();
  edit("src/list.js", `export const list = [\n${long("b")}\n];\n`);
  rmSync(join(dir, "src/old"), { recursive: true });
  used("Bash", { command: "cd src && rm -rf old" });
  renameSync(join(dir, "src/b.js"), join(dir, "src/c.js"));
  used("Bash", { command: "git mv src/b.js src/c.js" });
  const sent = stop("Rewrote list.js.");
  assert.match(sent, /src\/old\/a\.js {2}deleted or moved/);
  assert.match(sent, /src\/b\.js {2}deleted or moved/);
  assert.doesNotMatch(sent, /list\.js/);
});

test("changes the session did not make are not its to explain; a subagent's are", () => {
  const { edit, write, start, stop, transcript } = session();
  write("src/cart.js", OLD);
  write("src/mine.js", OLD.replace("discount", "rebate"));
  write("src/notes.md", OLD);
  start();
  edit("src/new.js", "export const x = 1;\n");
  write("src/cart.js", "export const pulled = 1;\n");
  assert.doesNotMatch(stop("Added x."), /existing code/);
  edit("src/mine.js", "export const y = 1;\n", join(transcript.replace(/\.jsonl$/, ""), "subagents/agent-1.jsonl"));
  assert.match(stop("Added y."), /`rebate` is gone/);
});

test("a commit on the default branch does not hide it", () => {
  const { edit, git, write, start, stop } = session();
  write("src/cart.js", OLD);
  start();
  edit("src/cart.js", OLD.split("\n\n")[0]);
  git("add", ".");
  git("commit", "-qm", "tidy");
  assert.match(stop("Committed."), /`discount` is gone/);
});

test("the rendered project's own Stop hook does the same", () => {
  const rendered = mkdtempSync(join(tmpdir(), "silent-render-"));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", join(root, "test/fixtures/answers.json"), "--target", rendered], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  const { dir, edit, write, start, stop } = session((name) => [`scripts/checks/agent-${name}.mjs`]);
  for (const name of ["agent-guard", "agent-stop", "preserve-work", "silent-change", "weak-tests"]) {
    mkdirSync(join(dir, "scripts/checks"), { recursive: true });
    cpSync(join(rendered, `scripts/checks/${name}.mjs`), join(dir, `scripts/checks/${name}.mjs`));
  }
  assert.equal(existsSync(join(dir, "scripts/checks/silent-change.mjs")), true);
  assert.match(readFileSync(join(rendered, "AGENTS.md"), "utf8"), /Never remove or rewrite code silently/);
  write("src/cart.js", OLD);
  start();
  edit("src/cart.js", OLD.split("\n\n")[0]);
  assert.match(stop("Tidied up."), /`discount` is gone/);
});
