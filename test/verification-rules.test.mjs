import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

function project(flags = {}) {
  const dir = mkdtempSync(join(tmpdir(), "verification-"));
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.flags = { ...answers.flags, ...flags };
  const answersPath = join(dir, "answers.json");
  writeFileSync(answersPath, JSON.stringify(answers));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersPath, "--target", dir], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const commit = (message) => {
    git("add", ".");
    git("commit", "-qm", message);
  };
  git("init", "-q", "-b", "main");
  commit("fixture");
  git("checkout", "-qb", "feat/work");
  const guard = (payload) => spawnSync(process.execPath, [join(dir, "scripts/checks/agent-guard.mjs")], {
    cwd: dir, input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  const decide = (payload) => {
    const result = guard(payload);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout === "" ? "allow" : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  const bash = (command, extra = {}) => decide({ tool_name: "Bash", tool_input: { command }, ...extra });
  // Without NODE_TEST_CONTEXT, a nested `node --test` reports its own exit status, not to this runner.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const script = (path, args = []) => spawnSync(process.execPath, [join(dir, path), ...args], { cwd: dir, encoding: "utf8", env });
  return { dir, git, write, commit, guard, decide, bash, script };
}

test("one-way doors always ask, in strict and in observe mode", () => {
  for (const flags of [{}, { ADOPT: true }]) {
    const { bash } = project(flags);
    const cases = [
      ["npm publish", "ask"],
      ["pnpm -r publish --access public", "ask"],
      ["npx -y vercel --prod", "ask"],
      ["vercel", "allow"],
      ["netlify deploy --prod", "ask"],
      ["netlify deploy", "allow"],
      ["terraform apply", "ask"],
      ["terraform plan", "allow"],
      ["gh pr merge 12 --squash", "deny"],
      ["gh pr merge 12 --squash", "allow"],
      ["gh pr view 12", "allow"],
      ["gh api -X PUT repos/o/r/pulls/12/merge", "deny"],
      ["rm -rf src/legacy", "ask"],
      ["rm -rf node_modules dist .next", "allow"],
      ["rm -rf /tmp/scratch", "allow"],
      ["rm notes.txt", "ask"],
      ['psql "$DATABASE_URL" -c "DROP TABLE users"', "ask"],
      ['psql -c "select * from users"', "allow"],
      ["npx prisma migrate reset --force", "ask"],
      ["npx prisma migrate dev", "allow"],
      ["git push origin --delete feat/old", "ask"],
      ["git push origin :feat/old", "ask"],
      ["curl -X POST https://api.resend.com/emails -d @mail.json", "ask"],
      ["curl https://api.example.com/health", "allow"],
      ["curl https://api.stripe.com/v1/refunds -d charge=ch_1", "ask"],
      ["stripe refunds create --live", "ask"],
      ['git commit -m "chore: never npm publish by hand"', "allow"],
    ];
    for (const [command, expected] of cases) {
      assert.equal(bash(command), expected, `${command} ${JSON.stringify(flags)}`);
    }
  }
});

test("MCP tools that send, delete or publish ask; reading ones pass", () => {
  const { decide } = project();
  const tool = (name) => decide({ tool_name: name, tool_input: {} });
  assert.equal(tool("mcp__gmail__send_message"), "ask");
  assert.equal(tool("mcp__claude_ai_Google_Drive__trash_file"), "ask");
  assert.equal(tool("mcp__slack__postMessage"), "ask");
  assert.equal(tool("mcp__github__merge_pull_request"), "deny");
  assert.equal(tool("mcp__gmail__search_threads"), "allow");
  assert.equal(tool("mcp__gmail__create_draft"), "allow");
  assert.equal(tool("mcp__drive__get_post_count"), "allow", "post only counts as the leading verb");
});

test("projects add their own rules, turn rules off and pick the mode in .claude/agent-guard.json", () => {
  const { write, bash, decide } = project();
  write(".claude/agent-guard.json", JSON.stringify({
    rules: [
      { name: "no-prod-db", command: "--db-url\\s+\\S*prod", decision: "deny", reason: "No production database." },
      { name: "generated", path: "src/generated/", decision: "deny" },
      { name: "no-linear-delete", tool: "^mcp__linear__", decision: "ask" },
      { name: "broken", command: "(", decision: "deny" },
    ],
    off: ["one-way-delete"],
  }));
  assert.equal(bash("supabase db push --db-url postgres://prod-host/db"), "deny");
  assert.equal(bash("rm -rf src/legacy"), "allow", "one-way-delete is off");
  assert.equal(bash("npm publish"), "ask", "other doors stay on");
  assert.equal(decide({ tool_name: "Edit", tool_input: { file_path: "src/generated/api.ts", new_string: "x" } }), "deny");
  assert.equal(decide({ tool_name: "Edit", tool_input: { file_path: "C:\\repo\\src\\generated\\api.ts", new_string: "x" } }), "deny", "Windows paths match the same rule");
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: "src/app.ts", content: "x" } }), "allow");
  assert.equal(decide({ tool_name: "mcp__linear__list_issues", tool_input: {} }), "ask");
  write(".claude/agent-guard.json", JSON.stringify({ mode: "observe" }));
  assert.equal(bash("git commit --no-verify"), "allow", "observe mode only logs denies");
});

test("only a fresh subagent records a review, and no one writes a mark by hand", () => {
  const { git, write, commit, bash, decide } = project();
  write("src/app.ts", "export {};\n");
  commit("feat: app");
  const markCommand = "node scripts/checks/agent-guard.mjs --mark review";
  assert.equal(bash(markCommand), "deny", "the building session cannot mark its own review");
  assert.equal(bash(markCommand, { agent_id: "agent-1", agent_type: "general-purpose" }), "allow");
  // A headless review session (`claude -p`, where the skill runs inline) edited nothing: it may mark.
  const transcript = (items) => {
    const path = join(mkdtempSync(join(tmpdir(), "transcript-")), "session.jsonl");
    writeFileSync(path, items.map((item) => JSON.stringify({ message: { content: [{ type: "tool_use", ...item }] } })).join("\n"));
    return path;
  };
  const reader = transcript([{ name: "Read", input: { file_path: "src/app.ts" } }, { name: "Bash", input: { command: "git diff main" } }]);
  assert.equal(bash(markCommand, { transcript_path: reader }), "allow", "a session that only read may record its review");
  const builder = transcript([{ name: "Edit", input: { file_path: "src/app.ts" } }]);
  assert.equal(bash(markCommand, { transcript_path: builder }), "deny", "a session that edited may not");
  assert.equal(bash(markCommand, { transcript_path: "/nonexistent/session.jsonl" }), "deny", "an unreadable transcript counts as a builder");
  assert.equal(bash("cd . && node ./scripts/checks/agent-guard.mjs --mark security-audit"), "deny");
  const markFile = git("rev-parse", "--path-format=absolute", "--git-path", "agent-review");
  assert.equal(bash(`git rev-parse HEAD > ${markFile}`), "deny");
  assert.equal(bash("echo abc > .git/agent-proof"), "deny");
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: join(dirname(markFile), "agent-verify"), content: "abc" } }), "deny");
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: "C:\\repo\\.git\\agent-verify", content: "abc" } }), "deny", "a Windows path to a mark is still a mark");
  assert.equal(bash("node scripts/checks/test-proof.mjs --mark"), "allow");
});

test("a UI change needs a passing /verify run before a PR, and run.mjs records it", () => {
  const { dir, git, write, commit, bash, script } = project({ HAS_UI: true });
  assert.ok(existsSync(join(dir, "context/feature-map.md")));
  assert.ok(existsSync(join(dir, ".agents/skills/verify/SKILL.md")));
  const mark = (name) => writeFileSync(git("rev-parse", "--path-format=absolute", "--git-path", `agent-${name}`), `${git("rev-parse", "HEAD")}\n`);
  write("src/cart.tsx", "export const Cart = () => null;\n");
  commit("feat: cart");
  mark("review");
  mark("proof");
  const gate = spawnSync(process.execPath, [join(dir, "scripts/checks/agent-guard.mjs")], {
    cwd: dir, input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "gh pr create" } }), encoding: "utf8",
  });
  assert.match(gate.stdout, /needs \/verify/);

  const none = script("scripts/verify/run.mjs");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /No verify scripts yet/);

  write("scripts/verify/cart.mjs", 'import { writeFileSync } from "node:fs";\nwriteFileSync(`${process.env.VERIFY_EVIDENCE}/cart.png`, "png");\nif (!process.env.VERIFY_URL.startsWith("http")) process.exit(1);\n');
  commit("test: verify the cart");
  mark("review");
  mark("proof");
  const passed = script("scripts/verify/run.mjs");
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /Recorded verify/);
  assert.match(passed.stdout, /Evidence \(1 files\)/);
  assert.equal(bash("gh pr create --fill"), "allow");

  write("scripts/verify/broken.mjs", "process.exit(1);\n");
  const failed = script("scripts/verify/run.mjs", ["broken"]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Failed: broken/);
});

// A tiny project whose test runner is `node --test`, so `npm test -- <files>` runs just those.
function testedProject() {
  const p = project();
  p.write("package.json", JSON.stringify({ name: "fixture", private: true, type: "module", scripts: { test: "node --test" } }));
  p.write("src/price.mjs", "export const total = (items) => items.reduce((sum, item) => sum + item.price, 0);\n");
  p.commit("feat: price");
  p.git("branch", "-f", "main", "HEAD");
  return p;
}

test("test-proof passes a test that fails without the change, and records it", () => {
  const { git, write, commit, script } = testedProject();
  write("src/price.mjs", "export const total = (items, discount = 0) => items.reduce((sum, item) => sum + item.price, 0) * (1 - discount);\n");
  write("src/price.test.mjs", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "./price.mjs";\ntest("a discount lowers the total", () => assert.equal(total([{ price: 10 }, { price: 10 }], 0.1), 18));\n');
  commit("feat: discount codes");
  const result = script("scripts/checks/test-proof.mjs", ["--mark"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Proven/);
  const markFile = git("rev-parse", "--path-format=absolute", "--git-path", "agent-proof");
  assert.equal(readFileSync(markFile, "utf8").trim(), git("rev-parse", "HEAD"));
  assert.equal(git("worktree", "list").split("\n").length, 1, "the scratch worktree is removed");
});

test("test-proof runs a custom --command", () => {
  const { write, commit, script } = testedProject();
  write("src/price.mjs", "export const total = (items) => items.length;\n");
  write("src/price.test.mjs", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "./price.mjs";\ntest("counts", () => assert.equal(total([{ price: 10 }]), 1));\n');
  commit("feat: count");
  const result = script("scripts/checks/test-proof.mjs", ["--command", "node --test {files}"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Proven/);
});

test("test-proof rejects a test that passes with or without the change", () => {
  const { git, write, commit, script } = testedProject();
  write("src/price.mjs", "export const total = (items, discount = 0) => items.reduce((sum, item) => sum + item.price, 0) * (1 - discount);\n");
  // Restates the arithmetic instead of calling the changed code.
  write("src/price.test.mjs", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("a discount lowers the total", () => assert.equal(20 * (1 - 0.1), 18));\n');
  commit("feat: discount codes");
  const result = script("scripts/checks/test-proof.mjs", ["--mark"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /pass with or without the branch's source changes/);
  assert.match(result.stderr, /src\/price\.test\.mjs/);
  assert.equal(existsSync(git("rev-parse", "--path-format=absolute", "--git-path", "agent-proof")), false);
  assert.equal(git("worktree", "list").split("\n").length, 1, "a rejected proof removes its scratch worktree too");
});

test("test-proof takes a change out of a linked workspace package too", () => {
  const { dir, write, commit, script } = testedProject();
  write("packages/lib/package.json", JSON.stringify({ name: "lib", type: "module", main: "index.mjs" }));
  write("packages/lib/index.mjs", "export const half = (n) => n;\n");
  commit("feat: lib");
  // A workspace install links the package back into the repository.
  mkdirSync(join(dir, "node_modules"));
  symlinkSync("../packages/lib", join(dir, "node_modules/lib"));
  write("packages/lib/index.mjs", "export const half = (n) => n / 2;\n");
  write("src/half.test.mjs", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { half } from "lib";\ntest("halves", () => assert.equal(half(8), 4));\n');
  commit("fix: half halves");
  const result = script("scripts/checks/test-proof.mjs", ["--base", "HEAD~1"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Proven/);
});

test("test-proof refuses tests that fail on HEAD, and passes branches with no test change", () => {
  const { write, commit, script } = testedProject();
  write("src/price.test.mjs", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "./price.mjs";\ntest("wrong", () => assert.equal(total([{ price: 1 }]), 2));\n');
  commit("test: wrong expectation");
  const red = script("scripts/checks/test-proof.mjs");
  assert.equal(red.status, 1);
  assert.match(red.stderr, /fail on HEAD itself/);

  const clean = testedProject();
  clean.write("src/price.mjs", "export const total = (items) => items.reduce((sum, { price }) => sum + price, 0);\n");
  clean.commit("refactor: destructure");
  const refactor = clean.script("scripts/checks/test-proof.mjs");
  assert.equal(refactor.status, 0, refactor.stderr);
  assert.match(refactor.stdout, /No test changed/);
});

// A project with no JS tests of its own, so only the language under test runs.
function bareProject() {
  const p = project();
  p.git("branch", "-f", "main", "HEAD");
  return p;
}

const has = (tool, arg = "--version") => spawnSync(tool, [arg], { encoding: "utf8" }).status === 0;
const pytest = spawnSync("python3", ["-m", "pytest", "--version"], { encoding: "utf8" }).status === 0;

test("test-proof proves Python tests with pytest, from the folder with the pyproject.toml", { skip: !pytest && "no pytest" }, () => {
  const { write, commit, script } = bareProject();
  write("backend/pyproject.toml", '[project]\nname = "backend"\nversion = "0"\n');
  write("backend/src/shop/__init__.py", "");
  write("backend/src/shop/price.py", "def total(items):\n    return sum(items)\n");
  write("backend/tests/__init__.py", "");
  commit("feat: price");
  write("backend/src/shop/price.py", "def total(items, discount=0):\n    return sum(items) * (1 - discount)\n");
  write("backend/tests/test_price.py", "from shop.price import total\n\n\ndef test_discount():\n    assert total([10, 10], 0.5) == 10\n    assert total([10, 10]) == 20\n");
  write("backend/tests/conftest.py", "");
  write("backend/tests/test_sum.py", "def test_sum():\n    assert sum([1, 2]) == 3\n");
  commit("feat: discount");
  const dry = script("scripts/checks/test-proof.mjs", ["--base", "HEAD~1", "--dry-run"]);
  assert.match(dry.stdout, /Python: \(in backend\) python3 -m pytest tests\/test_price\.py tests\/test_sum\.py/, "conftest.py is support, not a test to run");
  const result = script("scripts/checks/test-proof.mjs", ["--base", "HEAD~1"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Proven/);
  assert.match(result.stdout, /on their own they prove nothing:\n {2}backend\/tests\/test_sum\.py\n/, "each file is checked on its own too");
  assert.doesNotMatch(result.stdout, / {2}backend\/tests\/test_price\.py/);

  const restated = bareProject();
  restated.write("pyproject.toml", '[project]\nname = "x"\nversion = "0"\n');
  restated.write("calc.py", "def double(n):\n    return n\n");
  restated.commit("feat: calc");
  restated.write("calc.py", "def double(n):\n    return n * 2\n");
  restated.write("test_calc.py", "def test_double():\n    assert 2 * 2 == 4\n");
  restated.commit("fix: double");
  const rejected = restated.script("scripts/checks/test-proof.mjs", ["--base", "HEAD~1"]);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /pass with or without/);
});

test("test-proof proves Go tests with go test", { skip: !has("go", "version") && "no go" }, () => {
  const { write, commit, script } = bareProject();
  write("svc/go.mod", "module example.test/svc\n\ngo 1.21\n");
  write("svc/price/price.go", "package price\n\nfunc Total(a, b int) int { return a }\n");
  commit("feat: price");
  write("svc/price/price.go", "package price\n\nfunc Total(a, b int) int { return a + b }\n");
  write("svc/price/price_test.go", 'package price\n\nimport "testing"\n\nfunc TestTotal(t *testing.T) {\n\tif Total(1, 2) != 3 {\n\t\tt.Fatal("wrong")\n\t}\n}\n');
  commit("fix: total adds");
  const result = script("scripts/checks/test-proof.mjs", ["--base", "HEAD~1"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Proven/);
});

test("test-proof proves Rust integration tests with cargo test", { skip: !has("cargo") && "no cargo" }, () => {
  const { write, commit, script } = bareProject();
  write("Cargo.toml", '[package]\nname = "calc"\nversion = "0.1.0"\nedition = "2021"\n');
  write("src/lib.rs", "pub fn double(n: i32) -> i32 { n }\n");
  commit("feat: calc");
  write("src/lib.rs", "pub fn double(n: i32) -> i32 { n * 2 }\n");
  write("tests/double.rs", "#[test]\nfn doubles() { assert_eq!(calc::double(2), 4); }\n");
  commit("fix: double");
  const result = script("scripts/checks/test-proof.mjs", ["--base", "HEAD~1"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Proven/);
});

test("test-proof proves Ruby minitest files", { skip: !has("ruby") && "no ruby" }, () => {
  const { write, commit, script } = bareProject();
  write("lib/calc.rb", "module Calc\n  def self.double(n) = n\nend\n");
  commit("feat: calc");
  write("lib/calc.rb", "module Calc\n  def self.double(n) = n * 2\nend\n");
  write("test/test_helper.rb", 'require "minitest/autorun"\n');
  write("test/calc_test.rb", 'require "test_helper"\nrequire "calc"\n\nclass CalcTest < Minitest::Test\n  def test_double = assert_equal(4, Calc.double(2))\nend\n');
  commit("fix: double");
  const dry = script("scripts/checks/test-proof.mjs", ["--base", "HEAD~1", "--dry-run"]);
  assert.doesNotMatch(dry.stdout, /test_helper\.rb/, "the helper is support, not a test");
  const result = script("scripts/checks/test-proof.mjs", ["--base", "HEAD~1"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Proven/);
});

test("test-proof picks each language's runner, and names code it cannot run", () => {
  const { write, commit, script } = bareProject();
  write("api/build.gradle.kts", "");
  write("api/gradlew", "");
  write("api/src/main/kotlin/Price.kt", "");
  write("svc/pom.xml", "");
  write("svc/src/main/java/Cart.java", "");
  write("web/composer.json", "{}");
  write("web/src/Cart.php", "");
  write("dotnet/Shop.Tests/Shop.Tests.csproj", "");
  write("app/mix.exs", "");
  write("mobile/pubspec.yaml", "");
  write("native/price.swift", "");
  commit("scaffold");
  write("api/src/main/kotlin/Price.kt", "// changed\n");
  write("api/src/test/kotlin/PriceTest.kt", "");
  write("svc/src/test/java/CartTest.java", "");
  write("web/tests/CartTest.php", "");
  write("dotnet/Shop.Tests/CartTests.cs", "");
  write("app/test/cart_test.exs", "");
  write("mobile/test/cart_test.dart", "");
  write("native/price.swift", "// changed\n");
  commit("tests");
  const dry = script("scripts/checks/test-proof.mjs", ["--base", "HEAD~1", "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  // Windows runs gradlew.bat, which this fixture lacks, so it falls back to gradle.
  assert.match(dry.stdout, /Java\/Kotlin: \(in api\) (?:\.\/gradlew|gradle) test --tests '\*PriceTest'/);
  assert.match(dry.stdout, /Java\/Kotlin: \(in svc\) mvn -q test -Dtest=CartTest/);
  assert.match(dry.stdout, /PHP: \(in web\) vendor\/bin\/phpunit tests\/CartTest\.php/);
  assert.match(dry.stdout, /\.NET: \(in dotnet\/Shop\.Tests\) dotnet test --filter "FullyQualifiedName~CartTests"/);
  assert.match(dry.stdout, /Elixir: \(in app\) mix test test\/cart_test\.exs/);
  assert.match(dry.stdout, /Dart: \(in mobile\) dart test test\/cart_test\.dart/);
  assert.match(dry.stdout, /Not covered by this proof[^]*native\/price\.swift/);
  assert.match(dry.stdout, /Sources taken out: 1/);
});

test("test-proof runs a chained test script up to its first runner, and skips dangling links in node_modules", () => {
  const change = (p) => {
    p.write("src/price.mjs", "export const total = (items, discount = 0) => items.reduce((sum, item) => sum + item.price, 0) * (1 - discount);\n");
    p.write("src/price.test.mjs", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "./price.mjs";\ntest("a discount lowers the total", () => assert.equal(total([{ price: 10 }, { price: 10 }], 0.1), 18));\n');
    p.commit("feat: discount codes");
    mkdirSync(join(p.dir, "node_modules"));
    symlinkSync("../packages/gone", join(p.dir, "node_modules/gone"));
  };
  // A step that refuses to be handed files, as a second suite's runner or a linter would.
  const strict = "process.exit(process.argv.length > 2 ? 1 : 0);\n";
  for (const [scripts, expected] of [
    [{ test: "node step.mjs && node --test && node step.mjs" }, /^JS\/TS: node step\.mjs && node --test src\/price\.test\.mjs$/m],
    [{ test: "npm run test:unit && npm run test:db", "test:unit": "node --test", "test:db": "node step.mjs" }, /^JS\/TS: npm run test:unit -- src\/price\.test\.mjs$/m],
    [{ test: "npm run test:all", "test:all": "node --test && node step.mjs" }, /^JS\/TS: node --test src\/price\.test\.mjs$/m],
    [{ test: "node --test" }, /^JS\/TS: npm test -- src\/price\.test\.mjs$/m],
  ]) {
    const p = testedProject();
    p.write("package.json", JSON.stringify({ name: "fixture", private: true, type: "module", scripts }));
    p.write("step.mjs", strict);
    p.commit("chore: scripts");
    p.git("branch", "-f", "main", "HEAD");
    change(p);
    assert.match(p.script("scripts/checks/test-proof.mjs", ["--dry-run"]).stdout, expected);
    const result = p.script("scripts/checks/test-proof.mjs");
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Proven/);
  }

  // The chain's `pre` script still runs, and an uncommitted edit of the scripts is not used.
  const p = testedProject();
  const manifest = (test) => JSON.stringify({ name: "fixture", private: true, type: "module", scripts: { pretest: "node setup.mjs", test } });
  p.write("package.json", manifest("node needs-setup.mjs && node --test && node step.mjs"));
  p.write("step.mjs", strict);
  p.write("setup.mjs", 'import { writeFileSync } from "node:fs";\nwriteFileSync("ready.txt", "");\n');
  p.write("needs-setup.mjs", 'import { readFileSync } from "node:fs";\nreadFileSync("ready.txt");\n');
  p.commit("chore: scripts");
  p.git("branch", "-f", "main", "HEAD");
  change(p);
  p.write("package.json", manifest("node --test --test-name-pattern=nothing && node step.mjs"));
  const result = p.script("scripts/checks/test-proof.mjs");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Proven/);
});

test("test-proof runs a Turborepo package's tests in its folder, since turbo takes no file names", () => {
  const p = testedProject();
  const manifest = (scripts) => JSON.stringify({ name: "fixture", private: true, type: "module", scripts });
  p.write("package.json", manifest({ test: "npx turbo run build test --concurrency 2" }));
  const code = (body) => p.write("apps/web/src/price.mjs", `export const total = (a, b, discount = 0) => ${body};\n`);
  p.write("apps/web/package.json", manifest({ test: "node --test" }));
  code("a + b");
  p.commit("chore: workspace");
  p.git("branch", "-f", "main", "HEAD");
  code("a + b - discount");
  p.write("apps/web/src/price.test.mjs", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { total } from "./price.mjs";\ntest("a discount lowers the total", () => assert.equal(total(10, 10, 3), 17));\n');
  p.commit("feat: discount");
  assert.match(p.script("scripts/checks/test-proof.mjs", ["--dry-run"]).stdout, /^JS\/TS: \(in apps\/web\) npm run test -- src\/price\.test\.mjs$/m);
  const result = p.script("scripts/checks/test-proof.mjs");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Proven/);
});
