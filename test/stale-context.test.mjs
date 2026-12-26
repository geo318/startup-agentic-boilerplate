// Stale-context check: docs that name paths or package scripts git knows are gone, and docs
// much older than the code they name.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const script = join(root, "project-setup/templates/scripts/checks/stale-context.mjs");
const scaffold = join(root, "project-setup/scripts/scaffold.mjs");
const cli = join(root, "bin/cli.mjs");
const base = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
const tmp = () => mkdtempSync(join(tmpdir(), "stale-"));

const git = (dir, args, date = "2026-01-01T12:00:00Z") => {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"];
  const result = spawnSync("git", [...identity, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  assert.equal(result.status, 0, `git ${args.join(" ")}\n${result.stderr}`);
  return result.stdout.trim();
};
const write = (dir, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
};
const commit = (dir, message, date) => {
  git(dir, ["add", "-A"], date);
  git(dir, ["commit", "-q", "-m", message], date);
  return git(dir, ["rev-parse", "--short", "HEAD"]);
};
function repo(files) {
  const dir = tmp();
  git(dir, ["init", "-q"]);
  write(dir, files);
  commit(dir, "start");
  return dir;
}
const check = (dir, ...extra) => {
  const result = spawnSync(process.execPath, [script, "--root", dir, ...extra], { encoding: "utf8" });
  return { ...result, text: result.stdout + result.stderr };
};
const json = (dir, ...extra) => JSON.parse(check(dir, "--json", ...extra).stdout);

test("a moved file named in a doc is reported with the commit and where it went", () => {
  const dir = repo({
    "README.md": "Start in `src/server/boot.ts`.\n",
    "src/server/boot.ts": "export const boot = () => 'a fairly long line so git sees the move';\n",
  });
  assert.equal(check(dir).status, 0);
  mkdirSync(join(dir, "src/app"));
  renameSync(join(dir, "src/server/boot.ts"), join(dir, "src/app/boot.ts"));
  const sha = commit(dir, "move boot", "2026-02-03T12:00:00Z");
  const result = check(dir);
  assert.equal(result.status, 1);
  assert.match(result.text, /README\.md:1 — path `src\/server\/boot\.ts` is gone/);
  assert.ok(result.text.includes(`removed in ${sha}, 2026-02-03; it moved to \`src/app/boot.ts\``), result.text);
  assert.match(result.text, /1 gone/);
});

test("a removed folder, a doc-relative path and a file run in a shell block are reported", () => {
  const dir = repo({
    "docs/guide.md": "Jobs live in `workers/` and the helper is `helpers/run.mjs`.\n\n```bash\nnode tools/seed.mjs --fast\n```\n",
    "docs/helpers/run.mjs": "export {};\n",
    "workers/mail.ts": "export {};\n",
    "tools/seed.mjs": "export {};\n",
  });
  assert.equal(check(dir).status, 0);
  for (const path of ["docs/helpers", "workers", "tools"]) rmSync(join(dir, path), { recursive: true });
  commit(dir, "remove");
  const { broken } = json(dir);
  assert.deepEqual(
    broken.map(({ doc, line, kind, name }) => `${doc}:${line} ${kind} ${name}`),
    ["docs/guide.md:1 path workers", "docs/guide.md:1 path helpers/run.mjs", "docs/guide.md:4 path tools/seed.mjs"],
  );
});

test("a removed package script is reported; scripts that exist and manager commands are not", () => {
  const manifest = (scripts) => `${JSON.stringify({ name: "x", scripts }, null, 2)}\n`;
  const dir = repo({
    "package.json": manifest({ test: "node --test", "lint:css": "stylelint .", build: "tsc" }),
    "README.md": "Run `pnpm lint:css`, then `npm run build` and `npm test`.\n\n```sh\n$ pnpm install && pnpm add left-pad\nyarn build\n```\n",
  });
  assert.equal(check(dir).status, 0);
  write(dir, { "package.json": manifest({ test: "node --test" }) });
  const sha = commit(dir, "drop scripts");
  const { broken } = json(dir);
  assert.deepEqual(
    broken.map(({ line, kind, name, commit: at }) => `${line} ${kind} ${name} ${at}`),
    [`1 script lint:css ${sha}`, `1 script build ${sha}`, `5 script build ${sha}`],
  );
  assert.match(check(dir).text, /README\.md:1 — package script `lint:css` is gone/);
});

test("a removal that is not committed yet is reported as such", () => {
  const dir = repo({
    "package.json": '{\n  "scripts": {\n    "seed": "node seed.mjs"\n  }\n}\n',
    "README.md": "See `lib/old.ts` and run `npm run seed`.\n",
    "lib/old.ts": "export {};\n",
  });
  rmSync(join(dir, "lib/old.ts"));
  write(dir, { "package.json": '{\n  "scripts": {}\n}\n' });
  const result = check(dir);
  assert.equal(result.status, 1);
  assert.match(result.text, /path `lib\/old\.ts` is gone \(your uncommitted changes remove it\)/);
  assert.match(result.text, /package script `seed` is gone \(your uncommitted changes remove it\)/);
});

test("names the repository never had are not reported", () => {
  const dir = repo({
    "package.json": '{ "scripts": { "test": "node --test" } }\n',
    "README.md": [
      "Create `src/routes/hello.ts`, send `application/json`, see `docs/<topic>.md` and `src/**/*.ts`.",
      "Then `npm run deploy` (a script you add), `pnpm dlx create-thing` and `https://example.com/a/b`.",
      "",
      "```ts",
      "import x from 'lib/removed.ts';",
      "```",
      "",
    ].join("\n"),
    "lib/keep.ts": "export {};\n",
  });
  const result = check(dir);
  assert.equal(result.status, 0, result.text);
  assert.match(result.text, /0 gone/);
});

test("records of the past, fixtures and lines marked stale-ok are left alone", () => {
  const gone = "The old entry was `src/legacy/start.ts`.\n";
  const dir = repo({
    "src/legacy/start.ts": "export {};\n",
    "CHANGELOG.md": gone,
    "docs/archive/2025.md": gone,
    "docs/adr/0001-entry.md": gone,
    "test/fixtures/sample.md": gone,
    "docs/now.md": `${gone.trim()} <!-- stale-ok: kept as history -->\n`,
  });
  rmSync(join(dir, "src"), { recursive: true });
  commit(dir, "remove legacy");
  const result = check(dir);
  assert.equal(result.status, 0, result.text);
  write(dir, { "docs/now.md": gone });
  assert.equal(check(dir).status, 1);
});

test("a line that says the thing is gone, or not to be made, is not reported", () => {
  const dir = repo({
    "README.md": [
      "The posts were converted by `tools/convert.mjs`, which is in Git's history.",
      "`src/old/api.ts` was removed in favour of the new client.",
      "Don't add a `legacy/` folder.",
      "Start in `src/old/main.ts`.",
      "",
    ].join("\n"),
    "tools/convert.mjs": "export {};\n",
    "src/old/api.ts": "export {};\n",
    "src/old/main.ts": "export {};\n",
    "legacy/x.txt": "x\n",
  });
  for (const path of ["tools", "src", "legacy"]) rmSync(join(dir, path), { recursive: true });
  commit(dir, "clean up");
  const report = json(dir);
  assert.deepEqual(report.broken.map(({ line, name }) => `${line} ${name}`), ["4 src/old/main.ts"]);
  assert.equal(report.told, 3);
  assert.match(check(dir).text, /1 gone, 3 named on purpose, 0 older/);
});

test("release notes and test data are skipped; .mdx, .mdc and .rst are read", () => {
  const gone = "The entry was `src/legacy/start.ts`.\n";
  const dir = repo({
    "src/legacy/start.ts": "export {};\n",
    "docs/release-notes.md": gone,
    "NEWS.rst": gone,
    "scripts/tests/data/en_doc.md": gone,
    "tests/README.md": gone,
    "docs/guide.mdx": gone,
    ".cursor/rules/entry.mdc": gone,
    "docs/api.rst": "The entry is ``src/legacy/start.ts``.\n",
  });
  rmSync(join(dir, "src"), { recursive: true });
  commit(dir, "remove legacy");
  assert.deepEqual(
    json(dir).broken.map(({ doc }) => doc).sort(),
    [".cursor/rules/entry.mdc", "docs/api.rst", "docs/guide.mdx", "tests/README.md"],
  );
});

test("a build-plan folder and skills the skills CLI installed are not about this repository now", () => {
  const stale = "See `src/gone.ts`.\n";
  const dir = repo({
    "src/gone.ts": "export {};\n",
    "docs/build-plan/m1.md": stale,
    ".agents/skills/upstream/SKILL.md": stale,
    ".agents/skills/own/SKILL.md": stale,
    "skills-lock.json": JSON.stringify({ version: 1, skills: { upstream: { source: "someone/skills" } } }),
  });
  rmSync(join(dir, "src/gone.ts"));
  commit(dir, "remove");
  assert.deepEqual(json(dir).broken.map(({ doc }) => doc), [".agents/skills/own/SKILL.md"]);
});

test("`bun run --bun next` runs the installed program, not a removed script", () => {
  const manifest = (scripts) => `${JSON.stringify({ name: "x", scripts, dependencies: { next: "1" } }, null, 2)}\n`;
  const dir = repo({
    "package.json": manifest({ next: "next dev", dev: "next dev" }),
    "README.md": "Run `bun run --bun next` or `bun run dev`.\n",
  });
  write(dir, { "package.json": manifest({ start: "next start" }) });
  commit(dir, "scripts");
  assert.deepEqual(json(dir).broken.map(({ name }) => name), ["dev"]);
});

test("a program run through pnpm or yarn is not a package script", () => {
  const manifest = (scripts) => `${JSON.stringify({ name: "x", scripts, devDependencies: { vitest: "^3.0.0", "@biomejs/biome": "^2.0.0" } }, null, 2)}\n`;
  const dir = repo({
    "package.json": manifest({ vitest: "vitest run", biome: "biome check", check: "tsc" }),
    "AGENTS.md": "One test file: `pnpm vitest run <file>`, then `yarn biome check` and `pnpm check`.\nOr `pnpm run vitest`.\n",
  });
  write(dir, { "package.json": manifest({}) });
  commit(dir, "drop the wrapper scripts");
  assert.deepEqual(
    json(dir).broken.map(({ line, name }) => `${line} ${name}`),
    ["1 check", "2 vitest"],
    "`pnpm vitest` still runs the installed vitest; `pnpm run vitest` and `pnpm check` do not",
  );
});

test("a path that is git-ignored now, and a repository without git, pass", () => {
  const dir = repo({ "README.md": "Output lands in `out-data/report.json`.\n", "out-data/report.json": "{}\n" });
  git(dir, ["rm", "-q", "--cached", "out-data/report.json"]);
  write(dir, { ".gitignore": "out-data/\n" });
  commit(dir, "ignore output");
  rmSync(join(dir, "out-data"), { recursive: true });
  assert.equal(check(dir).status, 0);

  const plain = tmp();
  write(plain, { "README.md": "See `src/nope/file.ts` and `npm run nothing`.\n", "package.json": "{}\n" });
  const result = check(plain);
  assert.equal(result.status, 0, result.text);
  assert.match(result.text, /1 docs, 0 references checked, 0 gone, 0 older/);
});

test("a package inside a larger repository is checked from its own folder", () => {
  const dir = repo({
    "packages/api/README.md": "The handler is `src/handler.ts`.\n",
    "packages/api/src/handler.ts": "export {};\n",
    "README.md": "Nothing here.\n",
  });
  rmSync(join(dir, "packages/api/src"), { recursive: true });
  commit(dir, "remove handler");
  const { broken } = json(join(dir, "packages/api"));
  assert.deepEqual(broken.map(({ doc, name }) => `${doc} ${name}`), ["README.md src/handler.ts"]);
});

test("a doc much older than the code it names is a warning, not a failure", () => {
  const dir = repo({
    "docs/billing.md": "Charges are made in `src/billing/charge.ts`.\n",
    "docs/other.md": "Top-level `src/` holds the code.\n",
    "src/billing/charge.ts": "export const v = 0;\n",
  });
  for (let index = 1; index <= 10; index++) {
    write(dir, { "src/billing/charge.ts": `export const v = ${index};\n` });
    commit(dir, `change ${index}`, `2026-0${Math.min(index, 9)}-15T12:00:00Z`);
  }
  const result = check(dir);
  assert.equal(result.status, 0, result.text);
  assert.match(result.text, /warning: docs\/billing\.md was last changed 2026-01-01; 10 commits have touched the code it names since \(src\/billing\/charge\.ts\)/);
  assert.match(result.text, /0 gone, 1 older than their code/);
  assert.deepEqual(json(dir).outdated, [
    { doc: "docs/billing.md", lastChanged: "2026-01-01", commitsSince: 10, changed: ["src/billing/charge.ts"] },
  ]);
  // Thresholds are flags, and touching the doc resets its clock.
  assert.equal(json(dir, "--commits", "11").outdated.length, 0);
  assert.equal(json(dir, "--days", "300").outdated.length, 0);
  write(dir, { "docs/billing.md": "Charges are made in `src/billing/charge.ts`. Checked.\n" });
  assert.equal(json(dir).outdated.length, 0, "a doc being edited is left alone");
  commit(dir, "review the doc", "2026-10-01T12:00:00Z");
  assert.equal(json(dir).outdated.length, 0);
});

test("--json reports counts and every finding; a bad flag is an error", () => {
  const dir = repo({ "README.md": "See `src/a/b.ts`.\n", "src/a/b.ts": "export {};\n" });
  assert.deepEqual(json(dir), { docs: 1, references: 1, told: 0, broken: [], outdated: [] });
  rmSync(join(dir, "src"), { recursive: true });
  const sha = commit(dir, "remove", "2026-03-04T12:00:00Z");
  assert.deepEqual(json(dir).broken, [
    { doc: "README.md", line: 1, kind: "path", name: "src/a/b.ts", commit: sha, date: "2026-03-04", movedTo: null },
  ]);
  const bad = check(dir, "--days", "soon");
  assert.equal(bad.status, 1);
  assert.match(bad.text, /--days takes a whole number above 0/);
});

test("`agentic-boilerplate stale` runs the check on any git repository", () => {
  const dir = repo({ "README.md": "See `src/a/b.ts`.\n", "src/a/b.ts": "export {};\n" });
  const run = (...args) => spawnSync(process.execPath, [cli, "stale", ...args], { encoding: "utf8", cwd: dir });
  assert.match(run().stdout, /1 docs, 1 references checked, 0 gone/);
  rmSync(join(dir, "src"), { recursive: true });
  commit(dir, "remove");
  assert.equal(run().status, 1);
  const elsewhere = spawnSync(process.execPath, [cli, "stale", "--days", "30", dir, "--json"], { encoding: "utf8", cwd: tmp() });
  assert.equal(elsewhere.status, 1);
  assert.equal(JSON.parse(elsewhere.stdout).broken[0].name, "src/a/b.ts");
});

const variants = {
  base: {},
  "codex + ui": { CODEX: true, HAS_UI: true },
  lean: { LEAN: true },
  "adopt + codex": { ADOPT: true, CODEX: true, CLAUDE_CODE: false },
  everything: { MONOREPO: true, HAS_UI: true, HAS_DB: true, HAS_AUTH: true, HAS_E2E: true, MULTI_TENANT: true, HAS_AI: true, HAS_JOBS: true },
};
const vars = { ...base.vars, AUTH_PACKAGE_PATTERNS: '"better-auth"', CMD_E2E: "npm run e2e" };
function render(flags) {
  const dir = tmp();
  const answers = join(tmp(), "answers.json");
  writeFileSync(answers, JSON.stringify({ ...base, vars, flags: { ...base.flags, ...flags } }));
  const result = spawnSync(process.execPath, [scaffold, "--answers", answers, "--target", dir, "--no-count"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const fill = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) fill(full);
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        writeFileSync(full, readFileSync(full, "utf8").replace(/<!-- FILL:[\s\S]*?-->/g, "Fixture."));
      }
    }
  };
  fill(dir);
  return dir;
}

for (const [name, flags] of Object.entries(variants)) {
  test(`a freshly set up project has nothing stale: ${name}`, () => {
    const dir = render(flags);
    git(dir, ["init", "-q"]);
    commit(dir, "set up");
    const report = json(dir);
    assert.deepEqual([report.broken, report.outdated], [[], []]);
    assert.ok(report.references > 0, "the project's own docs name paths that the check can see");
  });
}

test("docs-check fails on a gone path and only warns about an old doc", () => {
  const dir = render({});
  const docsCheck = (...extra) => {
    const result = spawnSync(process.execPath, [join(dir, "scripts/checks/docs-check.mjs"), "--root", dir, ...extra], { encoding: "utf8" });
    return { ...result, text: result.stdout + result.stderr };
  };
  write(dir, {
    "docs/payments.md": "# Payments\n\nCharges are made in `src/billing/charge.ts`.\n",
    "docs/queue.md": "# Queue\n\nJobs start in `src/jobs/start.ts`.\n",
    "src/billing/charge.ts": "export const v = 0;\n",
    "src/jobs/start.ts": "export {};\n",
  });
  git(dir, ["init", "-q"]);
  commit(dir, "set up");
  assert.equal(docsCheck().status, 0, docsCheck().text);
  for (let index = 1; index <= 10; index++) {
    write(dir, { "src/billing/charge.ts": `export const v = ${index};\n` });
    commit(dir, `change ${index}`, `2026-0${Math.min(index, 9)}-15T12:00:00Z`);
  }
  const old = docsCheck("--strict");
  assert.equal(old.status, 0, old.text);
  assert.match(old.text, /warning: docs\/payments\.md was last changed 2026-01-01; 10 commits/);
  rmSync(join(dir, "src/jobs"), { recursive: true });
  const sha = commit(dir, "remove jobs", "2026-10-02T12:00:00Z");
  const gone = docsCheck();
  assert.equal(gone.status, 1, gone.text);
  assert.ok(gone.text.includes(`docs/queue.md:3 — path \`src/jobs/start.ts\` is gone (removed in ${sha}, 2026-10-02)`), gone.text);
});
