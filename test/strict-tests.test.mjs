// The tests an agent writes have to catch bugs: test-proof plants some in the changed lines, and
// the Stop check names new tests that cannot fail.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// Without NODE_TEST_CONTEXT, a nested `node --test` reports its own exit status, not to this runner.
const { NODE_TEST_CONTEXT, ...env } = process.env;
const IMPORTS = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\n';

// A project on a branch, with the agent-guard plugin's copies of the checks run on it.
function branch(files) {
  const dir = mkdtempSync(join(tmpdir(), "strict-"));
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.test", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const commit = (changed) => {
    for (const [path, text] of Object.entries(changed)) write(path, text);
    git("add", ".");
    git("commit", "-qm", "work");
  };
  git("init", "-q", "-b", "main");
  commit({ "package.json": JSON.stringify({ type: "module", scripts: { test: "node --test" } }), ...files });
  git("checkout", "-qb", "feat/work");
  const gate = (args, input) =>
    spawnSync(process.execPath, [join(root, "plugins/agent-guard/scripts/gate.mjs"), ...args], { cwd: dir, encoding: "utf8", env, input });
  return { dir, git, write, commit, proof: (...args) => gate(["proof", ...args]), stop: () => gate(["stop"], JSON.stringify({ cwd: dir, session_id: "s" })) };
}

const PRICE = `export function price(total, coupon) {
  const shipping = total >= 50 ? 0 : 5;
  if (coupon === "TEN" && total > 20) {
    return total + shipping - 10;
  }
  return total + shipping;
}
`;
const priceTest = (...rows) =>
  `${IMPORTS}import { price } from "./price.mjs";\n${rows.map(([total, coupon, paid]) => `test("${total} ${coupon}", () => assert.equal(price(${total}, "${coupon}"), ${paid}));`).join("\n")}\n`;
const LIMITS = [[49, "", 54], [50, "", 50], [20, "TEN", 25], [21, "TEN", 16], [21, "X", 26]];
const TYPES_ONLY = `${IMPORTS}import { price } from "./price.mjs";\ntest("returns a number", () => assert.equal(typeof price(10, "TEN"), "number"));\n`;

test("tests of a new file that miss its bugs are rejected with each bug's line; tests of its limits pass", () => {
  const weak = branch({});
  weak.commit({ "src/price.mjs": PRICE, "src/price.test.mjs": TYPES_ONLY });
  const rejected = weak.proof("--mark");
  assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
  assert.match(rejected.stdout, /Planted bugs: 0 of 6 caught \(0%\)/);
  assert.match(rejected.stderr, /src\/price\.mjs:2 {2}`>=` → `>`/);
  assert.doesNotMatch(rejected.stdout, /Recorded/);

  const strict = branch({});
  strict.commit({ "src/price.mjs": PRICE, "src/price.test.mjs": priceTest(...LIMITS) });
  const passed = strict.proof("--mark");
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /Size: 5 new or changed test cases in 8 lines, for 7 lines of code\.\nPlanted bugs: 6 of 6 caught \(100%\)\./);
  assert.match(passed.stdout, /Recorded/);
});

test("a call left out of the change is a planted bug, and a mocked-away check misses it", () => {
  const code = "export async function signUp(users, mail, name) {\n  await users.save(name);\n  await mail.send(name);\n  return name;\n}\n";
  const body = (checks) => `${IMPORTS}import { signUp } from "./sign-up.mjs";\ntest("signs up", async () => {\n  const saved = [];\n  const sent = [];\n  const name = await signUp({ save: async (n) => saved.push(n) }, { send: async (n) => sent.push(n) }, "Ana");\n${checks}});\n`;
  const p = branch({});
  p.commit({ "src/sign-up.mjs": code, "src/sign-up.test.mjs": body('  assert.equal(name, "Ana");\n') });
  const missed = p.proof();
  assert.equal(missed.status, 1, missed.stdout);
  assert.match(missed.stderr, /sign-up\.mjs:2 {2}the call left out\n {6}await users\.save\(name\);\n {2}src\/sign-up\.mjs:3 {2}the call left out/);
  p.commit({ "src/sign-up.test.mjs": body('  assert.deepEqual([name, saved, sent], ["Ana", ["Ana"], ["Ana"]]);\n') });
  const caught = p.proof();
  assert.equal(caught.status, 0, caught.stdout + caught.stderr);
});

test("each check of a condition is left out in turn, so a forgotten owner check is named", () => {
  const code =
    "export function cancel(bookings, id, guest) {\n  const found = bookings.get(id);\n  if (!found || found.guest !== guest) {\n    return null;\n  }\n  return found;\n}\n";
  const rows = '  assert.equal(cancel(all, 2, "Ana"), null);\n  assert.equal(cancel(all, 1, "Ana"), all.get(1));\n';
  const body = (more) => `${IMPORTS}import { cancel } from "./cancel.mjs";\ntest("cancels", () => {\n  const all = new Map([[1, { guest: "Ana" }]]);\n${rows}${more}});\n`;
  const p = branch({});
  p.commit({ "src/cancel.mjs": code, "src/cancel.test.mjs": body("") });
  const missed = p.proof();
  assert.equal(missed.status, 1, missed.stdout);
  assert.match(missed.stderr, /src\/cancel\.mjs:3 {2}`found\.guest !== guest` not checked/);
  assert.doesNotMatch(missed.stderr, /`!found` not checked/);
  p.commit({ "src/cancel.test.mjs": body('  assert.equal(cancel(all, 1, "Bob"), null);\n') });
  const caught = p.proof();
  assert.equal(caught.status, 0, caught.stdout + caught.stderr);
});

test("only changed lines are judged, an older test counts, and a useless new file has to go", () => {
  const before = { "src/price.mjs": PRICE.replace("total >= 50", "total >= 60"), "src/price.test.mjs": priceTest(...LIMITS.slice(2)) };
  const p = branch(before);
  // One changed line, so one bug; the untested rest of the file is not the branch's business.
  p.commit({ "src/price.mjs": PRICE, "src/shipping.test.mjs": priceTest([49, "", 54], [50, "", 50]) });
  const small = p.proof();
  assert.equal(small.status, 0, small.stdout + small.stderr);
  assert.match(small.stdout, /Planted bugs: 1 of 1 caught/);

  // The coupon rule changes form; the test that was there before catches its bugs.
  const older = branch({ "src/price.mjs": "export const price = (total) => total;\n", "src/price.test.mjs": `${IMPORTS}test("none yet", () => {});\n`, "src/coupon.test.mjs": priceTest([60, "", 60]) });
  older.commit({ "src/price.mjs": PRICE, "src/price.test.mjs": priceTest(...LIMITS), "src/types.test.mjs": TYPES_ONLY });
  const useless = older.proof();
  assert.equal(useless.status, 1, useless.stdout);
  assert.match(useless.stderr, /catch none of the bugs[^\n]*\n {2}src\/types\.test\.mjs {2}\(0 of 6\)\nDelete them/);
});

test("a bug that only an older test catches needs no new test", () => {
  const p = branch({ "src/price.mjs": PRICE.replace("total > 20", "total > 20.5"), "src/old.test.mjs": priceTest(...LIMITS.slice(2)) });
  p.commit({ "src/price.mjs": PRICE.replace("total > 20", "total >= 21").replace(">= 50", ">= 40"), "src/price.test.mjs": priceTest([39, "", 44], [40, "", 40]) });
  const result = p.proof();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Planted bugs: 4 of 4 caught/);
});

test("code tested through a re-export is judged by all its bugs, not by the first one missed", () => {
  const math = "export const banner = (on) => on === true;\nexport function compute(a, b) {\n  const sum = a + b;\n  const twice = sum * 2;\n  const less = twice - 3;\n  return less / 5;\n}\n";
  const p = branch({});
  p.commit({ "src/math.mjs": math, "src/api.mjs": 'export { compute } from "./math.mjs";\n', "src/api.test.mjs": `${IMPORTS}import { compute } from "./api.mjs";\ntest("computes", () => assert.equal(compute(3, 1), 1));\n` });
  const result = p.proof();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Planted bugs: 4 of 5 caught \(80%\)/);
});

test("test-proof-ignore needs a reason, and the reason is printed", () => {
  const code = (comment) => `export const size = (items) => items.length;\nexport const wide = (px) => px > 640;${comment}\n`;
  const tests = `${IMPORTS}import { size } from "./ui.mjs";\ntest("size", () => assert.equal(size([1, 2]), 2));\n`;
  const run = (comment) => {
    const p = branch({});
    p.commit({ "src/ui.mjs": code(comment), "src/ui.test.mjs": tests });
    return p.proof();
  };
  assert.equal(run(" // test-proof-ignore:").status, 1);
  const excused = run(" // test-proof-ignore: cosmetic breakpoint");
  assert.equal(excused.status, 0, excused.stdout + excused.stderr);
  assert.match(excused.stdout, /src\/ui\.mjs:2 {2}cosmetic breakpoint/);
  assert.equal(run(" // test-proof-ignore: cosmetic breakpoint\r").status, 0, "a file with Windows line ends");
});

test("a build tool that goes by file times sees a bug planted after a slow first build", () => {
  // Like cargo and make: builds again only when the source is newer than the last build.
  const build = `import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, statSync } from "node:fs";
const [from, to] = ["src/price.mjs", "built.mjs"];
if (existsSync(from) && (!existsSync(to) || statSync(from).mtimeMs > statSync(to).mtimeMs)) {
  if (!existsSync(to)) await new Promise((done) => setTimeout(done, 3000));
  copyFileSync(from, to);
}
process.exit(spawnSync(process.execPath, ["--test", ...process.argv.slice(2)], { stdio: "inherit" }).status);
`;
  const p = branch({ "build.mjs": build, "src/price.mjs": PRICE.replace(">= 50", ">= 60"), ".gitignore": "built.mjs\n" });
  p.commit({ "src/price.mjs": PRICE, "src/price.test.mjs": priceTest(...LIMITS).replace("./price.mjs", "../built.mjs") });
  const script = join(root, "plugins/agent-guard/scripts/test-proof.mjs");
  const result = spawnSync(process.execPath, [script, "--base", "main", "--command", "node build.mjs {files}"], { cwd: p.dir, encoding: "utf8", env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Planted bugs: 1 of 1 caught/);
});

test("the Stop check names new tests that cannot fail, once, and leaves real and old ones alone", () => {
  const old = 'test("old", () => { expect(a).toBeDefined(); });\n';
  const p = branch({ "src/a.test.ts": old, ".claude/agent-guard.json": JSON.stringify({ mode: "strict" }) });
  p.write(
    "src/a.test.ts",
    `${old}test("mirror", () => {
  expect(slug("A b")).toBe(slug("A b"));
});
test("constant", () => {
  expect(true).toBe(true);
});
test("checks the total", () => {
  total([1, 2]);
});
test("exists", () => {
  const made = make();
  expect(made).toBeDefined();
  expect(typeof made.id).toBe("string");
});
it("calls it", () => {
  expect(send).toHaveBeenCalled();
});
test("renders", () => {
  expect(html).toMatchSnapshot();
});
test("value", () => {
  expect(made).toBeDefined();
  expect(slug("A b")).toBe("a-b");
});
test("charged once", () => {
  expect(charge).toHaveBeenCalledWith(4750);
});
test("on screen", () => {
  expect(screen.getByText("Paid")).toBeTruthy();
});
test("through a helper", () => {
  expectInvoice(make());
});
test.todo("later");
`,
  );
  p.write("tests/test_a.py", "def test_same():\n    assert total([1]) == total([1])\n\n\ndef test_there():\n    assert make() is not None\n\n\ndef test_sum():\n    assert total([1, 2]) == 3\n");
  const first = p.stop();
  assert.equal(first.status, 2, first.stdout + first.stderr);
  const named = [...first.stderr.matchAll(/^ {2}(\S+:\d+) /gm)].map(([, place]) => place);
  assert.deepEqual(named, ["src/a.test.ts:3", "src/a.test.ts:6", "src/a.test.ts:8", "src/a.test.ts:11", "src/a.test.ts:16", "src/a.test.ts:20", "tests/test_a.py:2", "tests/test_a.py:5"]);
  p.stop();
  assert.doesNotMatch(p.stop().stderr, /stay green/, "reported once");
});

test("both presets ship the skill, its scripts and the Stop check", () => {
  for (const LEAN of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), "strict-render-"));
    const base = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
    writeFileSync(join(dir, "answers.json"), JSON.stringify({ ...base, flags: { ...base.flags, LEAN } }));
    const target = join(dir, "project");
    const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", join(dir, "answers.json"), "--target", target, "--no-count"], { encoding: "utf8" });
    assert.equal(render.status, 0, render.stderr);
    spawnSync("git", ["init", "-q"], { cwd: target });
    writeFileSync(join(target, "a.test.ts"), 'test("same", () => {\n  expect(f(1)).toBe(f(1));\n});\n');
    const stop = spawnSync(process.execPath, [join(target, "scripts/checks/agent-stop.mjs")], { cwd: target, input: JSON.stringify({ cwd: target, session_id: "s" }), encoding: "utf8", env });
    assert.match(stop.stderr, /a\.test\.ts:2 {2}compares a value with itself/);
    assert.match(readFileSync(join(target, "AGENTS.md"), "utf8"), /strict-tests\/SKILL\.md/);
    assert.match(readFileSync(join(target, ".agents/skills/strict-tests/SKILL.md"), "utf8"), /test-proof\.mjs/);
  }
});

test("tests that fail the second time on the same code do not count as catching bugs", () => {
  const p = branch({});
  const once = `import { existsSync, writeFileSync } from "node:fs";\ntest("runs once", () => {\n  assert.ok(!existsSync("ran.txt"));\n  writeFileSync("ran.txt", "");\n});\n`;
  p.commit({ "src/price.mjs": PRICE, "src/price.test.mjs": `${TYPES_ONLY}${once}` });
  const result = p.proof("--mark");
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /passed once and then failed on the same code/);
  assert.doesNotMatch(result.stdout, /Planted bugs|Recorded/);
});
