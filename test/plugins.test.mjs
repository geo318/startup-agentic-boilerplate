// The Claude Code plugins: generated files stay in sync with the templates, the marketplace points
// at real plugins, and the agent-guard hooks decide by mode and read commands from package.json.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const gate = join(root, "plugins/agent-guard/scripts/gate.mjs");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

test("generated plugins match the templates and the package version", () => {
  const check = spawnSync(process.execPath, [join(root, "scripts/build-plugins.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
});

test("every marketplace entry is a plugin folder with a matching manifest and no symlinks", () => {
  const marketplace = JSON.parse(readFileSync(join(root, ".claude-plugin/marketplace.json"), "utf8"));
  const names = marketplace.plugins.map((entry) => entry.name);
  assert.equal(new Set(names).size, names.length);
  for (const entry of marketplace.plugins) {
    const dir = join(root, entry.source);
    const manifest = JSON.parse(readFileSync(join(dir, ".claude-plugin/plugin.json"), "utf8"));
    assert.equal(manifest.name, entry.name);
    assert.equal(manifest.version, pkg.version);
    assert.ok(existsSync(join(dir, "README.md")), `${entry.name} needs a README for the directory`);
    for (const file of walk(dir)) {
      assert.ok(!lstatSync(file).isSymbolicLink(), `${file} is a symlink`);
      assert.doesNotMatch(file, /\.DS_Store$/);
    }
    for (const dependency of manifest.dependencies ?? []) {
      assert.ok(names.includes(dependency), `${entry.name} depends on unknown ${dependency}`);
    }
  }
  const skills = walk(join(root, "plugins")).filter((file) => file.endsWith(".md") || file.endsWith(".mjs"));
  for (const file of skills) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /\{\{[#/A-Z]/, `${file} has an unrendered placeholder`);
  }
  const hooks = JSON.parse(readFileSync(join(root, "plugins/agent-guard/hooks/hooks.json"), "utf8"));
  for (const matchers of Object.values(hooks.hooks)) {
    for (const hook of matchers.flatMap((matcher) => matcher.hooks)) {
      assert.equal(hook.command, "node");
      const script = hook.args[0].replace("${CLAUDE_PLUGIN_ROOT}", join(root, "plugins/agent-guard"));
      assert.ok(existsSync(script), script);
    }
  }
});

function project({ scripts = {}, own, pnpm = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plugin-gate-"));
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts }));
  if (pnpm) {
    writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  }
  writeFileSync(join(dir, "lint.mjs"), "");
  if (own) {
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude/agent-guard.json"), JSON.stringify(own));
  }
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "fixture");
  git("checkout", "-qb", "feat/work");
  const call = (mode, payload, env = {}) =>
    spawnSync(process.execPath, [gate, mode], {
      cwd: dir,
      input: JSON.stringify({ cwd: dir, ...payload }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_OPTION_MODE: "", ...env },
    });
  const decide = (command, env) => {
    const result = call("guard", { tool_name: "Bash", tool_input: { command } }, env);
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout === "" ? {} : JSON.parse(result.stdout);
    return output.hookSpecificOutput?.permissionDecision ?? (output.systemMessage ? "observed" : "allow");
  };
  return { dir, git, call, decide };
}

test("guard observes by default, enforces in strict mode, and always asks before pushing to the default branch", () => {
  const observe = project();
  assert.equal(observe.decide("git commit --no-verify -m wip"), "observed");
  assert.equal(observe.decide("cat .env"), "observed");
  assert.equal(observe.decide("git push origin main"), "ask");
  assert.equal(observe.decide("git push --force origin feat/work"), "ask");
  assert.equal(observe.decide("git push origin feat/work"), "allow");
  assert.equal(observe.decide("git commit --no-verify -m wip", { CLAUDE_PLUGIN_OPTION_MODE: "strict" }), "deny");

  const strict = project({ own: { mode: "strict", defaultBranch: "trunk" } });
  assert.equal(strict.decide("git commit -nm wip"), "deny");
  assert.equal(strict.decide("git push origin main"), "allow", "the configured default branch wins");
  assert.equal(strict.decide("git push origin trunk"), "ask");
  assert.equal(strict.decide("git commit --no-verify", { CLAUDE_PLUGIN_OPTION_MODE: "observe" }), "deny", "the project file wins");
  const key = `-----BEGIN ${"RSA PRIVATE"} KEY-----\n`;
  const edit = strict.call("guard", { tool_name: "Write", tool_input: { file_path: "a.ts", content: key } });
  assert.equal(JSON.parse(edit.stdout).hookSpecificOutput.permissionDecision, "deny");
  const windowsPath = strict.call("guard", { tool_name: "Write", tool_input: { file_path: "C:\\repo\\.git\\agent-review", content: "abc" } });
  assert.equal(JSON.parse(windowsPath.stdout).hookSpecificOutput.permissionDecision, "deny", "a Windows path to a mark is still a mark");

  const log = readFileSync(join(strict.dir, ".git/agent-guard.log"), "utf8");
  assert.match(log, /"rule":"no-verify","decision":"deny","mode":"strict"/);
  const report = spawnSync(process.execPath, [gate, "report"], { cwd: strict.dir, encoding: "utf8" });
  assert.match(report.stdout, /no-verify deny \(strict\)/);
});

test("guard and stop step aside when the project carries its own copy", () => {
  const { dir, decide, call } = project({ own: { mode: "strict" }, scripts: { lint: "node -e process.exit(1)" } });
  mkdirSync(join(dir, "scripts/checks"), { recursive: true });
  writeFileSync(join(dir, "scripts/checks/agent-guard.mjs"), "");
  writeFileSync(join(dir, "scripts/checks/agent-stop.mjs"), "");
  assert.equal(decide("git commit --no-verify"), "allow");
  writeFileSync(join(dir, "app.ts"), "export const a = 1;\n");
  assert.equal(call("stop", {}).status, 0);
});

test("stop runs package.json lint, sends failures back only in strict mode, and caches a green tree", () => {
  const scripts = { lint: "node lint.mjs", test: "vitest run" };
  // npm, so CI needs no other package manager.
  const strict = project({ scripts, own: { mode: "strict" }, pnpm: false });
  writeFileSync(join(strict.dir, "app.ts"), "export const a = 1;\n");
  assert.equal(strict.call("stop", {}).status, 0, "no lint failure, no transcript");
  writeFileSync(join(strict.dir, "lint.mjs"), 'console.error("lint broke"); process.exit(3);\n');
  const failed = strict.call("stop", {});
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /\$ npm run lint\n[\s\S]*lint broke/);
  assert.equal(strict.call("stop", { stop_hook_active: true }).status, 0, "never loops");
  // Under /goal the flag stays set from the goal's own hook: later turns are still checked.
  assert.equal(strict.call("stop", { stop_hook_active: true }).status, 2, "a goal's later turns are still checked");
  assert.equal(strict.call("stop", { stop_hook_active: true }).status, 0, "and never twice in a row");
  // Two sessions in one checkout, both sent back: each stops on its own next try.
  assert.equal(strict.call("stop", { stop_hook_active: true, session_id: "a" }).status, 2);
  assert.equal(strict.call("stop", { stop_hook_active: true, session_id: "b" }).status, 2);
  assert.equal(strict.call("stop", { stop_hook_active: true, session_id: "a" }).status, 0);
  assert.equal(strict.call("stop", { stop_hook_active: true, session_id: "b" }).status, 0);

  const observe = project({ scripts, pnpm: false });
  writeFileSync(join(observe.dir, "lint.mjs"), "process.exit(3);\n");
  writeFileSync(join(observe.dir, "app.ts"), "export const a = 1;\n");
  const watched = observe.call("stop", {});
  assert.equal(watched.status, 0);
  assert.match(JSON.parse(watched.stdout).systemMessage, /would have sent the agent back: lint/);
});

test("stop reads the transcript for a passing pnpm test run after the last code edit", () => {
  const { dir, call } = project({ scripts: { test: "vitest run" }, own: { mode: "strict" } });
  writeFileSync(join(dir, "app.ts"), "export const a = 1;\n");
  const use = (id, name, input) => ({ message: { content: [{ type: "tool_use", id, name, input }] } });
  const result = (id, isError) => ({ message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError }] } });
  const transcript = (entries) => {
    const path = join(mkdtempSync(join(tmpdir(), "transcript-")), "t.jsonl");
    writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n"));
    return path;
  };
  const edit = [use("e1", "Edit", { file_path: join(dir, "app.ts") }), result("e1", false)];
  const untested = call("stop", { transcript_path: transcript(edit) });
  assert.equal(untested.status, 2);
  assert.match(untested.stderr, /No passing `pnpm test` run/);
  const piped = [...edit, use("t1", "Bash", { command: "pnpm test | tail" }), result("t1", false)];
  assert.equal(call("stop", { transcript_path: transcript(piped) }).status, 2);
  for (const command of ["pnpm test || true", "pnpm test; echo done", "pnpm build || pnpm test", "pnpm test &"]) {
    const masked = [...edit, use("t1", "Bash", { command }), result("t1", false)];
    const sentBack = call("stop", { transcript_path: transcript(masked) });
    assert.equal(sentBack.status, 2, `${command} proves nothing`);
    assert.match(sentBack.stderr, /unpiped and on its own/);
  }
  const background = [...edit, use("t1", "Bash", { command: "pnpm test", run_in_background: true }), result("t1", false)];
  assert.equal(call("stop", { transcript_path: transcript(background) }).status, 2);
  const chained = [...edit, use("t1", "Bash", { command: "cd . && pnpm test 2>&1 && pnpm lint" }), result("t1", false)];
  assert.equal(call("stop", { transcript_path: transcript(chained) }).status, 0);
  const tested = [...edit, use("t2", "Bash", { command: "pnpm run test -- app" }), result("t2", false)];
  assert.equal(call("stop", { transcript_path: transcript(tested) }).status, 0);
  // A piped run counts when its output shows the runner's own summary with nothing failing.
  const output = (id, text) => ({ message: { content: [{ type: "tool_result", tool_use_id: id, is_error: false, content: [{ type: "text", text }] }] } });
  const pipedRun = (command, text) => [...edit, use("t3", "Bash", { command }), output("t3", text)];
  const stops = (entries) => {
    for (const name of ["green", "sent"]) rmSync(join(dir, ".git", `agent-guard-stop.${name}`), { force: true });
    return call("stop", { transcript_path: transcript(entries) }).status;
  };
  const vitestPass = " Test Files  2 passed (2)\n      Tests  14 passed (14)";
  assert.equal(stops(pipedRun("pnpm test 2>&1 | tail -15; pnpm lint 2>&1 | tail -5", vitestPass)), 0, "a pass summary through tail counts");
  assert.equal(stops(pipedRun("pnpm test 2>&1 | grep -E 'Tests'", vitestPass)), 0);
  assert.equal(stops(pipedRun("pnpm test 2>&1 | tail -5", "      Tests  1 failed | 13 passed (14)")), 2, "a failure in the summary does not count");
  assert.equal(stops(pipedRun("pnpm test 2>&1 | tail -5", "...")), 2, "no summary, no proof");
  assert.equal(stops(pipedRun("pnpm test | tail -5; echo 'Tests  3 passed'", vitestPass)), 2, "printed text could fake a summary");
  assert.equal(stops(pipedRun("pnpm test | node fix.mjs", vitestPass)), 2, "only filters may follow the test command");
});

test("stop reports a skipped or deleted test once, in strict and observe mode, and the rule can be turned off", () => {
  const body = (first) => `import { test } from "node:test";\n\n${first}("adds", () => checkAdds());\n`;
  const setup = (own) => {
    const made = project({ own });
    mkdirSync(join(made.dir, "test"));
    writeFileSync(join(made.dir, "test/app.test.js"), body("test"));
    writeFileSync(join(made.dir, "test/old.test.js"), body("test"));
    // On the default branch: the scan compares with where the branch left it.
    made.git("checkout", "-q", "main");
    made.git("add", ".");
    made.git("commit", "-qm", "tests");
    made.git("checkout", "-qB", "feat/work");
    assert.equal(made.call("stop", {}).status, 0, "untouched tests are fine");
    writeFileSync(join(made.dir, "test/app.test.js"), body("test.skip"));
    rmSync(join(made.dir, "test/old.test.js"));
    return made;
  };
  const strict = setup({ mode: "strict" });
  const sentBack = strict.call("stop", {});
  assert.equal(sentBack.status, 2);
  assert.match(sentBack.stderr, /hide tests instead of fixing what they check/);
  assert.match(sentBack.stderr, /test\/app\.test\.js:3 {2}test\.skip\("adds"/);
  assert.match(sentBack.stderr, /test\/old\.test\.js {2}deleted/);
  assert.equal(strict.call("stop", {}).status, 0, "each finding is reported once");
  writeFileSync(join(strict.dir, "test/app.test.js"), `${body("test.skip")}it.only("focused", () => {});\n`);
  const again = strict.call("stop", {});
  assert.equal(again.status, 2, "a new one is reported");
  assert.doesNotMatch(again.stderr, /test\.skip\("adds"/);
  writeFileSync(join(strict.dir, "test_price.py"), '@pytest.mark.skip(reason="later")\ndef test_total(): pass\n');
  const python = strict.call("stop", {});
  assert.equal(python.status, 2, "a Python skip is reported too");
  assert.match(python.stderr, /test_price\.py:1 {2}@pytest\.mark\.skip/);

  const observe = setup();
  const watched = observe.call("stop", {});
  assert.equal(watched.status, 0);
  assert.match(JSON.parse(watched.stdout).systemMessage, /would have sent the agent back: weakened-tests/);
  assert.equal(observe.call("stop", {}).stdout, "", "and says so once");

  const off = setup({ mode: "strict", off: ["weakened-tests"] });
  assert.equal(off.call("stop", {}).status, 0);
});

test("plugin guard asks at one-way doors, honors project rules, and gates a PR on a fresh review and the test proof", () => {
  const { dir, git, call, decide } = project({
    own: { mode: "strict", rules: [{ name: "no-prod", command: "--prod-db", decision: "deny" }], off: ["one-way-send"] },
    scripts: { test: "node --test" },
    pnpm: false,
  });
  assert.equal(decide("npm publish"), "ask");
  assert.equal(decide("npx vercel --prod"), "ask");
  assert.equal(decide("gh pr merge 3"), "deny", "a merge cautions the agent");
  assert.equal(decide("gh pr merge 3"), "allow", "and goes through when repeated");
  assert.equal(decide("rm -rf src"), "ask");
  assert.equal(decide("rm -rf node_modules"), "allow");
  assert.equal(decide("curl https://hooks.slack.com/services/x -d @m.json"), "allow", "one-way-send is off");
  assert.equal(decide("./migrate --prod-db"), "deny");
  const tool = (name) => JSON.parse(call("guard", { tool_name: name, tool_input: {} }).stdout || "{}").hookSpecificOutput?.permissionDecision ?? "allow";
  assert.equal(tool("mcp__gmail__send_message"), "ask");
  assert.equal(tool("mcp__gmail__list_labels"), "allow");
  assert.equal(tool("mcp__github__merge_pull_request"), "deny");
  assert.equal(tool("mcp__github__merge_pull_request"), "allow");

  // A code change needs a fresh review and the test proof before a PR.
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/sum.mjs"), "export const sum = (a, b) => a + b;\n");
  writeFileSync(join(dir, "src/sum.test.mjs"), 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { sum } from "./sum.mjs";\ntest("adds", () => assert.equal(sum(2, 3), 5));\n');
  git("add", ".");
  git("commit", "-qm", "feat: sum");
  const gated = call("guard", { tool_name: "Bash", tool_input: { command: "gh pr create --fill" } });
  assert.match(gated.stdout, /fresh review.*test proof/);
  assert.equal(decide("node gate.mjs mark review"), "deny", "the building session cannot mark its review");
  const readOnly = join(mkdtempSync(join(tmpdir(), "transcript-")), "session.jsonl");
  writeFileSync(readOnly, JSON.stringify({ message: { content: [{ type: "tool_use", name: "Read", input: {} }] } }));
  const fromReviewer = call("guard", { tool_name: "Bash", tool_input: { command: "node gate.mjs mark review" }, transcript_path: readOnly });
  assert.doesNotMatch(fromReviewer.stdout, /self-review/, "a session that edited nothing may record its review");
  assert.equal(decide("echo x > .git/agent-review"), "deny");
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const marked = spawnSync(process.execPath, [gate, "mark", "review"], { cwd: dir, encoding: "utf8", env });
  assert.equal(marked.status, 0, marked.stderr);
  const proof = spawnSync(process.execPath, [gate, "proof", "--mark", "--base", "main"], { cwd: dir, encoding: "utf8", env });
  assert.equal(proof.status, 0, proof.stdout + proof.stderr);
  assert.match(proof.stdout, /Proven/);
  assert.equal(decide("gh pr create --fill"), "allow");

  // A test that never calls the changed code proves nothing.
  writeFileSync(join(dir, "src/sum.mjs"), "export const sum = (a, b) => a + b + 0;\nexport const double = (a) => a * 2;\n");
  writeFileSync(join(dir, "src/double.test.mjs"), 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("doubles", () => assert.equal(2 * 2, 4));\n');
  git("add", ".");
  git("commit", "-qm", "feat: double");
  const hollow = spawnSync(process.execPath, [gate, "proof", "--base", "HEAD~1"], { cwd: dir, encoding: "utf8", env });
  assert.equal(hollow.status, 1, hollow.stdout);
  assert.match(hollow.stderr, /prove nothing/);
});

test("the weekly summary shows once a week, says what the log holds, and stays quiet with nothing to say", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
  const { dir, decide, call } = project();
  const marker = join(dir, ".git/agent-guard.summary");
  const log = join(dir, ".git/agent-guard.log");
  const weekly = () => {
    const result = call("weekly", { hook_event_name: "SessionStart", source: "startup" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout === "" ? null : JSON.parse(result.stdout).systemMessage;
  };

  // Real decisions from the guard, in observe mode, plus older and strict lines written by hand.
  assert.equal(decide("git commit --no-verify -m wip"), "observed");
  assert.equal(decide("git push --force origin feat/work"), "ask");
  const line = (time, rule, decision, mode) => `${JSON.stringify({ time: typeof time === "string" ? time : ago(time), rule, decision, mode, source: "plugin" })}\n`;
  // One send-back with two failed checks: the hook writes both rules with one timestamp.
  const twoChecks = ago(3);
  writeFileSync(
    log,
    readFileSync(log, "utf8") +
      line(2, "untested-edit", "block", "strict") +
      line(twoChecks, "untested-edit", "block", "strict") +
      line(twoChecks, "lint", "block", "strict") +
      line(20, "env-read", "deny", "strict") +
      "torn line\n",
  );

  assert.equal(weekly(), null, "the first week starts at install: nothing on day one");
  assert.ok(existsSync(marker));
  assert.equal(weekly(), null, "and nothing again inside that week");

  writeFileSync(marker, `${ago(8)}\n`);
  const message = weekly();
  assert.match(message, /^agent-guard, last 7 days: sent the agent back 2 times \(untested-edit 2, lint 1\); asked before 1 risky action \(force-push 1\); would have denied 1 command or edit \(no-verify 1\)\./);
  assert.match(message, /Observe mode blocks nothing: set mode to strict to enforce\./);
  assert.doesNotMatch(message, /env-read/, "older than a week");
  assert.equal(message.match(/https:\/\/github\.com\/geo318\/startup-agentic-boilerplate/g).length, 1, "one ask, one link");
  assert.equal(weekly(), null, "shown once, then quiet for a week");

  const summary = (...args) => spawnSync(process.execPath, [gate, "summary", ...args], { cwd: dir, encoding: "utf8" }).stdout;
  assert.match(summary(), /^agent-guard, last 7 days: sent the agent back 2 times/);
  assert.match(summary("--days", "30"), /denied 1 command or edit \(env-read 1\)/);
  assert.doesNotMatch(summary(), /github\.com/, "the ask belongs to the weekly note only");

  // A week with nothing logged: no note, and the clock is not reset, so the next catch is reported.
  const quiet = project();
  writeFileSync(join(quiet.dir, ".git/agent-guard.summary"), `${ago(9)}\n`);
  writeFileSync(join(quiet.dir, ".git/agent-guard.log"), line(20, "env-read", "deny", "strict"));
  const silent = quiet.call("weekly", {});
  assert.equal(silent.stdout, "");
  assert.match(readFileSync(join(quiet.dir, ".git/agent-guard.summary"), "utf8"), new RegExp(ago(9).slice(0, 10)));
  assert.match(spawnSync(process.execPath, [gate, "summary"], { cwd: quiet.dir, encoding: "utf8" }).stdout, /^No guard decisions in the last 7 days\.$/m);
});

test("the weekly summary can be turned off, and steps aside for a project's own copy", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const old = new Date(Date.now() - 8 * DAY).toISOString();
  const entry = `${JSON.stringify({ time: new Date().toISOString(), rule: "no-verify", decision: "deny", mode: "strict", source: "plugin" })}\n`;
  const seeded = (options) => {
    const made = project(options);
    writeFileSync(join(made.dir, ".git/agent-guard.summary"), `${old}\n`);
    writeFileSync(join(made.dir, ".git/agent-guard.log"), entry);
    return made;
  };
  assert.match(seeded().call("weekly", {}).stdout, /denied 1 command or edit/);
  assert.equal(seeded({ own: { off: ["weekly-summary"] } }).call("weekly", {}).stdout, "");
  const own = seeded();
  mkdirSync(join(own.dir, "scripts/checks"), { recursive: true });
  writeFileSync(join(own.dir, "scripts/checks/agent-guard.mjs"), "");
  assert.equal(own.call("weekly", {}).stdout, "");
  const hooks = JSON.parse(readFileSync(join(root, "plugins/agent-guard/hooks/hooks.json"), "utf8")).hooks;
  assert.deepEqual(hooks.SessionStart[0].matcher, "startup", "only a new session, not every resume or compaction");
});

// `npx skills add geo318/startup-agentic-boilerplate` copies one skill folder and nothing else.
test("every skill installs on its own: named after its folder, and plugin-only steps say what to do without the plugin", () => {
  const files = [...walk(join(root, "plugins")).filter((file) => file.endsWith("SKILL.md")), join(root, "project-setup/SKILL.md")];
  assert.equal(files.length, 12);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const folder = file.split(/[\\/]/).at(-2);
    assert.equal(text.match(/^---\r?\nname: (.+)$/m)?.[1], folder, file);
    assert.match(text, /^description: .{40,}$/m, file);
    if (text.includes("CLAUDE_PLUGIN_ROOT")) {
      assert.match(file, /agent-guard/, `${file}: only the guard's skills may need the plugin`);
      assert.match(text, /`\$\{CLAUDE_PLUGIN_ROOT\}` is empty/, `${file} has to say what to do without the plugin`);
    }
  }
});

test("plugin test proof runs Python tests with pytest, with no JS test command", { skip: spawnSync("python3", ["-m", "pytest", "--version"]).status !== 0 && "no pytest" }, () => {
  const { dir, git } = project({ own: { mode: "strict" }, pnpm: false });
  writeFileSync(join(dir, "pyproject.toml"), '[project]\nname = "calc"\nversion = "0"\n');
  writeFileSync(join(dir, "calc.py"), "def double(n):\n    return n\n");
  git("add", ".");
  git("commit", "-qm", "feat: calc");
  git("branch", "-f", "main", "HEAD");
  git("checkout", "-qB", "feat/double");
  writeFileSync(join(dir, "calc.py"), "def double(n):\n    return n * 2\n");
  writeFileSync(join(dir, "test_calc.py"), "from calc import double\n\n\ndef test_double():\n    assert double(2) == 4\n");
  git("add", ".");
  git("commit", "-qm", "fix: double");
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const proof = spawnSync(process.execPath, [gate, "proof", "--mark", "--base", "main"], { cwd: dir, encoding: "utf8", env });
  assert.equal(proof.status, 0, proof.stdout + proof.stderr);
  assert.match(proof.stdout, /Proven/);
  assert.match(proof.stdout, /Recorded proof/);
});

test("plugin evidence is opt-in: the guard publishes review and proof on a real push, and the CLI and the action run the same script", () => {
  const origin = mkdtempSync(join(tmpdir(), "plugin-origin-"));
  spawnSync("git", ["init", "-q", "--bare", origin]);
  const refs = () => spawnSync("git", ["ls-remote", origin, "refs/agent-evidence/*"], { encoding: "utf8" }).stdout;
  const setup = (own) => {
    const made = project({ own, pnpm: false });
    made.git("remote", "add", "origin", origin);
    writeFileSync(join(made.dir, "app.ts"), `export const a = ${JSON.stringify(own ?? null)};\n`);
    made.git("add", ".");
    made.git("commit", "-qm", "feat: a");
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: made.dir, encoding: "utf8" }).stdout.trim();
    writeFileSync(join(made.dir, ".git/agent-review"), `${head}\n`);
    return { ...made, head };
  };

  const off = setup();
  assert.equal(off.decide("git push -u origin feat/work"), "allow");
  assert.equal(refs(), "", "nothing leaves the machine until the project opts in");

  const on = setup({ evidence: true });
  assert.equal(on.decide("git push --dry-run origin feat/work"), "allow");
  assert.equal(on.decide("git push --force origin feat/work"), "ask");
  assert.equal(refs(), "", "a dry run publishes nothing, nor does a push the person has not answered for yet");
  assert.equal(on.decide("git push -u origin feat/work"), "allow");
  assert.match(refs(), new RegExp(`refs/agent-evidence/${on.head}`));
  const show = spawnSync("git", ["show", `refs/agent-evidence/${on.head}:evidence.json`], { cwd: origin, encoding: "utf8" });
  assert.deepEqual(JSON.parse(show.stdout).marks, { review: true, proof: false }, "only the marks the plugin records");

  // The comment lists the plugin's two checks, not the four a scaffolded project records.
  const event = join(mkdtempSync(join(tmpdir(), "plugin-event-")), "event.json");
  writeFileSync(event, JSON.stringify({ pull_request: { number: 3, head: { sha: on.head } } }));
  const env = { ...process.env, GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: "acme/app", GITHUB_STEP_SUMMARY: "" };
  const printed = spawnSync(process.execPath, [join(root, "bin/cli.mjs"), "evidence", "comment", "--print"], { cwd: on.dir, encoding: "utf8", env });
  assert.equal(printed.status, 0, printed.stderr);
  assert.match(printed.stdout, /\| Fresh review: .* \| ✅ recorded \|/);
  assert.match(printed.stdout, /\| The changed tests fail without the change \| not recorded \|/);
  assert.doesNotMatch(printed.stdout, /Security audit|\/verify/);

  const off2 = setup({ evidence: true, off: ["evidence"] });
  assert.equal(off2.decide("git push origin feat/work"), "allow");
  assert.doesNotMatch(refs(), new RegExp(off2.head), '"off": ["evidence"] wins');

  // The action is one step that runs the template's script from the action's own checkout.
  const action = readFileSync(join(root, "actions/evidence/action.yml"), "utf8");
  const script = /node "\$GITHUB_ACTION_PATH\/(\S+)" "\$@"/.exec(action)?.[1];
  assert.ok(script && existsSync(join(root, "actions/evidence", script)), "the action points at a script that exists");
  assert.match(readFileSync(join(root, ".github/workflows/evidence.yml"), "utf8"), /uses: \.\/actions\/evidence/, "this repository runs its own action");
  if (process.platform !== "win32") {
    const run = /run: \|\n((?: {8}.*\n?)+)/.exec(action)[1].replace(/^ {8}/gm, "");
    const ran = spawnSync("bash", ["-c", run], {
      cwd: on.dir, encoding: "utf8",
      env: { ...env, GITHUB_ACTION_PATH: join(root, "actions/evidence"), EVIDENCE_REQUIRE: "review,proof", EVIDENCE_REMOTE: "origin", GITHUB_API_URL: "http://127.0.0.1:9", GITHUB_TOKEN: "x" },
    });
    assert.equal(ran.status, 1, ran.stdout + ran.stderr);
    assert.match(ran.stderr, /Missing for the head commit .*: proof\./, "the `require` input reaches the script");
  }
});

test("plugin stop reports checks taken out of a test that is still there", () => {
  const { dir, git, call } = project({ own: { mode: "strict" } });
  const stop = () => call("stop", {});
  const write = (name, text) => writeFileSync(join(dir, "test", name), text);
  mkdirSync(join(dir, "test"));
  const head = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\n';
  const full = `${head}test("adds", () => {\n  assert.equal(add(1, 2), 3);\n  assert.equal(add(0, 0), 0);\n  assert.ok(add);\n});\n`;
  write("a.test.js", full);
  write("test_b.py", "def test_b():\n    assert add(1, 2) == 3\n    assert add(0, 0) == 0\n");
  git("checkout", "-q", "main");
  git("add", ".");
  git("commit", "-qm", "tests");
  git("checkout", "-qB", "feat/work");
  assert.equal(stop().status, 0, "untouched tests are fine");

  // A check removed, commented out or made unable to fail.
  write("a.test.js", `${head}test("adds", () => {\n  assert.equal(add(1, 2), 3);\n  // assert.equal(add(0, 0), 0);\n  assert.ok(true);\n});\n`);
  const lost = stop();
  assert.equal(lost.status, 2);
  assert.match(lost.stderr, /a\.test\.js {2}2 of 3 assertions gone/);
  assert.equal(stop().status, 0, "reported once");
  write("a.test.js", `${head}test("adds", () => {});\n`);
  assert.match(stop().stderr, /3 of 3 assertions gone/, "losing more is reported again");
  write("a.test.js", `${head}test("adds", () => {\n  assert.equal(add(1, 2), 3);\n});\n`);
  assert.equal(stop().status, 0, "putting some back is not");
  // Moved to another test file of the same change: nothing is lost.
  write("a.test.js", `${head}test("adds", () => {});\n`);
  write("c.test.js", full);
  assert.equal(stop().status, 0);

  write("test_b.py", "def test_b():\n    assert True\n");
  assert.match(stop().stderr, /test_b\.py {2}2 of 2 assertions gone/);
});

test("plugin preserves a session baseline across models and respects mode at Stop", () => {
  const { dir, call, decide } = project();
  const session_id = "shared";
  assert.equal(decide("git clean -fd"), "ask");
  assert.equal(call("guard", { session_id, model: "first", tool_name: "Bash", tool_input: { command: "git status" } }).status, 0);
  rmSync(join(dir, "lint.mjs"));
  const payload = { session_id, model: "second" };
  const observed = call("stop", payload);
  assert.equal(observed.status, 0);
  assert.match(observed.stdout, /preserve-work/);
  const blocked = call("stop", payload, { CLAUDE_PLUGIN_OPTION_MODE: "strict" });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /deleted "lint.mjs"/);
});
