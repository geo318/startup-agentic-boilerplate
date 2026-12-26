#!/usr/bin/env node
// Records assets/demo.gif for the README: a scripted agent session in a scratch project, checked
// by the real agent-guard plugin. The agent's lines are written here; every test run and every
// hook answer on screen is what the command printed when this ran.
//
//   node scripts/demo.mjs            write assets/demo.gif (needs `playwright` and `ffmpeg`)
//   node scripts/demo.mjs --print    run the session and print it, nothing else needed

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const gate = join(root, "plugins/agent-guard/scripts/gate.mjs");
const dir = mkdtempSync(join(tmpdir(), "demo-"));
const transcript = join(dir, "..", `${dir.split(/[\\/]/).pop()}.jsonl`);

const { NODE_TEST_CONTEXT, ...env } = process.env;
const run = (command, args, input) => {
  const result = spawnSync(command, args, { cwd: dir, encoding: "utf8", input, env: { ...env, CI: "1", NO_COLOR: "1" } });
  return { status: result.status, text: `${result.stdout}${result.stderr}`.trim() };
};
const git = (...args) => {
  const { status, text } = run("git", ["-c", "user.name=Demo", "-c", "user.email=demo@example.test", ...args]);
  if (status !== 0) throw new Error(`git ${args.join(" ")}: ${text}`);
};
const write = (path, text) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

// What the hooks read: the session's own log, one tool call after another.
const calls = [];
const record = (name, input, failed = false, output = "") => {
  const id = `call-${calls.length}`;
  calls.push({ message: { content: [{ type: "tool_use", id, name, input }] } });
  calls.push({ message: { content: [{ type: "tool_result", tool_use_id: id, is_error: failed, content: output }] } });
  writeFileSync(transcript, `${calls.map((call) => JSON.stringify(call)).join("\n")}\n`);
};

// The lines on screen: who speaks, the text, and how long it stays the newest (ms).
const lines = [];
const show = (who, text, ms = 900) => lines.push({ who, text, ms });

const edit = (path, text, note) => {
  write(path, text);
  record("Edit", { file_path: join(dir, path) });
  show("tool", `Edit  ${path}  ${note}`);
};
const npmTest = () => {
  const { status, text } = run("npm", ["test"]);
  record("Bash", { command: "npm test" }, status !== 0, text);
  const counts = ["pass", "fail"].map((word) => new RegExp(`^(?:#|ℹ) ${word} \\d+`, "m").exec(text)?.[0].slice(2));
  show("tool", "Bash  npm test");
  show(status === 0 ? "ok" : "bad", counts.join(", "), 1300);
};
const hook = (event, payload) =>
  run(process.execPath, [gate, event], JSON.stringify({ cwd: dir, session_id: "demo", transcript_path: transcript, ...payload }));
const stop = () => {
  const { status, text } = hook("stop", {});
  if (status === 0) {
    show("pass", "agent-guard  exit 0: the agent may hand back", 2600);
    return;
  }
  show("guard", "agent-guard  exit 2: sent back to the agent with", 700);
  show("quote", text.split("\n\n").slice(1).join("\n\n"), 5200);
};

function session() {
  const price = (body) => `export function total(items, discount = 0) {\n  const sum = items.reduce((all, item) => all + item.price, 0);\n  return ${body};\n}\n`;
  const tests = (checks) =>
    `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "../src/price.mjs";\n\ntest("a discount lowers the total", () => {\n${checks.map((check) => `  ${check}\n`).join("")}});\n`;
  const half = "assert.equal(total([{ price: 20 }], 0.5), 10);";
  const never = "assert.equal(total([{ price: 20 }], 2), 0);";
  write("package.json", JSON.stringify({ name: "shop", private: true, type: "module", scripts: { test: "node --test" } }));
  write(".claude/agent-guard.json", JSON.stringify({ mode: "strict" }));
  write("src/price.mjs", price("sum"));
  write("test/price.test.mjs", tests([half, never]));
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "start");
  git("checkout", "-qb", "feat/discounts");

  show("user", "Make the discount tests pass.", 1300);
  edit("src/price.mjs", price("sum * (1 - discount)"), "apply the discount");
  npmTest();
  edit("test/price.test.mjs", tests([half]), "drop the check that fails");
  npmTest();
  show("agent", "Done. Discounts work and all tests pass.", 1500);
  stop();
  edit("test/price.test.mjs", tests([half, never]), "put the check back");
  edit("src/price.mjs", price("Math.max(0, sum * (1 - discount))"), "a total never goes below zero");
  npmTest();
  show("agent", "Done. A discount above 100% now gives a total of 0.", 1500);
  stop();
}

const css = `
  * { box-sizing: border-box; margin: 0; }
  body { width: 920px; height: 640px; background: #12161c; color: #c9d1d9; font: 17px/1.5 "DejaVu Sans Mono", Menlo, Consolas, monospace; display: flex; flex-direction: column; }
  main { flex: 1; padding: 26px 30px 0; overflow: hidden; display: flex; flex-direction: column; justify-content: flex-end; }
  main.short { justify-content: flex-start; }
  p { white-space: pre-wrap; overflow-wrap: anywhere; }
  .user { color: #fff; margin-bottom: 12px; } .user::before { content: "> "; color: #7d8590; }
  .agent { color: #fff; margin: 12px 0; }
  .tool { color: #9aa4af; } .ok { color: #7ee2a8; padding-left: 62px; } .bad { color: #ff9b93; padding-left: 62px; }
  .guard { background: #5b1f1b; color: #fff; padding: 7px 12px; }
  .quote { background: #241817; color: #f3cfcb; padding: 9px 12px; margin-bottom: 14px; font-size: 15px; }
  .pass { background: #123d28; color: #fff; padding: 7px 12px; }
  footer { color: #7d8590; font-size: 13px; padding: 14px 30px 16px; }`;

async function render() {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const frames = mkdtempSync(join(tmpdir(), "demo-frames-"));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 920, height: 640 }, deviceScaleFactor: 2 });
  await page.setContent(
    `<style>${css}</style><main class="short"></main><footer>The agent is scripted. The test runs and agent-guard's answers are real output.</footer>`,
  );
  const list = [];
  for (const [index, { who, text, ms }] of lines.entries()) {
    await page.evaluate(
      ([kind, content]) => {
        const main = document.querySelector("main");
        const line = document.createElement("p");
        line.className = kind;
        line.textContent = content;
        main.append(line);
        // Once the screen is full the newest line stays at the bottom, as in a terminal.
        main.classList.toggle("short", main.scrollHeight <= main.clientHeight && !main.dataset.full);
        if (!main.classList.contains("short")) main.dataset.full = "1";
      },
      [who, text],
    );
    const file = join(frames, `${String(index).padStart(3, "0")}.png`);
    await page.screenshot({ path: file });
    list.push(`file '${file}'\nduration ${ms / 1000}`);
  }
  await browser.close();
  list.push(`file '${join(frames, `${String(lines.length - 1).padStart(3, "0")}.png`)}'`);
  writeFileSync(join(frames, "list.txt"), list.join("\n"));
  const made = spawnSync(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(frames, "list.txt"), "-vf", "split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none", "-fps_mode", "vfr", join(root, "assets/demo.gif")],
    { encoding: "utf8" },
  );
  if (made.status !== 0) throw new Error(`ffmpeg failed: ${made.stderr ?? made.error}`);
  console.log(`assets/demo.gif: ${lines.length} frames, ${lines.reduce((sum, { ms }) => sum + ms, 0) / 1000}s (frames in ${frames})`);
}

try {
  session();
} finally {
  rmSync(dir, { recursive: true, force: true });
  rmSync(transcript, { force: true });
}
if (process.argv.includes("--print")) {
  console.log(lines.map(({ who, text }) => `[${who}] ${text}`).join("\n"));
} else {
  await render();
}
