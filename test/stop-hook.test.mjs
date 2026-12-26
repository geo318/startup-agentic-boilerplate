import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

for (const defaultBranch of ["main", "trunk"]) test(`Stop hook checks committed changes based on ${defaultBranch}`, () => {
  const dir = mkdtempSync(join(tmpdir(), "stop-hook-"));
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], {
      cwd: dir, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  git("init", "-q", "-b", defaultBranch);
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.vars.DEFAULT_BRANCH = defaultBranch;
  const answersPath = join(dir, "answers.json");
  writeFileSync(answersPath, JSON.stringify(answers));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersPath, "--target", dir], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  const renderedHook = join(dir, "scripts/checks/agent-stop.mjs");
  mkdirSync(join(dir, "scripts/checks"), { recursive: true });
  writeFileSync(join(dir, "scripts/checks/docs-check.mjs"), 'console.error("broken documentation"); process.exit(1);\n');
  git("add", ".");
  git("commit", "-qm", "fixture");
  const run = (payload = {}) => spawnSync(process.execPath, [renderedHook], {
    cwd: dir, input: JSON.stringify(payload), encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(run().status, 0, "unchanged base needs no checks");
  git("checkout", "-qb", "feat/docs");
  writeFileSync(join(dir, "README.md"), "changed docs\n");
  git("add", ".");
  git("commit", "-qm", "change docs");
  assert.equal(git("status", "--porcelain"), "");
  const result = run();
  assert.equal(result.status, 2);
  assert.match(result.stderr, /broken documentation/);
  assert.equal(run({ stop_hook_active: true }).status, 0, "failed check does not loop indefinitely");
  // Another Stop hook kept the session going (/goal does): the flag is set, but this hook did not
  // send the work back at the previous stop, so it still checks.
  assert.equal(run({ stop_hook_active: true }).status, 2, "a goal's later turns are still checked");
  assert.equal(run({ stop_hook_active: true }).status, 0, "and never twice in a row");
  // Two sessions in one checkout, both sent back: each stops on its own next try.
  assert.equal(run({ stop_hook_active: true, session_id: "a" }).status, 2);
  assert.equal(run({ stop_hook_active: true, session_id: "b" }).status, 2, "another session's send-back does not count");
  assert.equal(run({ stop_hook_active: true, session_id: "a" }).status, 0, "and does not erase this session's");
  assert.equal(run({ stop_hook_active: true, session_id: "b" }).status, 0);
  assert.equal(run({ stop_hook_active: true, session_id: "a" }).status, 2, "a stop that passed is forgotten");
});

// Issue #12: helpers only the fallow block uses must not render without it.
for (const [lean, ts] of [[true, true], [false, false], [false, true]]) test(`Stop hook renders no unused helpers (lean=${lean}, ts=${ts})`, () => {
  const dir = mkdtempSync(join(tmpdir(), "stop-hook-"));
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.flags = { ...answers.flags, LEAN: lean, TYPESCRIPT: ts };
  const answersPath = join(dir, "answers.json");
  writeFileSync(answersPath, JSON.stringify(answers));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersPath, "--target", dir], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  const hook = readFileSync(join(dir, "scripts/checks/agent-stop.mjs"), "utf8");
  // design-check needs existsSync in every variant; the fallow block's helpers only where it renders.
  assert.ok((hook.match(/\bexistsSync\b/g)?.length ?? 0) >= 2, "existsSync is used");
  for (const name of ["CODE_FILE", "hasBase"]) {
    const uses = hook.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0;
    assert.equal(uses >= 2, !lean && ts, `${name}: ${uses} occurrence(s)`);
  }
  assert.equal(hook.includes('"node:path"'), !lean && ts, "join is imported only for the fallow block");
  assert.equal(spawnSync(process.execPath, ["--check", join(dir, "scripts/checks/agent-stop.mjs")]).status, 0);
});

function project(flags = {}, vars = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stop-hook-"));
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.flags = { ...answers.flags, ...flags };
  Object.assign(answers.vars, {
    CMD_LINT: "node lint.mjs",
    CMD_TYPECHECK: "node typecheck.mjs",
    CMD_TEST: "npm test",
    CMD_TEST_CHANGED: "npm run test:changed",
  }, vars);
  const answersPath = join(dir, "answers.json");
  writeFileSync(answersPath, JSON.stringify(answers));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersPath, "--target", dir], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  writeFileSync(join(dir, "scripts/checks/docs-check.mjs"), "");
  writeFileSync(join(dir, "lint.mjs"), "");
  writeFileSync(join(dir, "typecheck.mjs"), "");
  const git = (...args) => spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "fixture");
  writeFileSync(join(dir, "app.ts"), "export const changed = 1;\n");
  const stop = (payload = {}) => spawnSync(process.execPath, [join(dir, "scripts/checks/agent-stop.mjs")], {
    cwd: dir, input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  return { dir, stop };
}

test("Stop hook runs lint and typecheck on code changes, and skips typecheck when adopting", () => {
  const fresh = project();
  assert.equal(fresh.stop().status, 0, fresh.stop().stderr);
  writeFileSync(join(fresh.dir, "lint.mjs"), 'console.error("lint broke"); process.exit(3);\n');
  writeFileSync(join(fresh.dir, "typecheck.mjs"), 'console.error("types broke"); process.exit(3);\n');
  const failed = fresh.stop();
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /lint broke/);
  assert.match(failed.stderr, /types broke/);
  // Each failed check lands in the guard's log, where --report and the weekly summary count it.
  const logged = readFileSync(join(fresh.dir, ".git/agent-guard.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(logged.map(({ rule, decision, mode }) => [rule, decision, mode]), [["lint", "block", "strict"], ["typecheck", "block", "strict"]]);

  const adopted = project({ ADOPT: true });
  writeFileSync(join(adopted.dir, "typecheck.mjs"), "process.exit(3);\n");
  assert.equal(adopted.stop().status, 0, "legacy type errors do not bounce every turn");
});

test("Stop hook reads the transcript for a passing test run after the last code edit", () => {
  const { dir, stop } = project();
  const use = (id, name, input) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
  const result = (id, isError) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError }] } });
  const edit = [use("e1", "Edit", { file_path: join(dir, "app.ts") }), result("e1", false)];
  const test = (id, isError, command = "npm run test:changed") => [use(id, "Bash", { command }), result(id, isError)];
  const transcripts = mkdtempSync(join(tmpdir(), "transcripts-"));
  const green = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "agent-stop.green"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  const check = (entries) => {
    rmSync(green, { force: true });
    const transcript = join(transcripts, `${Math.random()}.jsonl`);
    writeFileSync(transcript, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\nnot json\n`);
    return stop({ transcript_path: transcript });
  };
  const untested = check(edit);
  assert.equal(untested.status, 2);
  assert.match(untested.stderr, /No passing `npm run test:changed` run/);
  assert.equal(check([...edit, ...test("t1", false)]).status, 0);
  assert.equal(check([...edit, ...test("t1", false, "npm test -- app")]).status, 0, "full suite counts");
  assert.equal(check([...edit, ...test("t1", true)]).status, 2, "a failing run does not count");
  assert.equal(check([...edit, ...test("t1", false, "npm run test:changed 2>&1 | tail -5")]).status, 2, "a piped run without a summary proves nothing");
  const shown = (id, command, text) => [use(id, "Bash", { command }), { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: false, content: text }] } }];
  assert.equal(check([...edit, ...shown("t1", "npm run test:changed 2>&1 | tail -5", "# tests 20\n# pass 20\n# fail 0")]).status, 0, "a piped run showing node:test's pass summary counts");
  assert.equal(check([...edit, ...shown("t1", "npm run test:changed 2>&1 | tail -5", "# pass 19\n# fail 1")]).status, 2, "a failing summary does not count");
  assert.equal(check([...edit, ...shown("t1", "npm run test:changed 2>&1 | tail -5; npm run lint", "# pass 20\n# fail 0")]).status, 0, "a piped run is judged by its output, whatever follows it");
  assert.equal(check([...edit, ...test("t1", false, "npm run lint || npm run fix && npm run test:changed")]).status, 0, "|| is not a pipe");
  assert.equal(check([...edit, ...test("t1", false, "npm run test:changed || true")]).status, 2, "|| true hides a failing run");
  assert.equal(check([...edit, ...test("t1", false, "npm run test:changed; echo done")]).status, 2, "a later command hides the run's status");
  assert.equal(check([...edit, ...test("t1", false, "npm run test:changed && npm run lint || true")]).status, 2, "a later || hides it too");
  assert.equal(check([...edit, ...test("t1", false, "npm run build || npm run test:changed")]).status, 2, "after || the tests may never run");
  assert.equal(check([...edit, ...test("t1", false, "npm run test:changed &")]).status, 2, "a background run has no status yet");
  assert.equal(check([...edit, use("t1", "Bash", { command: "npm run test:changed", run_in_background: true }), result("t1", false)]).status, 2, "nor has one the tool sent to the background");
  assert.equal(check([...edit, ...test("t1", false, "npm run test:changed 2>&1")]).status, 0, "a redirection is not a background run");
  assert.equal(check([...edit, ...test("t1", false, "npm run test:changed && npm run lint")]).status, 0, "&& after the run keeps its status");
  assert.equal(check([...edit, ...test("t1", false, "cd apps/web; npm test;\n")]).status, 0, "a trailing separator is nothing");
  assert.equal(check([...test("t1", false), ...edit]).status, 2, "a run before the edit does not count");
  assert.equal(check([...edit, ...test("t1", false, 'echo "npm test"')]).status, 2, "a mention is not a run");
  assert.equal(check([...edit, ...test("t1", false, "echo npm test")]).status, 2, "an argument is not a run");
  assert.equal(check([...edit, ...test("t1", false, "npm testing")]).status, 2, "a longer command is not the test command");
  assert.equal(check([...edit, ...test("t1", false, "cd apps/web && CI=1 npm test")]).status, 0, "a later segment with env vars counts");
  assert.equal(check([...edit, ...test("t1", false, "(cd apps/web && npm test)")]).status, 0, "a subshell run counts");
  assert.equal(check([use("d1", "Edit", { file_path: join(dir, "README.md") })]).status, 0, "doc edits need no tests");
  assert.equal(stop({ transcript_path: join(dir, "missing.jsonl") }).status, 0, "unreadable transcript fails open");
  assert.equal(check([{ unexpected: "shape" }]).status, 0, "unknown format fails open");
});

test("Stop hook knows skipped and deleted tests in every language", () => {
  const { dir, stop } = project();
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  const files = {
    "tests/test_price.py": "def test_total():\n    assert True\n",
    "tests/test_old.py": "def test_old():\n    assert True\n",
    "price/price_test.go": "package price\n",
    "tests/total.rs": "#[test]\nfn total() {}\n",
    "src/test/java/CartTest.java": "class CartTest {}\n",
    "tests/CartTest.php": "<?php\n",
    "Shop.Tests/CartTests.cs": "class CartTests {}\n",
    "spec/cart_spec.rb": "describe Cart do\nend\n",
    "test/cart_test.exs": "defmodule CartTest do\nend\n",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git("add", ".");
  git("commit", "-qm", "tests");
  assert.equal(stop().status, 0, "untouched tests are fine");

  const add = (path, text) => writeFileSync(join(dir, path), `${readFileSync(join(dir, path), "utf8")}${text}`);
  add("tests/test_price.py", '\n@pytest.mark.skip(reason="flaky")\ndef test_a(): pass\n\n@pytest.mark.skipif(sys.platform == "win32", reason="posix")\ndef test_b(): pass\n# @pytest.mark.xfail\n');
  add("price/price_test.go", '\nfunc TestTotal(t *testing.T) {\n\tt.Skip("later")\n}\n');
  add("tests/total.rs", "#[ignore]\n#[test]\nfn slow() {}\n");
  add("src/test/java/CartTest.java", "@Disabled\nvoid adds() {}\n");
  add("tests/CartTest.php", "$this->markTestSkipped('later');\n");
  add("Shop.Tests/CartTests.cs", '[Fact(Skip = "later")]\npublic void Adds() {}\n');
  add("spec/cart_spec.rb", "it 'adds' do\n  skip 'later'\nend\n");
  add("test/cart_test.exs", "@tag :skip\ntest \"adds\" do\nend\n");
  rmSync(join(dir, "tests/test_old.py"));
  const sentBack = stop();
  assert.equal(sentBack.status, 2, sentBack.stderr);
  for (const found of [
    /tests\/test_price\.py:\d+ {2}@pytest\.mark\.skip\(/,
    /price\/price_test\.go:\d+ {2}t\.Skip\(/,
    /tests\/total\.rs:\d+ {2}#\[ignore\]/,
    /CartTest\.java:\d+ {2}@Disabled/,
    /CartTest\.php:\d+ {2}\$this->markTestSkipped/,
    /CartTests\.cs:\d+ {2}\[Fact\(Skip = "later"\)\]/,
    /cart_spec\.rb:\d+ {2}skip 'later'/,
    /cart_test\.exs:\d+ {2}@tag :skip/,
    /tests\/test_old\.py {2}deleted/,
  ]) {
    assert.match(sentBack.stderr, found);
  }
  assert.doesNotMatch(sentBack.stderr, /skipif|xfail/, "a conditional skip and a comment are left alone");
});

test("Stop hook reports a skipped, focused or deleted test once", () => {
  const { dir, stop } = project();
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  const body = (first) => `import { test } from "node:test";\n\n${first}("adds", () => {});\n\ntest("subtracts", () => {});\n`;
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "test/app.test.ts"), body("test"));
  writeFileSync(join(dir, "test/old.test.ts"), body("test"));
  writeFileSync(join(dir, "test/moved.test.ts"), `${body("test")}// moved\n`);
  git("add", ".");
  git("commit", "-qm", "tests");
  assert.equal(stop().status, 0, "untouched tests are fine");

  writeFileSync(join(dir, "test/app.test.ts"), body("test.skip"));
  const skipped = stop();
  assert.equal(skipped.status, 2);
  assert.match(skipped.stderr, /hide tests instead of fixing what they check/);
  assert.match(skipped.stderr, /test\/app\.test\.ts:3 {2}test\.skip\("adds"/);
  const logged = readFileSync(join(dir, ".git/agent-guard.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line).rule);
  assert.deepEqual(logged, ["weakened-tests"]);
  assert.equal(stop().status, 0, "each finding is reported once");

  // What is not a way around a failing test stays quiet.
  writeFileSync(join(dir, "test/app.test.ts"), `${body("test.skip")}test.skipIf(process.platform === "win32")("posix only", () => {});\ntest.todo("later");\n// test.only("in a comment")\n`);
  assert.equal(stop().status, 0, "a conditional skip, a todo and a comment are left alone");
  git("mv", "test/moved.test.ts", "test/renamed.test.ts");
  assert.equal(stop().status, 0, "a renamed test file is not a deleted one");

  rmSync(join(dir, "test/old.test.ts"));
  writeFileSync(join(dir, "test/new.test.ts"), body("describe.only"));
  writeFileSync(join(dir, "test/app.test.ts"), `${body("test.skip")}test("options", { skip: true }, () => {});\n`);
  const more = stop();
  assert.equal(more.status, 2);
  assert.match(more.stderr, /test\/old\.test\.ts {2}deleted/);
  assert.match(more.stderr, /test\/new\.test\.ts:3 {2}describe\.only\(/, "an untracked test file is read too");
  assert.match(more.stderr, /test\/app\.test\.ts:6 {2}test\("options", \{ skip: true \}/);
  assert.doesNotMatch(more.stderr, /test\.skip\("adds"/, "what was reported is not reported again");
  assert.equal(stop().status, 0);

  // Committed on a branch, it is still this branch's change.
  const branch = project();
  const inBranch = (...args) => assert.equal(spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: branch.dir }).status, 0);
  mkdirSync(join(branch.dir, "test"));
  writeFileSync(join(branch.dir, "test/app.test.ts"), body("test"));
  inBranch("add", ".");
  inBranch("commit", "-qm", "tests");
  inBranch("checkout", "-qb", "feat/skip");
  writeFileSync(join(branch.dir, "test/app.test.ts"), body("it.only"));
  inBranch("commit", "-qam", "focus one test");
  const committed = branch.stop();
  assert.equal(committed.status, 2);
  assert.match(committed.stderr, /test\/app\.test\.ts:3 {2}it\.only\(/);
});

test("Stop hook matches a test command that contains quotes", () => {
  const { dir, stop } = project({}, { CMD_TEST_CHANGED: "node --test 'test/*.test.mjs'" });
  const transcript = join(mkdtempSync(join(tmpdir(), "transcripts-")), "t.jsonl");
  const entries = [
    { message: { content: [{ type: "tool_use", id: "e1", name: "Edit", input: { file_path: join(dir, "app.ts") } }] } },
    { message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "node --test 'test/*.test.mjs'" } }] } },
    { message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: false }] } },
  ];
  writeFileSync(transcript, entries.map((entry) => JSON.stringify(entry)).join("\n"));
  const result = stop({ transcript_path: transcript });
  assert.equal(result.status, 0, result.stderr);
});

test("Stop hook skips its checks while the tree is unchanged since the last green run", () => {
  const { dir, stop } = project();
  const runs = join(mkdtempSync(join(tmpdir(), "lint-runs-")), "count");
  writeFileSync(join(dir, "lint.mjs"), `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(runs)}, "x");\n`);
  assert.equal(stop().status, 0);
  assert.equal(stop().status, 0);
  assert.equal(readFileSync(runs, "utf8"), "x", "second stop on the same tree runs nothing");
  writeFileSync(join(dir, "app.ts"), "export const changed = 2;\n");
  assert.equal(stop().status, 0);
  assert.equal(readFileSync(runs, "utf8"), "xx", "an edit runs the checks again");
});

test("Stop hook checks the worktree the session is in", () => {
  const { dir, stop } = project();
  const git = (...args) => spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir, encoding: "utf8" });
  git("add", ".");
  git("commit", "-qm", "clean main");
  const tree = join(dir, ".worktrees/task");
  assert.equal(git("worktree", "add", "-q", tree, "-b", "feat/task").status, 0);
  writeFileSync(join(tree, "lint.mjs"), 'console.error("worktree lint ran"); process.exit(3);\n');
  assert.equal(stop().status, 0, "the main checkout is clean");
  const result = stop({ cwd: tree });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /worktree lint ran/);
});

test("Stop hook reports checks taken out of a test that is still there", () => {
  const { dir, stop } = project();
  const write = (name, text) => writeFileSync(join(dir, "test", name), text);
  mkdirSync(join(dir, "test"));
  const head = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\n';
  const full = `${head}test("adds", () => {\n  assert.equal(add(1, 2), 3);\n  assert.equal(add(0, 0), 0);\n  assert.ok(add);\n});\n`;
  write("a.test.ts", full);
  write("test_b.py", "def test_b():\n    assert add(1, 2) == 3\n    assert add(0, 0) == 0\n");
  for (const args of [["add", "."], ["commit", "-qm", "tests"]]) {
    assert.equal(spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir }).status, 0);
  }
  assert.equal(stop().status, 0, "untouched tests are fine");

  // A check removed, commented out or made unable to fail.
  write("a.test.ts", `${head}test("adds", () => {\n  assert.equal(add(1, 2), 3);\n  // assert.equal(add(0, 0), 0);\n  assert.ok(true);\n});\n`);
  const lost = stop();
  assert.equal(lost.status, 2);
  assert.match(lost.stderr, /a\.test\.ts {2}2 of 3 assertions gone/);
  assert.equal(stop().status, 0, "reported once");
  write("a.test.ts", `${head}test("adds", () => {});\n`);
  assert.match(stop().stderr, /3 of 3 assertions gone/, "losing more is reported again");
  write("a.test.ts", `${head}test("adds", () => {\n  assert.equal(add(1, 2), 3);\n});\n`);
  assert.equal(stop().status, 0, "putting some back is not");
  // Moved to another test file of the same change: nothing is lost.
  write("a.test.ts", `${head}test("adds", () => {});\n`);
  write("c.test.ts", full);
  assert.equal(stop().status, 0);

  write("test_b.py", "def test_b():\n    assert True\n");
  assert.match(stop().stderr, /test_b\.py {2}2 of 2 assertions gone/);
});
