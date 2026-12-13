// design-check ships into every preset, is wired into CI, pre-push and the Stop hook, and holds
// SRP, DRY, open/closed, YAGNI and BLL/DAL findings at their baseline.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const scaffold = join(root, "project-setup/scripts/scaffold.mjs");
const base = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));

function render(flags = {}) {
  const target = mkdtempSync(join(tmpdir(), "design-check-"));
  const answersFile = join(target, "answers.json");
  writeFileSync(answersFile, JSON.stringify({ ...base, flags: { ...base.flags, ...flags } }));
  const run = spawnSync(process.execPath, [scaffold, "--answers", answersFile, "--target", target], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const git = (...args) => spawnSync("git", args, { cwd: target, encoding: "utf8" });
  git("init", "-q");
  const check = (...args) =>
    spawnSync(process.execPath, ["scripts/checks/design-check.mjs", ...args], { cwd: target, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(join(target, dirname(path)), { recursive: true });
    writeFileSync(join(target, path), text);
  };
  return { target, check, write, git };
}

const lines = (count) => "export const value = 1;\n".repeat(count);

for (const [name, flags] of [
  ["full", {}],
  ["lean", { LEAN: true }],
  ["monorepo with a UI", { MONOREPO: true, HAS_UI: true }],
  ["adopt", { ADOPT: true }],
]) {
  test(`the ${name} preset ships design-check with valid config and wires it in`, () => {
    const { target, check } = render(flags);
    assert.doesNotThrow(() => JSON.parse(readFileSync(join(target, "design-check.json"), "utf8")));
    assert.equal(existsSync(join(target, "context/design-baseline.json")), flags.ADOPT !== true);
    assert.match(readFileSync(join(target, ".github/workflows/ci.yml"), "utf8"), /scripts\/checks\/design-check\.mjs/);
    assert.match(readFileSync(join(target, ".githooks/pre-push"), "utf8"), /scripts\/checks\/design-check\.mjs/);
    assert.match(readFileSync(join(target, "scripts/checks/agent-stop.mjs"), "utf8"), /design-check\.mjs/);
    const clean = check();
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  });
}

test("each rule reports a new finding with its principle", () => {
  const { target, check, write } = render();
  write("src/modules/billing/big.ts", lines(501));
  write("src/modules/billing/statuses.ts", 'export const statuses = ["pending", "paid", "void"] as const;\n');
  write("src/db/schema.ts", "check(sql`status in ('pending', 'paid', 'void')`);\n");
  write("src/modules/billing/dispatch.ts", Array.from({ length: 9 }, (_, i) => `if (m.channel === "c${i}") {}\n`).join(""));
  write("src/modules/billing/mailer.ts", "export interface Mailer { send(): void }\nexport class Smtp implements Mailer { send() {} }\n");
  write("src/modules/billing/ports.ts", "export interface Clock { now(): Date }\nexport class SystemClock implements Clock { now() { return new Date(); } }\n");
  write("src/routes/invoices.ts", "const repo = createInvoiceRepository(db);\n");
  write("src/db/repositories/invoice-repository.ts", 'throw new PlanLimitError("over");\nthrow new Error("db down");\n');
  write("src/modules/ui/positions.ts", 'export const sides = ["top", "left", "right"];\n');
  write("src/modules/ui/positions-copy.ts", 'export const sides = ["top", "left", "right"];\n');
  write("src/modules/billing/picks.ts", 'type A = Pick<Invoice, "amount" | "status" | "total">;\n');
  write("src/modules/billing/picks-copy.ts", 'type B = Pick<Invoice, "amount" | "status" | "total">;\n');
  // Repositories throwing named errors is a project rule, added through forbid.
  const configPath = join(target, "design-check.json");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  config.forbid.push({
    name: "repository-decides",
    include: ["src/db/repositories/**"],
    pattern: "\\bthrow new (?!(?:NotFound)?Error\\()[A-Z]\\w*Error\\(",
    message: "a repository decides",
    principle: "BLL/DAL",
  });
  writeFileSync(configPath, JSON.stringify(config));

  const run = check();
  assert.equal(run.status, 1);
  for (const expected of [
    /size \(new\): src\/modules\/billing\/big\.ts has 501 lines.*\[SRP\]/,
    /one-home \(new\): \[paid, pending, void\].*src\/db\/schema\.ts, src\/modules\/billing\/statuses\.ts.*\[DRY\]/,
    /branching \(new\): src\/modules\/billing\/dispatch\.ts compares \.channel with a literal 9 times.*\[OCP\]/,
    /single-impl \(new\): Mailer .*\[YAGNI\]/,
    /forbid \(new\): src\/routes\/invoices\.ts: a route builds a repository.*\[BLL\/DAL\]/,
    /forbid \(new\): src\/db\/repositories\/invoice-repository\.ts: .*\(1x\) \[BLL\/DAL\]/,
  ]) {
    assert.match(run.stderr, expected);
  }
  // A port's single implementation, layout words, type-helper keys and a plain Error are not findings.
  assert.doesNotMatch(run.stderr, /Clock|top, left|amount|db down/);
});

test("the baseline holds existing findings, fails growth, and only ever lowers", () => {
  const { target, check, write } = render();
  write("src/modules/billing/big.ts", lines(520));
  write("src/a.ts", 'export const kinds = ["one", "two", "three"];\n');
  write("src/b.ts", 'export const kinds = ["one", "two", "three"];\n');
  const baseline = join(target, "context/design-baseline.json");
  writeFileSync(baseline, "{}\n");

  assert.equal(check().status, 1);
  writeFileSync(baseline, JSON.stringify({ size: { "module:src/modules/billing/big.ts": 520 }, "one-home": { "one,three,two": 2 } }));
  assert.equal(check().status, 0);
  assert.equal(check("--init").status, 2, "--init refuses to overwrite a baseline that holds findings");

  appendFileSync(join(target, "src/modules/billing/big.ts"), lines(1));
  const grown = check();
  assert.equal(grown.status, 1);
  assert.match(grown.stderr, /size \(was 520\): .*521 lines/);
  write("src/c.ts", 'export const kinds = ["three", "two", "one"];\n');
  assert.match(check().stderr, /one-home \(was 2\).*in 3 files/);

  write("src/c.ts", "export {};\n");
  write("src/modules/billing/big.ts", lines(510));
  const improved = check();
  assert.equal(improved.status, 0);
  assert.match(improved.stdout, /1 improvements; run with --update/);
  assert.equal(check("--update").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(baseline, "utf8")).size, { "module:src/modules/billing/big.ts": 510 });

  write("src/b.ts", "export {};\n");
  write("src/modules/billing/big.ts", lines(10));
  assert.equal(check("--update").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(baseline, "utf8")), {}, "resolved findings leave the baseline");
});

test("--files reports only findings that touch the given files", () => {
  const { check, write } = render();
  write("src/modules/billing/big.ts", lines(501));
  write("src/other.ts", "export const ok = true;\n");
  assert.equal(check("--files", "src/other.ts").status, 0);
  assert.equal(check("--files", "src/modules/billing/big.ts").status, 1);
});

test("--init records an adopted codebase's findings as its first baseline", () => {
  const { target, check, write } = render({ ADOPT: true });
  write("src/modules/billing/big.ts", lines(600));
  assert.equal(check().status, 1);
  const init = check("--init");
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /recorded 1 existing findings/);
  assert.equal(check().status, 0);
  assert.ok(existsSync(join(target, "context/design-baseline.json")));
});

test("a sync's empty baseline is filled by --init", () => {
  const { check, write } = render();
  write("src/modules/billing/big.ts", lines(600));
  assert.equal(check().status, 1);
  assert.equal(check("--init").status, 0);
  assert.equal(check().status, 0);
});

test("--base fails a baseline entry raised since the base unless the developer wrote why", () => {
  const { target, check, write, git } = render();
  const baseline = join(target, "context/design-baseline.json");
  write("src/modules/billing/big.ts", lines(520));
  writeFileSync(baseline, JSON.stringify({ size: { "module:src/modules/billing/big.ts": 520 } }));
  git("add", "-A");
  assert.equal(git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base").status, 0);
  assert.equal(check("--base", "HEAD").status, 0);

  appendFileSync(join(target, "src/modules/billing/big.ts"), lines(5));
  writeFileSync(baseline, JSON.stringify({ size: { "module:src/modules/billing/big.ts": 525 } }));
  const raised = check("--base", "HEAD");
  assert.equal(raised.status, 1);
  assert.match(raised.stderr, /baseline raised since HEAD: size module:src\/modules\/billing\/big\.ts \(520 → 525\)/);

  writeFileSync(
    baseline,
    JSON.stringify({
      size: { "module:src/modules/billing/big.ts": 525 },
      accepted: { "size module:src/modules/billing/big.ts": "generated table, split tracked in #12" },
    }),
  );
  const accepted = check("--base", "HEAD");
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /accepted on purpose: size .*generated table/);
  assert.equal(check("--update").status, 0);
  assert.equal(check("--base", "HEAD").status, 0, "--update keeps the reason for an entry it keeps");

  write("src/modules/billing/big.ts", lines(10));
  assert.equal(check("--update").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(baseline, "utf8")), {}, "a resolved entry takes its reason with it");

  const configPath = join(target, "design-check.json");
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace('"max": 500', '"max": 900'));
  assert.match(check("--base", "HEAD").stdout, /design-check\.json changed since HEAD/);
});
