// The /pin skill's measure: pin-check.mjs changes the code under a set of pinning tests and
// counts what they notice. Also: test-proof lets `pinned` tests pass on both versions.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// Without NODE_TEST_CONTEXT, a nested `node --test` reports its own exit status, not to this runner.
const { NODE_TEST_CONTEXT, ...env } = process.env;

const PRICE = `// Price of an order.
export function price(items, coupon) {
  let total = 0;
  for (const item of items) {
    total = total + item.price * item.count;
  }
  if (total >= 100 && coupon === "TEN") {
    total = total - 10;
  }
  if (!items.length) {
    return 0;
  }
  const shipping = total > 50 ? 0 : 5;
  return total + shipping;
}
`;
const pins = (...cases) =>
  `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { price } from "./price.mjs";\n${cases.join("\n")}\n`;
const SMALL = 'test("pins: a small order pays shipping", () => assert.equal(price([{ price: 10, count: 2 }]), 25));';
const LARGE = 'test("pins: a large order with the coupon", () => assert.equal(price([{ price: 60, count: 2 }], "TEN"), 110));';

function repo(dir) {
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
  const run = (script, args = [], extra = {}) =>
    spawnSync(process.execPath, [script, ...args], { cwd: extra.cwd ?? dir, encoding: "utf8", env: { ...env, ...extra.env } });
  return { dir, git, write, commit, run };
}

// A project set up from the templates, with `price` on main and a branch to work on.
function project(flags = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pin-"));
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.flags = { ...answers.flags, ...flags };
  writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", join(dir, "answers.json"), "--target", dir, "--no-count"], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  const p = repo(dir);
  p.write("package.json", JSON.stringify({ name: "fixture", private: true, type: "module", scripts: { test: "node --test" } }));
  p.write("src/price.mjs", PRICE);
  p.git("init", "-q", "-b", "main");
  p.commit("feat: price");
  p.git("checkout", "-qb", "feat/work");
  const check = (args = [], extra) => p.run(join(dir, "scripts/checks/pin-check.mjs"), args, extra);
  const proof = (args = []) => p.run(join(dir, "scripts/checks/test-proof.mjs"), args);
  return { ...p, check, proof };
}

function pinned() {
  const p = project();
  p.write("src/price.pinned.test.mjs", pins(SMALL, LARGE));
  p.commit("test: pin price");
  return p;
}

test("pin-check counts the changes the pins notice and lists the ones they miss", () => {
  const { check, git } = pinned();
  const result = check(["src/price.mjs"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Pins: src\/price\.pinned\.test\.mjs\nGreen twice on the committed code/);
  assert.match(result.stdout, / {2}noticed src\/price\.mjs:7 {2}`>=` → `<`\n/);
  assert.match(result.stdout, / {2}missed {2}src\/price\.mjs:7 {2}`&&` → `\|\|`\n/);
  assert.match(result.stdout, /Missed: the pins pass with the code changed like this\.\n {2}src\/price\.mjs:7 {2}`100` → `101`\n {6}if \(total >= 100 && coupon === "TEN"\) \{/);
  assert.match(result.stdout, /Pinned: 12 of 16 changes noticed \(75%\); 16 changes tried\./);
  assert.doesNotMatch(result.stdout, /price\.mjs:4 /, "the loop line is left alone");
  assert.equal(git("worktree", "list").split("\n").length, 1, "the scratch worktree is removed");
  assert.equal(git("status", "--porcelain"), "", "the real files are never touched");
});

test("pin-check takes a line range, a cap, --json and --min", () => {
  const { check } = pinned();
  const ranged = check(["src/price.mjs:7-9", "--mutants", "3", "--json"]);
  assert.equal(ranged.status, 0, ranged.stderr);
  const report = JSON.parse(ranged.stdout);
  assert.deepEqual(
    { tests: report.tests, candidates: report.candidates, noticed: report.noticed, missed: report.missed, percent: report.percent },
    { tests: ["src/price.pinned.test.mjs"], candidates: 6, noticed: 2, missed: 1, percent: 67 },
  );
  assert.deepEqual(
    report.mutants.map(({ file, line, change, result }) => `${file}:${line} ${change} ${result}`),
    ["src/price.mjs:7 `>=` → `<` noticed", "src/price.mjs:7 `&&` → `||` missed", "src/price.mjs:8 `-` → `+` noticed"],
    "the cap spreads over the candidates, the same way every run",
  );
});

test("--min fails below the percent, and paths are read from the current folder", () => {
  const { check, dir } = pinned();
  const inside = check(["price.mjs", "--tests", "price.pinned.test.mjs", "--min", "90"], { cwd: join(dir, "src") });
  assert.equal(inside.status, 1, inside.stdout + inside.stderr);
  assert.match(inside.stdout, /Pinned: 12 of 16/);
  assert.match(inside.stderr, /Below --min 90%\./);
  assert.equal(check(["src/price.mjs", "--min", "70"]).status, 0);
  // A custom test command, as a project with its own runner passes it.
  const custom = check(["src/price.mjs", "--command", "node --test {files}", "--mutants", "4"]);
  assert.equal(custom.status, 0, custom.stdout + custom.stderr);
  assert.match(custom.stdout, /Pinned: \d of 4 changes noticed/);
});

test("strings, comments, imports and loop conditions are not changed", () => {
  const { write, commit, check } = project();
  write(
    "src/label.mjs",
    [
      'import { price } from "./price.mjs";',
      "// total >= 100 && free",
      "export function label(n) {",
      '  const text = "a + b >= c";',
      "  for (let i = 0; i < n; i++) {}",
      "  /* 1 + 1 */",
      "  return n > 1 ? `${n} items - ${price([])}` : text; // 2 > 1",
      "}",
      "",
    ].join("\n"),
  );
  write(
    "src/label.pinned.test.mjs",
    'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { label } from "./label.mjs";\ntest("pins", () => {\n  assert.equal(label(1), "a + b >= c");\n  assert.equal(label(2), "2 items - 0");\n});\n',
  );
  commit("test: pin label");
  const report = JSON.parse(check(["src/label.mjs", "--json"]).stdout);
  assert.deepEqual(
    report.mutants.map(({ line, change, result }) => `${line} ${change} ${result}`),
    ["7 `>` → `<=` noticed", "7 `1` → `2` noticed"],
  );

  // A language with # comments and docstrings; these pins never reach it.
  write("src/rules.py", ['"""Rules: a + b', "and c >= 1", '"""', "# x == 1", "def ok(a, b):", "    if a and not b:", "        return a == 1", "    return False", ""].join("\n"));
  commit("feat: rules");
  const python = check(["src/rules.py", "--tests", "src/label.pinned.test.mjs", "--json"]);
  assert.equal(python.status, 1);
  assert.match(python.stderr, /The pins noticed none of the changes: they do not reach this code\./);
  assert.deepEqual(
    JSON.parse(python.stdout).mutants.map(({ line, change }) => `${line} ${change}`),
    ["6 `and` → `or`", "6 `not` taken out", "7 `==` → `!=`", "7 `1` → `2`", "8 `False` → `True`"],
  );
});

test("pin-check refuses pins it cannot trust", () => {
  const none = project();
  assert.match(none.check(["src/price.mjs"]).stderr, /No pins found\. Name them with `pinned`/);
  assert.match(none.check([]).stderr, /usage: pin-check\.mjs/);
  assert.match(none.check(["src/price.mjs", "--fast"]).stderr, /unknown argument: --fast/);

  none.write("src/price.pinned.test.mjs", pins(SMALL));
  const uncommitted = none.check(["src/price.mjs", "--tests", "src/price.pinned.test.mjs"]);
  assert.equal(uncommitted.status, 1);
  assert.match(uncommitted.stderr, /Not in the committed HEAD[^\n]*\n {2}src\/price\.pinned\.test\.mjs/);
  none.commit("test: pin price");
  none.write("src/price.mjs", PRICE.replace("total - 10", "total - 20"));
  assert.match(none.check(["src/price.mjs"]).stderr, /Uncommitted changes in the pins or in the code they pin/);

  const wrong = project();
  wrong.write("src/price.pinned.test.mjs", pins(SMALL.replace("25", "20")));
  wrong.commit("test: pin price");
  const failing = wrong.check(["src/price.mjs"]);
  assert.equal(failing.status, 1);
  assert.match(failing.stderr, /The pins fail on the code as it is, so they do not record what it does:\n\$ npm test -- src\/price\.pinned\.test\.mjs/);

  const flaky = project();
  const counter = join(mkdtempSync(join(tmpdir(), "pin-count-")), "runs");
  writeFileSync(counter, "0");
  flaky.write(
    "src/price.pinned.test.mjs",
    'import assert from "node:assert/strict";\nimport { readFileSync, writeFileSync } from "node:fs";\nimport { test } from "node:test";\nconst runs = Number(readFileSync(process.env.PIN_COUNTER, "utf8")) + 1;\nwriteFileSync(process.env.PIN_COUNTER, String(runs));\ntest("pins", () => assert.equal(runs, 1));\n',
  );
  flaky.commit("test: pin price");
  const twice = flaky.check(["src/price.mjs"], { env: { PIN_COUNTER: counter } });
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /passed once and failed on the next run of the same code/);
  assert.equal(flaky.git("worktree", "list").split("\n").length, 1);
});

test("pins written after the code changed are called out", () => {
  const { write, commit, check } = project();
  write("src/price.mjs", PRICE.replace("total > 50", "total > 40"));
  commit("feat: cheaper shipping");
  write("src/price.pinned.test.mjs", pins(SMALL, LARGE));
  commit("test: pin price");
  const result = check(["src/price.mjs", "--mutants", "2"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Already changed on this branch, so the pins record the code after that change, not before it:\n {2}src\/price\.mjs/);
  assert.match(result.stdout, /2 of 16 possible changes tried/);
});

test("test-proof lets pinned tests pass with and without the change, and nothing else", () => {
  const refactor = pinned();
  refactor.write("src/price.mjs", PRICE.replace("total = total + item.price * item.count;", "total += item.price * item.count;"));
  refactor.commit("refactor: shorter sum");
  const kept = refactor.proof();
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  assert.match(kept.stdout, /Only pins changed \(`pinned` in the file name\): they pass with and without the source changes/);

  // A hollow test next to the pins is still rejected, and only it is named.
  refactor.write("src/extra.test.mjs", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("sums", () => assert.equal(1 + 1, 2));\n');
  refactor.commit("test: extra");
  const hollow = refactor.proof();
  assert.equal(hollow.status, 1);
  assert.match(hollow.stderr, /pass with or without the branch's source changes[^\n]*\n {2}src\/extra\.test\.mjs\nMake at least one/);

  // A change in behavior: the test of the new behavior proves it; the pins that still hold are
  // not reported as proving nothing.
  const changed = pinned();
  changed.write("src/price.mjs", PRICE.replace("total > 50", "total > 40"));
  changed.write("src/shipping.test.mjs", 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { price } from "./price.mjs";\ntest("over 40 ships free, 40 pays", () => assert.deepEqual([40, 41].map((each) => price([{ price: each, count: 1 }])), [45, 41]));\n');
  changed.commit("feat: free shipping from 40");
  const proven = changed.proof();
  assert.equal(proven.status, 0, proven.stdout + proven.stderr);
  assert.match(proven.stdout, /Proven/);
  assert.doesNotMatch(proven.stdout, /on their own they prove nothing/);
});

test("the agent-guard plugin measures pins through gate.mjs, in a project that was never set up", () => {
  const dir = mkdtempSync(join(tmpdir(), "pin-plugin-"));
  const p = repo(dir);
  p.write("package.json", JSON.stringify({ name: "fixture", private: true, type: "module", scripts: { test: "node --test" } }));
  p.write("src/price.mjs", PRICE);
  p.git("init", "-q", "-b", "main");
  p.commit("feat: price");
  p.git("checkout", "-qb", "feat/work");
  p.write("src/price.pinned.test.mjs", pins(SMALL, LARGE));
  p.commit("test: pin price");
  const result = p.run(join(root, "plugins/agent-guard/scripts/gate.mjs"), ["pin", "src/price.mjs:7-14"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Pinned: 9 of 13 changes noticed \(69%\)/);
  const skill = readFileSync(join(root, "plugins/agent-guard/skills/pin/SKILL.md"), "utf8");
  assert.match(skill, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/gate\.mjs" pin <source file>/);
  assert.doesNotMatch(skill, /scripts\/checks\//);
});

test("a set up project gets the skill and its script; the lean preset gets the script", () => {
  const full = project();
  assert.ok(existsSync(join(full.dir, ".agents/skills/pin/SKILL.md")));
  assert.match(readFileSync(join(full.dir, ".agents/skills-index.md"), "utf8"), /pin\/SKILL\.md/);
  assert.match(readFileSync(join(full.dir, "AGENTS.md"), "utf8"), /`\/pin`/);
  const lean = project({ LEAN: true });
  assert.ok(!existsSync(join(lean.dir, ".agents/skills/pin")));
  assert.ok(existsSync(join(lean.dir, "scripts/checks/pin-check.mjs")));
});

const pytest = spawnSync("python3", ["-m", "pytest", "--version"], { encoding: "utf8" }).status === 0;

test("pin-check measures Python pins with pytest", { skip: !pytest && "no pytest" }, () => {
  const { write, commit, check } = project();
  write("backend/pyproject.toml", '[project]\nname = "backend"\nversion = "0"\n');
  write("backend/price.py", '"""Shipping: free above 50."""\n\n\ndef shipping(total, member=False):\n    if total > 50 or member:\n        return 0\n    return 5\n');
  write("backend/test_price_pinned.py", "from price import shipping\n\n\ndef test_small():\n    assert shipping(10) == 5\n\n\ndef test_large():\n    assert shipping(60) == 0\n");
  commit("test: pin shipping");
  const result = check(["backend/price.py"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  // Same-length changes (`0` → `1`) are seen too: no stale bytecode is reused between runs.
  assert.match(result.stdout, / {2}noticed backend\/price\.py:6 {2}`0` → `1`\n/);
  assert.match(result.stdout, / {2}missed {2}backend\/price\.py:5 {2}`50` → `51`\n/);
  assert.match(result.stdout, /Pinned: 5 of 6 changes noticed \(83%\)/);
});
