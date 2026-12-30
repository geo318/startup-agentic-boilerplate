// Codex runs the same guard and Stop hook as Claude Code, through .codex/hooks.json. These tests
// feed them the payloads and the session lines Codex documents; Codex itself is not run here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

function project(flags = {}) {
  const dir = mkdtempSync(join(tmpdir(), "codex-"));
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.flags = { ...answers.flags, CLAUDE_CODE: false, CODEX: true, ...flags };
  Object.assign(answers.vars, { CMD_LINT: "node lint.mjs", CMD_TYPECHECK: "node typecheck.mjs", CMD_TEST: "npm test", CMD_TEST_CHANGED: "npm run test:changed" });
  const answersPath = join(mkdtempSync(join(tmpdir(), "codex-answers-")), "answers.json");
  writeFileSync(answersPath, JSON.stringify(answers));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersPath, "--target", dir], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  if (existsSync(join(dir, "scripts/checks"))) writeFileSync(join(dir, "scripts/checks/docs-check.mjs"), "");
  writeFileSync(join(dir, "lint.mjs"), "");
  writeFileSync(join(dir, "typecheck.mjs"), "");
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "fixture");
  git("checkout", "-qb", "feat/work");
  const hook = (script, payload) =>
    spawnSync(process.execPath, [join(dir, "scripts/checks", script), "--codex"], { cwd: dir, input: JSON.stringify({ cwd: dir, ...payload }), encoding: "utf8" });
  // What Codex sends before a tool runs: the decision, and the reason the agent reads.
  const guard = (tool_name, tool_input) => {
    const result = hook("agent-guard.mjs", { hook_event_name: "PreToolUse", tool_name, tool_input });
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout === "" ? null : JSON.parse(result.stdout).hookSpecificOutput;
    return [output?.permissionDecision ?? "allow", output?.permissionDecisionReason ?? ""];
  };
  return { dir, git, hook, guard };
}

test("a Codex project gets .codex/hooks.json and the two hook scripts; a Claude-only project gets no .codex", () => {
  const { dir } = project();
  const hooks = JSON.parse(readFileSync(join(dir, ".codex/hooks.json"), "utf8")).hooks;
  assert.equal(hooks.PreToolUse[0].matcher, "Bash|apply_patch|mcp__.*");
  assert.equal(hooks.PreToolUse[0].hooks[0].command, 'node "$(git rev-parse --show-toplevel)/scripts/checks/agent-guard.mjs" --codex');
  assert.equal(hooks.Stop[0].hooks[0].command, 'node "$(git rev-parse --show-toplevel)/scripts/checks/agent-stop.mjs" --codex');
  assert.ok(existsSync(join(dir, "scripts/checks/agent-guard.mjs")));
  assert.ok(existsSync(join(dir, "scripts/checks/agent-stop.mjs")));
  assert.equal(existsSync(join(dir, ".claude/settings.json")), false);

  const claude = project({ CLAUDE_CODE: true, CODEX: false }).dir;
  assert.equal(existsSync(join(claude, ".codex")), false);
  assert.ok(existsSync(join(claude, "scripts/checks/agent-guard.mjs")));
  const neither = project({ CLAUDE_CODE: false, CODEX: false }).dir;
  assert.equal(existsSync(join(neither, "scripts/checks/agent-guard.mjs")), false);
  assert.equal(existsSync(join(neither, "scripts/checks/agent-stop.mjs")), false);

  const detect = (target) => JSON.parse(spawnSync(process.execPath, [join(root, "project-setup/scripts/detect.mjs"), "--target", target], { encoding: "utf8" }).stdout).draftAnswers.flags;
  assert.equal(detect(dir).CODEX, true);
  assert.equal(detect(claude).CODEX, false);
});

test("the guard under Codex denies what it would deny, and denies with a hand-over what it would ask", () => {
  const { dir, guard } = project();
  assert.deepEqual(guard("Bash", { command: "ls -la" }), ["allow", ""]);
  assert.equal(guard("Bash", { command: "git commit --no-verify -m wip" })[0], "deny");

  // Codex ignores an "ask" and runs the tool, so a one-way door is denied and handed to the person.
  const [publish, why] = guard("Bash", { command: "npm publish" });
  assert.equal(publish, "deny");
  assert.match(why, /This needs the person: stop, show them the exact command, and let them run it\.$/);
  assert.equal(guard("Bash", { command: "git push origin main" })[0], "deny");
  assert.equal(guard("mcp__gmail__send_message", { to: "a@example.test" })[0], "deny");
  assert.equal(guard("mcp__gmail__list_labels", {})[0], "allow");

  // An edit arrives as one patch: every file it names and every line it adds is judged.
  const patch = (...files) => `*** Begin Patch\n${files.map(([kind, path, line]) => `*** ${kind} File: ${path}\n+${line}`).join("\n")}\n*** End Patch\n`;
  assert.equal(guard("apply_patch", { command: patch(["Update", "src/app.ts", "export const a = 1;"]) })[0], "allow");
  const key = `-----BEGIN ${"RSA PRIVATE"} KEY-----`;
  const [secret, secretWhy] = guard("apply_patch", { command: patch(["Add", "src/a.ts", "x"], ["Add", "src/key.ts", key]) });
  assert.equal(secret, "deny");
  assert.equal(secretWhy.match(/credential/g).length, 1, "one finding for the patch, not one per file");
  assert.equal(guard("apply_patch", { command: patch(["Add", ".git/agent-proof", "abc"]) })[0], "deny", "a mark is not written by hand");
  assert.equal(guard("apply_patch", { command: patch(["Update", "docs\\x.md", "x"], ["Add", "C:\\repo\\.git\\agent-verify", "abc"]) })[0], "deny");
  // Older Codex versions send the patch as the text of a shell call.
  assert.equal(guard("Bash", { command: patch(["Add", ".git/agent-review", "abc"]) })[0], "deny");

  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude/agent-guard.json"), JSON.stringify({ rules: [{ name: "generated", path: "src/generated/", decision: "deny" }] }));
  assert.equal(guard("apply_patch", { command: patch(["Update", "src/generated/api.ts", "x"]) })[0], "deny", "project path rules read the patch");
  assert.equal(guard("apply_patch", { command: `*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/generated/a.ts\n*** End Patch\n` })[0], "deny", "a move into a guarded path counts");
});

test("under Codex the pre-PR gate asks for the test proof, not for a review mark it cannot check", () => {
  const { dir, git, guard } = project();
  writeFileSync(join(dir, "app.ts"), "export const a = 1;\n");
  git("add", ".");
  git("commit", "-qm", "feat: a");
  const [blocked, why] = guard("Bash", { command: "gh pr create --fill" });
  assert.equal(blocked, "deny");
  assert.match(why, /test-proof\.mjs --mark/);
  assert.doesNotMatch(why, /\/review,|needs \/review/);
  writeFileSync(git("rev-parse", "--path-format=absolute", "--git-path", "agent-proof"), `${git("rev-parse", "HEAD")}\n`);
  assert.equal(guard("Bash", { command: "gh pr create --fill" })[0], "allow");
  assert.equal(guard("Bash", { command: "node scripts/checks/agent-guard.mjs --mark review" })[0], "deny", "no session marks its own review");
});

test("the Stop hook under Codex answers in JSON and reads a Codex session for a passing test run", () => {
  const { dir, hook } = project();
  const quiet = hook("agent-stop.mjs", { hook_event_name: "Stop", stop_hook_active: false });
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout, "{}", "Codex wants JSON on stdout when the hook passes");

  writeFileSync(join(dir, "app.ts"), "export const changed = 1;\n");
  writeFileSync(join(dir, "lint.mjs"), 'console.error("lint broke"); process.exit(3);\n');
  const failed = hook("agent-stop.mjs", { hook_event_name: "Stop", stop_hook_active: false });
  assert.equal(failed.status, 2, "exit 2 with the reason on stderr sends Codex back");
  assert.match(failed.stderr, /lint broke/);
  assert.equal(hook("agent-stop.mjs", { stop_hook_active: true }).status, 0, "sent back once per turn");
  writeFileSync(join(dir, "lint.mjs"), "");

  // Session lines in the shapes Codex has written: response items with a call and its output.
  const item = (payload) => ({ timestamp: "2026-12-09T10:00:00.000Z", type: "response_item", payload });
  const patch = (file) => item({ type: "custom_tool_call", status: "completed", call_id: `p-${file}`, name: "apply_patch", input: `*** Begin Patch\n*** Update File: ${file}\n+x\n*** End Patch\n` });
  const shell = (id, args, name = "shell_command") => item({ type: "function_call", name, call_id: id, arguments: JSON.stringify(args) });
  const out = (id, output) => item({ type: "function_call_output", call_id: id, output });
  const passed = "Exit code: 0\nWall time: 2 seconds\nOutput:\nok";
  const transcripts = mkdtempSync(join(tmpdir(), "codex-rollout-"));
  const green = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "agent-stop.green"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  const check = (entries) => {
    rmSync(green, { force: true });
    const transcript = join(transcripts, `${Math.random()}.jsonl`);
    const lines = [{ timestamp: "t", type: "session_meta", payload: { id: "s", cwd: dir } }, ...entries, { timestamp: "t", type: "event_msg", payload: { type: "token_count" } }];
    writeFileSync(transcript, `${lines.map((line) => JSON.stringify(line)).join("\n")}\nnot json\n`);
    return hook("agent-stop.mjs", { hook_event_name: "Stop", transcript_path: transcript }).status;
  };
  const edit = patch("src/app.ts");
  const run = "npm run test:changed";
  assert.equal(check([edit]), 2, "an edit with no test run after it");
  assert.equal(check([patch("docs/notes.md")]), 0, "a docs edit needs no test run");
  assert.equal(check([edit, shell("t", { command: run, workdir: dir }), out("t", passed)]), 0);
  assert.equal(check([edit, shell("t", { command: run }), out("t", "Exit code: 1\nWall time: 2 seconds\nOutput:\n1 failed")]), 2, "a failing run does not count");
  assert.equal(check([shell("t", { command: run }), out("t", passed), edit]), 2, "a run before the edit does not count");
  assert.equal(check([edit, shell("t", { command: `${run} | tail -5` }), out("t", passed)]), 2, "a piped run proves nothing");
  assert.equal(check([edit, shell("t", { command: ["bash", "-lc", run] }, "shell"), out("t", JSON.stringify({ output: "ok", metadata: { exit_code: 0 } }))]), 0, "an argument list through bash -lc");
  assert.equal(check([edit, shell("t", { command: ["bash", "-lc", run] }, "shell"), out("t", JSON.stringify({ output: "no", metadata: { exit_code: 1 } }))]), 2);
  assert.equal(check([edit, shell("t", { command: `bash -lc '${run}'` }), out("t", passed)]), 0, "one string through bash -lc");
  assert.equal(check([edit, shell("t", { cmd: run }, "exec_command"), out("t", "Process exited with code 0\nOutput:\nok")]), 0);
  assert.equal(check([edit, item({ type: "local_shell_call", call_id: "t", status: "completed", action: { type: "exec", command: ["bash", "-lc", run] } }), out("t", passed)]), 0);
  // An edit sent as the text of a shell call, as older versions did.
  assert.equal(check([shell("e", { command: ["apply_patch", "*** Begin Patch\n*** Add File: src/b.ts\n+x\n*** End Patch\n"] }, "shell")]), 2);
});

test("Codex blocks destructive patches and detects committed loss even on clean main", () => {
  const { hook, guard, git, dir } = project();
  git("checkout", "main");
  const patch = "*** Begin Patch\n*** Update File: a.ts\n+x\n*** Delete File: b.ts\n*** End Patch";
  assert.equal(guard("apply_patch", { command: patch })[0], "deny");
  assert.equal(guard("Bash", { command: "git reset --hard" })[0], "deny");
  const session = { session_id: "session-1" };
  const file = join(dir, "feature.ts");
  writeFileSync(file, "old\n".repeat(50));
  git("add", ".");
  git("commit", "-qm", "feature");
  writeFileSync(file, "local\n".repeat(30));
  git("add", "feature.ts");
  writeFileSync(file, "local\n".repeat(25));
  const before = git("diff", "--cached");
  const start = () => hook("agent-guard.mjs", { ...session, tool_name: "Bash", tool_input: { command: "git status" } });
  assert.equal(start().status, 0);
  assert.equal(git("diff", "--cached"), before);
  assert.equal(git("stash", "list"), "");
  const stop = (extra) => hook("agent-stop.mjs", { ...session, ...extra });
  assert.equal(stop().status, 0, "existing losses are outside the session");
  writeFileSync(file, "stub\n");
  assert.equal(start().status, 0);
  git("add", ".");
  git("commit", "-qm", "stub");
  assert.equal(git("status", "--porcelain"), "");
  const result = stop();
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /feature.ts.*lost 24 of 25/);
  assert.equal(stop({ stop_hook_active: true }).status, 0);
});
