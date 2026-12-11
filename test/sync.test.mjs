// Sync for any repository: three-way merges against the render a project last took, opt-outs
// that survive every sync, and --init for a repository set up by hand, adapted, or long ago.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { notes } from "../project-setup/scripts/update-notes.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const scaffold = join(root, "project-setup/scripts/scaffold.mjs");
const cli = join(root, "bin/cli.mjs");
const ANSWERS = "docs/archive/project-setup.answers.json";
const LOCK = "docs/archive/project-setup.lock.json";
const env = { ...process.env, AGENTIC_BOILERPLATE_OFFLINE: "1", DO_NOT_TRACK: "1" };
const fixture = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));

const run = (file, args, cwd) => spawnSync(process.execPath, [file, ...args], { encoding: "utf8", env, cwd });
const git = (dir, ...args) => {
  const result = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const setAnswers = (dir, change) => {
  const answers = readJson(join(dir, ANSWERS));
  change(answers);
  writeFileSync(join(dir, ANSWERS), JSON.stringify(answers, null, 2));
};

function files(dir) {
  const out = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push(relative(dir, path).split("\\").join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

// A set-up project with its answers in place and everything committed, like a real one.
function project(answers = fixture) {
  const dir = mkdtempSync(join(tmpdir(), "sync-"));
  mkdirSync(join(dir, "docs/archive"), { recursive: true });
  writeFileSync(join(dir, ANSWERS), JSON.stringify(answers, null, 2));
  const render = run(scaffold, ["--answers", join(dir, ANSWERS), "--target", dir, "--no-count"]);
  assert.equal(render.status, 0, render.stderr);
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "setup");
  return dir;
}
const sync = (dir, ...extra) => run(scaffold, ["--answers", join(dir, ANSWERS), "--target", dir, "--sync", "--no-count", ...extra]);

test("a file changed here and in the templates is merged three-way when the changes do not overlap", () => {
  const dir = project();
  const mine = `${readFileSync(join(dir, "AGENTS.md"), "utf8")}\n## Our own rule\n\nKeep this.\n`;
  writeFileSync(join(dir, "AGENTS.md"), mine);
  git(dir, "commit", "-qam", "own rule");
  // The template change: ONE_LINER is on line 3 of AGENTS.md.
  setAnswers(dir, (answers) => (answers.vars.ONE_LINER = "A changed one-liner."));

  const result = sync(dir);
  assert.equal(result.status, 0, result.stderr);
  const merged = readFileSync(join(dir, "AGENTS.md"), "utf8");
  assert.match(merged, /A changed one-liner\./, "the template's change is in");
  assert.match(merged, /## Our own rule\n\nKeep this\./, "and so is the project's");
  assert.match(result.stdout, /merged \d+ files[\s\S]*≈ AGENTS\.md/);
  assert.equal(existsSync(join(dir, ".project-setup/sync/AGENTS.md")), false, "nothing staged");
  assert.deepEqual(readJson(join(dir, ".project-setup/report.json")).merged.includes("AGENTS.md"), true);

  // The next sync with no template change keeps the merged file as it is.
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "sync");
  const again = sync(dir);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), merged);
  assert.doesNotMatch(again.stdout, /≈|!/);
});

test("overlapping changes leave the file alone and stage the merge with conflict markers", () => {
  const dir = project();
  const text = readFileSync(join(dir, "AGENTS.md"), "utf8").replace(fixture.vars.ONE_LINER, "Our own one-liner.");
  writeFileSync(join(dir, "AGENTS.md"), text);
  git(dir, "commit", "-qam", "own one-liner");
  setAnswers(dir, (answers) => (answers.vars.ONE_LINER = "The template's one-liner."));

  const result = sync(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), text, "the project's file is untouched");
  const staged = readFileSync(join(dir, ".project-setup/sync/AGENTS.md"), "utf8");
  assert.match(staged, /<<<<<<< this project\nOur own one-liner\.\n\|\|\|\|\|\|\| template .*\nA fixture project\.\n=======\nThe template's one-liner\.\n>>>>>>> template /);
  assert.match(result.stdout, /conflict in 1 files/);
  assert.deepEqual(readJson(join(dir, ".project-setup/report.json")).conflict, ["AGENTS.md"]);
});

test("without git history the base is rendered from an older package (--from)", () => {
  // The "older package": today's templates with one template changed.
  const older = mkdtempSync(join(tmpdir(), "sync-older-"));
  cpSync(join(root, "project-setup/templates"), join(older, "project-setup/templates"), { recursive: true });
  writeFileSync(join(older, "package.json"), JSON.stringify({ name: "@geo318/agentic-boilerplate", version: "0.0.9" }));
  const agents = join(older, "project-setup/templates/AGENTS.md");
  writeFileSync(agents, readFileSync(agents, "utf8").replace("{{ONE_LINER}}", "{{ONE_LINER}}\n\nAn old line the templates dropped."));

  // A project brought to 0.0.9 by hand: no git, no answers, no lock, one file edited.
  const dir = mkdtempSync(join(tmpdir(), "sync-hand-"));
  mkdirSync(join(dir, "docs/archive"), { recursive: true });
  const answersFile = join(mkdtempSync(join(tmpdir(), "sync-answers-")), "answers.json");
  writeFileSync(answersFile, JSON.stringify(fixture));
  spawnSync(process.execPath, [scaffold, "--answers", answersFile, "--target", dir, "--no-count"], { env });
  rmSync(join(dir, LOCK));
  // What the project holds: the old AGENTS.md, plus its own rule.
  const oldAgents = readFileSync(join(dir, "AGENTS.md"), "utf8").replace(fixture.vars.ONE_LINER, `${fixture.vars.ONE_LINER}\n\nAn old line the templates dropped.`);
  writeFileSync(join(dir, "AGENTS.md"), `${oldAgents}\n## Our own rule\n`);
  writeFileSync(join(dir, ANSWERS), JSON.stringify(fixture));

  const init = run(scaffold, ["--init", "--target", dir, "--from", older]);
  assert.equal(init.status, 0, init.stderr);
  const lock = readJson(join(dir, LOCK));
  assert.equal(lock.$meta.version, "0.0.9");
  assert.ok(lock["AGENTS.md"], "recorded as the 0.0.9 render");

  const result = sync(dir, "--from", older);
  assert.equal(result.status, 0, result.stderr);
  const merged = readFileSync(join(dir, "AGENTS.md"), "utf8");
  assert.doesNotMatch(merged, /An old line the templates dropped/, "the template's removal is taken");
  assert.match(merged, /## Our own rule/, "the project's addition is kept");
  assert.match(result.stdout, /≈ AGENTS\.md/);
});

test("--init on a repository set up by hand drafts answers, records a baseline, and changes nothing else", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-adopted-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "adopted", description: "An app.", scripts: { test: "node --test", lint: "eslint ." } }));
  writeFileSync(join(dir, "AGENTS.md"), "# Our own agent rules\n");
  git(dir, "init", "-q");
  const before = files(dir).map((path) => [path, readFileSync(join(dir, path), "utf8")]);

  const result = run(cli, ["sync", "--init", dir, "--skip", "agent-guard"]);
  assert.equal(result.status, 0, result.stderr);
  for (const [path, text] of before) assert.equal(readFileSync(join(dir, path), "utf8"), text, `${path} untouched`);
  assert.deepEqual(files(dir), [...before.map(([path]) => path), ANSWERS, LOCK].sort(), "only the answers and the lock are new");
  const answers = readJson(join(dir, ANSWERS));
  assert.equal(answers.vars.CMD_TEST, "npm run test");
  assert.deepEqual(answers.skip, ["agent-guard"]);
  assert.match(result.stdout, /different, no base[\s\S]*! AGENTS\.md/);
  assert.match(result.stdout, /not in this repository[\s\S]*\+ /);
  assert.equal(readJson(join(dir, LOCK))["AGENTS.md"], undefined, "a file with no base gets no lock entry");

  // A sync now stages AGENTS.md (no base), creates the rest, and leaves the skipped piece out.
  const synced = run(cli, ["sync", dir, "--no-count"]);
  assert.equal(synced.status, 0, synced.stderr);
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), "# Our own agent rules\n");
  assert.ok(existsSync(join(dir, ".project-setup/sync/AGENTS.md")));
  assert.equal(existsSync(join(dir, "scripts/checks/agent-guard.mjs")), false);
});

test("sync without answers points at --init", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-none-"));
  const result = run(cli, ["sync", dir]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /sync --init .* --from auto/);
});

test("--from auto picks the released version whose render matches the most files", () => {
  const dir = project();
  rmSync(join(dir, LOCK));
  const result = run(scaffold, ["--init", "--target", dir, "--from", "auto"]);
  assert.equal(result.status, 0, result.stderr);
  const pkg = readJson(join(root, "package.json"));
  assert.match(result.stdout, new RegExp(`closest version: ${pkg.version.replaceAll(".", "\\.")}`));
  assert.equal(readJson(join(dir, LOCK)).$meta.version, pkg.version);
});

test("skipped paths and pieces are never created, updated or staged, and the choice is kept", () => {
  const dir = project();
  rmSync(join(dir, "scripts/checks/agent-guard.mjs"));
  rmSync(join(dir, ".github/workflows/ci.yml"));
  const result = sync(dir, "--skip", "agent-guard", "--skip", ".github/workflows/ci.yml");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(dir, "scripts/checks/agent-guard.mjs")), false);
  assert.equal(existsSync(join(dir, ".github/workflows/ci.yml")), false);
  assert.deepEqual(readJson(join(dir, ANSWERS)).skip, ["agent-guard", ".github/workflows/ci.yml"]);
  assert.equal(readJson(join(dir, LOCK))["scripts/checks/agent-guard.mjs"], undefined);

  // A later sync with no flags still leaves them out; --unskip brings one back.
  assert.equal(sync(dir).status, 0);
  assert.equal(existsSync(join(dir, ".github/workflows/ci.yml")), false);
  assert.equal(sync(dir, "--unskip", ".github/workflows/ci.yml").status, 0);
  assert.ok(existsSync(join(dir, ".github/workflows/ci.yml")));
  assert.equal(existsSync(join(dir, "scripts/checks/agent-guard.mjs")), false);
  assert.deepEqual(readJson(join(dir, ANSWERS)).skip, ["agent-guard"]);
});

test("every path a manifest piece names is a template", () => {
  const manifest = readJson(join(root, "project-setup/templates/manifest.json"));
  for (const [piece, paths] of Object.entries(manifest.pieces)) {
    for (const path of paths) assert.ok(existsSync(join(root, "project-setup/templates", path)), `${piece}: ${path}`);
  }
});

test("detect fills commands for Python, Go and Rust, also one folder down in a polyglot repo", () => {
  const detect = (setup) => {
    const dir = mkdtempSync(join(tmpdir(), "detect-lang-"));
    setup(dir);
    const result = run(join(root, "project-setup/scripts/detect.mjs"), ["--target", dir]);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const python = detect((dir) => {
    writeFileSync(join(dir, "pyproject.toml"), '[project]\nname = "x"\n[dependency-groups]\ndev = ["pytest", "ruff", "mypy"]\n');
    writeFileSync(join(dir, "uv.lock"), "");
  });
  assert.equal(python.draftAnswers.vars.CMD_TEST, "uv run pytest");
  assert.equal(python.draftAnswers.vars.CMD_LINT, "uv run ruff check .");
  assert.equal(python.draftAnswers.vars.CMD_TYPECHECK, "uv run mypy .");
  assert.equal(python.draftAnswers.vars.CMD_INSTALL, "uv sync");

  const polyglot = detect((dir) => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "web", scripts: { test: "vitest run" } }));
    mkdirSync(join(dir, "engine"));
    writeFileSync(join(dir, "engine/go.mod"), "module engine\n");
  });
  assert.equal(polyglot.draftAnswers.vars.CMD_TEST, "npm run test", "package.json scripts come first");
  assert.equal(polyglot.draftAnswers.vars.CMD_LINT, "cd engine && go vet ./...", "Go fills what they leave empty");
  assert.deepEqual(polyglot.languages, [{ name: "Go", dir: "engine" }]);

  const rust = detect((dir) => writeFileSync(join(dir, "Cargo.toml"), "[package]\nname = \"x\"\n"));
  assert.equal(rust.draftAnswers.vars.CMD_TEST, "cargo test");
});

test("the update notes list merged files and conflicts apart from plain staged files", () => {
  const body = notes({
    changelog: "## 0.2.0 — 2027-01-01\n\n- two\n",
    version: "0.2.0",
    from: "0.1.0",
    staged: ["AGENTS.md", "docs/README.md"],
    merged: ["CLAUDE.md"],
    conflict: ["AGENTS.md"],
  });
  assert.match(body, /### Merged with your edits\n\n[^\n]+\n\n- `CLAUDE\.md`/);
  assert.match(body, /conflict markers[^\n]+\n\n- `AGENTS\.md`\n\nNo earlier render[^\n]+\n\n- `docs\/README\.md`/);
});
