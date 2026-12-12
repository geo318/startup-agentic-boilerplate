// The scorecard skill ships in both presets and as a plugin; its ratchet lets numbers only improve.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const scaffold = join(root, "project-setup/scripts/scaffold.mjs");
const base = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
const skill = ".agents/skills/scorecard";
const ratchet = join(root, "project-setup/templates", skill, "scripts/ratchet.mjs");

function render(lean) {
  const target = mkdtempSync(join(tmpdir(), "scorecard-"));
  const answersFile = join(target, "answers.json");
  writeFileSync(answersFile, JSON.stringify({ ...base, flags: { ...base.flags, LEAN: lean } }));
  const run = spawnSync(process.execPath, [scaffold, "--answers", answersFile, "--target", target], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return target;
}

// A scorecard whose metrics print fixed numbers.
function card(metrics) {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-"));
  mkdirSync(join(dir, "context/plans"), { recursive: true });
  const file = join(dir, "context/plans/scorecard.json");
  writeFileSync(file, JSON.stringify({ metrics }));
  const run = (...args) => spawnSync(process.execPath, [ratchet, ...args], { cwd: dir, encoding: "utf8" });
  return { file, run, read: () => JSON.parse(readFileSync(file, "utf8")).metrics };
}
const prints = (text) => `node -e "console.log('${text}'); process.exit(1)"`;

for (const lean of [false, true]) {
  test(`the ${lean ? "lean" : "full"} preset ships the scorecard, routed and checked`, () => {
    const target = render(lean);
    for (const file of [`${skill}/SKILL.md`, `${skill}/references/rubric.md`, `${skill}/scripts/ratchet.mjs`]) {
      assert.ok(existsSync(join(target, file)), `missing ${file}`);
      assert.doesNotMatch(readFileSync(join(target, file), "utf8"), /\{\{[#/]?[A-Z!a-z]/, `unresolved template syntax in ${file}`);
    }
    // The full AGENTS.md sits at its token budget, so there the skills guide routes to it.
    if (lean) assert.match(readFileSync(join(target, "AGENTS.md"), "utf8"), /scorecard/);
    assert.match(readFileSync(join(target, ".agents/README.md"), "utf8"), /skills\/scorecard\/SKILL\.md/);
    assert.match(readFileSync(join(target, ".agents/skills-index.md"), "utf8"), /scorecard.*Score an existing repository/);
    // CI enforces the ratchet from the skill's own copy, once /scorecard has written the file.
    const ci = readFileSync(join(target, ".github/workflows/ci.yml"), "utf8");
    assert.match(ci, /if \[ -f context\/plans\/scorecard\.json \]; then\n\s+node \.agents\/skills\/scorecard\/scripts\/ratchet\.mjs --base "origin\/main"/);
    const check = spawnSync(process.execPath, [join(target, "scripts/checks/docs-check.mjs"), "--root", target], { encoding: "utf8" });
    assert.doesNotMatch(check.stdout + check.stderr, /scorecard.*(broken|missing)|budget/i);
  });
}

test("the rubric scores every area with measures, caps and bands from 1 to 10", () => {
  const rubric = readFileSync(join(root, "project-setup/templates", skill, "references/rubric.md"), "utf8");
  const areas = [...rubric.matchAll(/^## ([A-Z]{3}): /gm)].map((match) => match[1]);
  assert.deepEqual(areas, ["SEC", "TST", "ARC", "DES", "STR", "COR", "STA", "DEP", "DEL", "DOC", "PRF"]);
  for (const section of rubric.split(/^## (?=[A-Z]{3}: )/m).slice(1)) {
    const id = section.slice(0, 3);
    assert.match(section, /\*\*Measure:\*\*/, `${id} says how to measure`);
    assert.match(section, /\*\*Caps:\*\*/, `${id} has caps`);
    for (const band of ["1–2", "3–4", "5–6", "7–8", "9", "10"]) {
      assert.match(section, new RegExp(`^\\| ${band} \\|`, "m"), `${id} is missing band ${band}`);
    }
  }
  const body = readFileSync(join(root, "project-setup/templates", skill, "SKILL.md"), "utf8");
  assert.match(body, /^context: fork$/m);
  assert.match(body, /Every point below 10 is a finding/);
  assert.match(body, /capped at the lowest area plus 2/);
  assert.match(body, /changes no source code/);
  assert.match(body, /Never print the value/);
});

test("the ratchet passes on equal numbers and fails when one gets worse", () => {
  const { run } = card([
    { name: "lint errors", run: prints("found 5 errors"), max: 5 },
    { name: "tests", run: prints("12"), min: 12 },
  ]);
  const same = run();
  assert.equal(same.status, 0, same.stdout + same.stderr);
  const worse = card([{ name: "lint errors", run: prints("6"), max: 5 }]).run();
  assert.equal(worse.status, 1);
  assert.match(worse.stderr, /lint errors: 6, max 5\. It got worse/);
  const fewer = card([{ name: "tests", run: prints("11"), min: 12 }]).run();
  assert.equal(fewer.status, 1);
});

test("the ratchet locks improvements in only with --update, and never loosens", () => {
  const { run, read } = card([
    { name: "lint errors", run: prints("3"), max: 5 },
    { name: "tests", run: prints("14"), min: 12 },
  ]);
  const seen = run();
  assert.equal(seen.status, 0);
  assert.match(seen.stdout, /--update to lock it in/);
  assert.deepEqual(read().map((metric) => metric.max ?? metric.min), [5, 12]);
  assert.equal(run("--update").status, 0);
  assert.deepEqual(read().map((metric) => metric.max ?? metric.min), [3, 14]);

  const worse = card([{ name: "lint errors", run: prints("9"), max: 5 }]);
  assert.equal(worse.run("--update").status, 1);
  assert.equal(worse.read()[0].max, 5, "--update never writes a worse value");
});

test("with --base, a dropped metric or a loosened limit fails unless the developer said why", () => {
  const { file, run } = card([
    { name: "lint errors", run: prints("5"), max: 5 },
    { name: "tests", run: prints("12"), min: 12 },
  ]);
  const dir = join(file, "../../..");
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: dir }).status, 0, args.join(" "));
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "scorecard");
  const write = (metrics) => writeFileSync(file, JSON.stringify({ metrics }));

  assert.equal(run("--base", "main").status, 0);
  write([{ name: "lint errors", run: prints("5"), max: 5 }]);
  const dropped = run("--base", "main");
  assert.equal(dropped.status, 1);
  assert.match(dropped.stderr, /tests: removed since main/);

  write([{ name: "lint errors", run: prints("7"), max: 7 }, { name: "tests", run: prints("12"), min: 12 }]);
  const loosened = run("--base", "main");
  assert.equal(loosened.status, 1);
  assert.match(loosened.stderr, /lint errors: limit loosened since main \(max 5 → 7\)/);

  write([
    { name: "lint errors", run: prints("7"), max: 7, loosened: "rule set widened to the tests folder" },
    { name: "tests", run: prints("12"), min: 12 },
  ]);
  const explained = run("--base", "main");
  assert.equal(explained.status, 0, explained.stdout + explained.stderr);
  assert.match(explained.stdout, /loosened on purpose: rule set widened/);

  write([{ name: "lint errors", run: prints("5"), max: 5 }]);
  const writeRemoved = (removed) => writeFileSync(file, JSON.stringify({ metrics: [{ name: "lint errors", run: prints("5"), max: 5 }], removed }));
  writeRemoved({ tests: "suite moved to another repository" });
  const removed = run("--base", "main");
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /tests: removed on purpose: suite moved/);

  // A reason already on the base excuses nothing: it would let every later change loosen again.
  write([
    { name: "lint errors", run: prints("7"), max: 7, loosened: "rule set widened" },
    { name: "tests", run: prints("12"), min: 12 },
  ]);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "loosened once");
  write([
    { name: "lint errors", run: prints("50"), max: 50, loosened: "rule set widened" },
    { name: "tests", run: prints("12"), min: 12 },
  ]);
  const stale = run("--base", "main");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /lint errors: limit loosened since main \(max 7 → 50\)/);

  assert.match(run("--base", "no-such-ref").stderr, /unknown base no-such-ref/);
});

test("the ratchet fails on a command that prints no number or a malformed metric", () => {
  const silent = card([{ name: "dupes", run: prints("none"), max: 1 }]).run();
  assert.equal(silent.status, 1);
  assert.match(silent.stderr, /dupes: printed no number/);
  assert.equal(card([{ name: "no limit", run: prints("1") }]).run().status, 1);
  const missing = spawnSync(process.execPath, [ratchet], { cwd: mkdtempSync(join(tmpdir(), "ratchet-")), encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no scorecard file/);
});

test("the catalogs, the adopt flow and the plugin name the skill", () => {
  assert.match(readFileSync(join(root, "project-setup/references/skills-catalog.md"), "utf8"), /`scorecard`/);
  assert.match(readFileSync(join(root, "project-setup/references/invariants-catalog.md"), "utf8"), /^\| P6 \|.*ratchet\.mjs/m);
  assert.match(readFileSync(join(root, "project-setup/references/adopt.md"), "utf8"), /^## Scorecard$/m);
  assert.match(readFileSync(join(root, "project-setup/SKILL.md"), "utf8"), /run `\/scorecard` once/);
  assert.match(readFileSync(join(root, "README.md"), "utf8"), /`scorecard`/);
  const plugin = join(root, "plugins/scorecard/skills/scorecard");
  assert.ok(existsSync(join(plugin, "scripts/ratchet.mjs")));
  assert.doesNotMatch(readFileSync(join(plugin, "SKILL.md"), "utf8"), /^context:/m);
});
