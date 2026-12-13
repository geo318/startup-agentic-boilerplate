// The monthly update pull request: the workflow a project gets, the notes it carries, and the
// package version the lock records so the notes know where the project was.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { notes, sections } from "../project-setup/scripts/update-notes.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const LOCK = "docs/archive/project-setup.lock.json";

function render(flags = {}) {
  const dir = mkdtempSync(join(tmpdir(), "update-"));
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.flags = { ...answers.flags, ...flags };
  const answersPath = join(mkdtempSync(join(tmpdir(), "update-answers-")), "answers.json");
  writeFileSync(answersPath, JSON.stringify(answers));
  const scaffold = (...extra) =>
    spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersPath, "--target", dir, "--no-count", ...extra], { encoding: "utf8" });
  assert.equal(scaffold().status, 0);
  return { dir, scaffold };
}

const CHANGELOG = `# Changelog

Intro.

## Unreleased

- not out yet

## 0.3.0 — 2027-01-02

- three

## 0.2.10 — 2026-12-20

- two ten

## 0.2.9 — 2026-12-10

- two nine
`;

test("the notes carry the changelog since the project's version, and the files that need a merge", () => {
  assert.deepEqual(sections(CHANGELOG).map(([version]) => version), ["0.3.0", "0.2.10", "0.2.9"], "numeric order, unreleased left out");
  const since = notes({ changelog: CHANGELOG, version: "0.3.0", from: "0.2.9", staged: [] });
  assert.match(since, /agentic-boilerplate` 0\.3\.0 \(it was set up from 0\.2\.9\)/);
  assert.match(since, /<summary>0\.3\.0<\/summary>[\s\S]*- three[\s\S]*<summary>0\.2\.10<\/summary>[\s\S]*- two ten/);
  assert.doesNotMatch(since, /two nine|not out yet|merge by hand/);
  assert.match(since, /Nobody merges this pull request for you/);

  const unknown = notes({ changelog: CHANGELOG, version: "0.3.0", from: "", staged: ["AGENTS.md", "context/standards/delivery.md"] });
  assert.match(unknown, /<details open>\n<summary>0\.3\.0<\/summary>/, "no known version: only the newest section");
  assert.doesNotMatch(unknown, /two ten|it was set up from/);
  assert.match(unknown, /### Needs a merge by hand[\s\S]*- `AGENTS\.md`\n- `context\/standards\/delivery\.md`/);

  const current = notes({ changelog: CHANGELOG, version: "0.3.0", from: "0.3.0", staged: [] });
  assert.doesNotMatch(current, /What changed in the templates/, "nothing newer than the project's version");
});

test("update-notes reads the package's own changelog and the project's staged merges", () => {
  const { dir } = render();
  mkdirSync(join(dir, ".project-setup/sync/context"), { recursive: true });
  writeFileSync(join(dir, ".project-setup/sync/context/a.md"), "new\n");
  const result = spawnSync(process.execPath, [join(root, "bin/cli.mjs"), "update-notes", dir, "--from", "0.1.10"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`agentic-boilerplate\` ${pkg.version.replaceAll(".", "\\.")} \\(it was set up from 0\\.1\\.10\\)`));
  assert.match(result.stdout, /- `context\/a\.md`/);
  // The newest sections are shown (at most six), so assert the package's own version, not 0.1.11.
  assert.match(result.stdout, new RegExp(`<summary>${pkg.version.replaceAll(".", "\\.")}</summary>`));
  assert.doesNotMatch(result.stdout, /<summary>0\.1\.10<\/summary>/);
  // Without --from the directory is still the one named, not the current one.
  const plain = spawnSync(process.execPath, [join(root, "bin/cli.mjs"), "update-notes", dir], { cwd: root, encoding: "utf8" });
  assert.match(plain.stdout, /- `context\/a\.md`/);
  assert.doesNotMatch(plain.stdout, /it was set up from/);
});

test("the lock records the package version, and a sync that changes no template changes no file", () => {
  const { dir, scaffold } = render();
  const read = () => JSON.parse(readFileSync(join(dir, LOCK), "utf8"));
  assert.equal(read().$meta.version, pkg.version);

  // A lock written by a package version that recorded none, or by another version with the
  // same templates: the sync leaves it byte for byte, so the update job opens no pull request.
  for (const version of [undefined, "0.0.1"]) {
    const lock = read();
    lock.$meta = { generator: lock.$meta.generator, templatesHash: lock.$meta.templatesHash, ...(version ? { version } : {}) };
    const text = `${JSON.stringify(lock, null, 2)}\n`;
    writeFileSync(join(dir, LOCK), text);
    assert.equal(scaffold("--sync").status, 0);
    assert.equal(readFileSync(join(dir, LOCK), "utf8"), text);
  }

  // Templates changed since the lock was written: the version moves with them.
  const lock = read();
  lock.$meta.templatesHash = "0".repeat(64);
  lock.$meta.version = "0.0.1";
  writeFileSync(join(dir, LOCK), `${JSON.stringify(lock, null, 2)}\n`);
  assert.equal(scaffold("--sync").status, 0);
  assert.equal(read().$meta.version, pkg.version);
});

test("a GitHub project gets the monthly update workflow, and its branch, title and commit pass the project's own rules", () => {
  const { dir } = render();
  const workflow = readFileSync(join(dir, ".github/workflows/agentic-update.yml"), "utf8");
  assert.doesNotMatch(workflow, /\{\{[#/A-Z]/, "no unrendered placeholder");
  assert.match(workflow, /schedule:\n\s+- cron: "\d+ \d+ 1 \* \*"/, "once a month");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /--base "main"/);
  assert.doesNotMatch(workflow, /gh pr merge|auto-merge|--auto\b|--admin\b/, "it never merges");
  assert.doesNotMatch(workflow, /--no-verify/);
  assert.match(workflow, /git add --force \.project-setup\/sync/, "staged merges travel with the pull request");
  assert.match(workflow, /--add-label do-not-merge/, "and block the merge until someone merges them");
  assert.match(workflow, /--ignore-scripts/, "the bump runs no lifecycle script");
  // Untrusted or computed values reach the shell through env, never by interpolation.
  for (const [, script] of workflow.matchAll(/run: \|\n((?: {10}.*\n?)+)/g)) {
    assert.doesNotMatch(script, /\$\{\{/, "no expression inside a script");
  }

  const branch = /BRANCH: (\S+)/.exec(workflow)[1];
  const title = /title="(chore: [^"$]+)\$VERSION"/.exec(workflow)[1] + pkg.version;
  const conventions = (...args) => spawnSync(process.execPath, [join(dir, "scripts/git/conventions.mjs"), ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(conventions("branch", branch).status, 0, conventions("branch", branch).stderr);
  assert.equal(conventions("title", title).status, 0, conventions("title", title).stderr);
  assert.match(workflow, /git commit --quiet -m "chore: update the agent setup to agentic-boilerplate \$VERSION"/);

  assert.equal(existsSync(join(render({ GITHUB: false }).dir, ".github")), false);
  assert.match(readFileSync(join(render({ BUN: true }).dir, ".github/workflows/agentic-update.yml"), "utf8"), /oven-sh\/setup-bun/);
});
