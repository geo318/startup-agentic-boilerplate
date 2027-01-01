#!/usr/bin/env node
// Proves that the branch's tests test the branch. In a scratch worktree of the committed HEAD it
// runs the changed test files (they must pass), then takes the branch's source changes out and
// runs them again (at least one must fail). A test that passes either way restates the code or
// never reaches it, so a green run of it proves nothing.
// Failing without the code is a low bar: a missing file fails every test. So it also plants small
// bugs in the lines the branch changed, one at a time (plant-bugs.mjs), and the tests have to
// catch most of them. A new test file that catches none is named, to be deleted.
//
//   test-proof.mjs [--base <ref>] [--command "<cmd with {files}>"] [--js-command "<cmd>"]
//                  [--bugs 30] [--min 80] [--mark] [--dry-run]
//
//   --mark        on success, record that HEAD was proven (the pre-PR gate reads it)
//   --command     how to run only some test files; {files} is replaced by them. It then runs
//                 every changed test, whatever its language.
//   --js-command  the same, for the JS/TS tests only (the agent-guard plugin passes its own)
//   --bugs        how many bugs to plant at most; 0 plants none
//   --min         the percent of them the tests have to catch
//   --dry-run     print which tests would run, and how, and stop
//
// Without --command, each test runs with its own language's runner, from the nearest folder
// with that language's project file: JS/TS through the project's test command, Python through
// pytest, Go `go test`, Rust `cargo test --test`, Ruby rspec or minitest, Java/Kotlin Gradle or
// Maven, PHP PHPUnit, .NET `dotnet test`, Elixir `mix test` and Dart `dart test`. Code in other
// languages is listed as not covered instead of passing quietly.
// A test file with `pinned` in its name (charge.pinned.test.ts, test_charge_pinned.py,
// ChargePinnedTest.java) records what the code did before the change (the /pin skill writes
// them, pin-check.mjs measures them), so it is expected to pass with and without the change.
// Uncommitted changes are not part of the proof. Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBranch, stopRunning } from "./plant-bugs.mjs";

const TEST = "{{CMD_TEST}}";
const DEFAULT_BRANCH = "{{DEFAULT_BRANCH}}";
const MAX_LINES = 30;
const WINDOWS = process.platform === "win32";

// Code in a language the proof cannot run: listed, never called proven or clean.
const OTHER_CODE = /\.(?:c|cc|cpp|cxx|h|hpp|swift|m|mm|zig|hs|ml|clj|lua|r|jl|scala|groovy)$/i;

// A pin: a test of behavior the change keeps. The name says so, so CI can tell too.
const PINNED = /(?:^|[._-])pinned[._-]|Pinned(?:Tests?|Specs?)\./;
const isPin = (file) => PINNED.test(basename(file));

const stem = (file) => basename(file, extname(file));
const dirs = (files) => [...new Set(files.map((file) => dirname(file)))];
const has = (root, project, file) => existsSync(join(root, project, file));

function python(root, project) {
  for (const path of [".venv/bin/python", ".venv/Scripts/python.exe"]) {
    // The real checkout's environment: the scratch worktree has none of its own.
    if (has(root, project, path)) {
      return `${quote(join(root, project, path))} -m pytest`;
    }
  }
  if (has(root, project, "uv.lock") || has(root, ".", "uv.lock")) {
    return "uv run --no-sync python -m pytest";
  }
  if (has(root, project, "poetry.lock")) {
    return "poetry run python -m pytest";
  }
  return `${WINDOWS ? "python" : "python3"} -m pytest`;
}

function ruby(root, project, files) {
  const bundle = has(root, project, "Gemfile") ? "bundle exec " : "";
  const specs = files.filter((file) => file.endsWith("_spec.rb"));
  const tests = files.filter((file) => !file.endsWith("_spec.rb"));
  const commands = [];
  if (specs.length > 0) {
    commands.push(`${bundle}rspec ${list(specs)}`);
  }
  if (tests.length > 0) {
    commands.push(
      has(root, project, "bin/rails")
        ? `bin/rails test ${list(tests)}`
        : `${bundle}ruby -Itest -Ilib -e "ARGV.each { |f| require File.expand_path(f) }" ${list(tests)}`,
    );
  }
  return commands.join(" && ");
}

function jvm(root, project, files) {
  const classes = files.map(stem);
  if (["build.gradle", "build.gradle.kts"].some((file) => has(root, project, file))) {
    const wrapper = WINDOWS ? "gradlew.bat" : "./gradlew";
    const gradle = has(root, project, WINDOWS ? "gradlew.bat" : "gradlew") ? wrapper : "gradle";
    return `${gradle} test ${classes.map((name) => `--tests '*${name}'`).join(" ")}`;
  }
  const wrapper = WINDOWS ? "mvnw.cmd" : "./mvnw";
  const maven = has(root, project, WINDOWS ? "mvnw.cmd" : "mvnw") ? wrapper : "mvn";
  return `${maven} -q test -Dtest=${classes.join(",")} -Dsurefire.failIfNoSpecifiedTests=false`;
}

// One entry per language: which changed files are its runnable tests, which are test support
// (helpers, fixtures: neither run nor taken out), the files that mark a project's folder, and
// how to run some tests there. `env` and `prepare` adapt the scratch worktree.
const RUNNERS = [
  {
    name: "Python",
    code: /\.py$/,
    test: /(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$/,
    support: /(?:^|\/)tests?\/|(?:^|\/)conftest\.py$/,
    markers: ["pyproject.toml", "setup.py", "setup.cfg", "pytest.ini", "tox.ini"],
    command: (root, project, files) => `${python(root, project)} ${list(files)}`,
    // The worktree's copy comes before the installed (editable) package, which points back at
    // the real checkout and would keep the change in. The inherited environment comes in as an
    // argument: a `process.env.X` read is a lint warning in turbo projects (noUndeclaredEnvVars).
    env: (cwd, _root, _project, inherited) => ({
      PYTHONPATH: [...[cwd, join(cwd, "src")].filter(existsSync), inherited.PYTHONPATH]
        .filter(Boolean)
        .join(WINDOWS ? ";" : ":"),
      PYTHONDONTWRITEBYTECODE: "1",
    }),
  },
  {
    name: "Go",
    code: /\.go$/,
    test: /_test\.go$/,
    support: /(?:^|\/)testdata\//,
    markers: ["go.mod"],
    command: (_root, _project, files) =>
      `go test ${dirs(files)
        .map((dir) => (dir === "." ? "." : `./${dir}`))
        .join(" ")}`,
  },
  {
    // Integration tests only: a unit test inside a source file goes when the source goes.
    name: "Rust",
    code: /\.rs$/,
    test: /(?:^|\/)tests\/[^/]+\.rs$/,
    support: /(?:^|\/)tests\//,
    markers: ["Cargo.toml"],
    command: (_root, _project, files) =>
      `cargo test ${files.map((file) => `--test ${stem(file)}`).join(" ")}`,
    // Reuses the real checkout's build of the dependencies.
    env: (_cwd, root, project) =>
      has(root, project, "target") ? { CARGO_TARGET_DIR: join(root, project, "target") } : {},
  },
  {
    name: "Ruby",
    code: /\.rb$/,
    test: /(?:_spec|_test)\.rb$|(?:^|\/)test_(?!helper)[^/]*\.rb$/,
    support: /(?:^|\/)(?:spec|test)\//,
    markers: ["Gemfile", /\.gemspec$/],
    command: ruby,
  },
  {
    name: "Java/Kotlin",
    code: /\.(?:java|kt|kts)$/,
    test: /(?:^|\/)src\/test\/.*(?:Test|Tests|Spec|IT)\.(?:java|kt)$/,
    support: /(?:^|\/)src\/test\//,
    markers: ["build.gradle", "build.gradle.kts", "pom.xml"],
    command: jvm,
  },
  {
    name: "PHP",
    code: /\.php$/,
    test: /Test\.php$/,
    support: /(?:^|\/)tests?\//,
    markers: ["composer.json"],
    command: (_root, _project, files) => `vendor/bin/phpunit ${list(files)}`,
    // Composer's autoloader resolves paths from its own folder, so a linked vendor/ would load
    // the real checkout's code: install one in the worktree (from Composer's cache).
    prepare: (cwd) =>
      existsSync(join(cwd, "composer.lock"))
        ? "composer install --no-interaction --no-progress --quiet --no-scripts"
        : "",
  },
  {
    name: ".NET",
    code: /\.(?:cs|fs|vb)$/,
    test: /Tests?\.(?:cs|fs|vb)$/,
    support: /(?:^|\/)[^/]*Tests?\//,
    markers: [/\.(?:cs|fs|vb)proj$/],
    command: (_root, _project, files) =>
      `dotnet test --filter "${files.map((file) => `FullyQualifiedName~${stem(file)}`).join("|")}"`,
  },
  {
    name: "Elixir",
    code: /\.exs?$/,
    test: /_test\.exs$/,
    support: /(?:^|\/)test\//,
    markers: ["mix.exs"],
    command: (_root, _project, files) => `mix test ${list(files)}`,
  },
  {
    name: "Dart",
    code: /\.dart$/,
    test: /_test\.dart$/,
    support: /(?:^|\/)test\//,
    markers: ["pubspec.yaml"],
    command: (_root, _project, files) => `dart test ${list(files)}`,
  },
  {
    // Last: the project's own test command, from the repository root, or from the package's folder
    // when Turborepo runs the tests.
    name: "JS/TS",
    code: /\.(?:[cm]?[jt]sx?|vue|svelte)$/,
    test: /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/,
    support: /$^/,
    markers: [],
    command: (root, project, files) => testCommand(files, root, project),
    // A runner taken out of a chained script is found as it is inside the script.
    env: (cwd, _root, _project, inherited) => {
      const name = Object.keys(inherited).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
      const bin = join(cwd, "node_modules", ".bin");
      return { [name]: [bin, inherited[name]].filter(Boolean).join(WINDOWS ? ";" : ":") };
    },
  },
];

function argument(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? null : (process.argv[at + 1] ?? null);
}

function wholeNumber(name, fallback) {
  const value = Number(argument(name) ?? fallback);
  if (!Number.isInteger(value) || value < 0) {
    fail(`${name} takes a whole number`);
  }
  return value;
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function quote(path) {
  return /^[\w./@-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}

function list(files) {
  return files.map(quote).join(" ");
}

// Commands that run tests themselves, after `NODE_ENV=test`, `cross-env`, `npx` and the like.
const WRAPPERS =
  /^(?:(?:\w+=\S*|cross-env|dotenv|--|npx|bunx|(?:pnpm|yarn|npm) (?:exec|dlx)|c8|nyc)\s+)+/;
const TEST_RUNNER =
  /^(?:vitest|jest|mocha|ava|tap|tape|jasmine|playwright test|cypress run|bun test|(?:node|tsx|bun)\s(?:.*\s)?--test)\b/;
const SCRIPT_CALL = /^(npm|pnpm|yarn|bun)\s+(run\s+)?([\w:.-]+)(?:\s+--)?$/;

// The package script a command runs, or null. `bun test` is bun's own runner, not a script.
function scriptCall(command, scripts) {
  const [, manager, run, name] = SCRIPT_CALL.exec(command.trim()) ?? [];
  return name && scripts[name] && (run || manager !== "bun") ? { manager, name } : null;
}

// Arguments given to `"test": "vitest run && playwright test"` reach only the last command. Cuts
// such a chain after its first test runner, keeping the steps before it (a build), so the files
// go to that runner. Null when there is no chain, or no runner this knows.
function unchain(command, scripts, seen = []) {
  const call = scriptCall(command, scripts);
  if (!call || seen.includes(call.name)) {
    return null;
  }
  const steps = scripts[call.name].split(/\s*&&\s*/);
  for (const [index, step] of steps.entries()) {
    const inner = unchain(step, scripts, [...seen, call.name]);
    const nested = scriptCall(step, scripts);
    const runs =
      TEST_RUNNER.test(step.replace(WRAPPERS, "")) ||
      (nested && TEST_RUNNER.test(scripts[nested.name].replace(WRAPPERS, "")));
    if (!inner && !runs) {
      continue;
    }
    if (!inner && steps.length === 1) {
      return null;
    }
    const last = inner ?? `${step}${nested?.manager === "npm" ? " --" : ""}`;
    // The script is no longer called by name, so its `pre` script has to be.
    const pre = `pre${call.name}`;
    const before = scripts[pre] ? [`${call.manager} run ${pre}`] : [];
    return [...before, ...steps.slice(0, index), last].join(" && ");
  }
  return null;
}

// As committed: the command runs in a worktree of HEAD, where uncommitted edits are not.
function packageScripts(root, project = ".") {
  const path = project === "." ? "package.json" : `${project}/package.json`;
  try {
    return JSON.parse(git(["show", `HEAD:${path}`], root)).scripts ?? {};
  } catch {
    return {};
  }
}

// Turborepo takes the names of tasks, not of files: `turbo run test a.test.ts` finds no such task.
// Returns the package script behind such a test command, for a run in the package's own folder.
// shortcut: Turbo's `dependsOn` steps do not run, pass --js-command when the tests need a build.
function turboScript(root) {
  const scripts = packageScripts(root);
  const call = scriptCall(TEST, scripts);
  for (const step of call ? scripts[call.name].split(/\s*&&\s*/) : []) {
    const [, tasks] = /^turbo\s+(?:run\s+)?(.+)$/.exec(step.replace(WRAPPERS, "")) ?? [];
    const task = tasks?.split(/\s+/).find((word) => /^test(?::|$)/.test(word));
    if (task) {
      return `${call.manager} run ${task}`;
    }
  }
  return null;
}

function testCommand(files, root = null, project = ".") {
  const custom = argument("--command") ?? argument("--js-command");
  if (!custom && TEST === "") {
    fail(
      'No test command for the JS/TS tests: add a "test" script to package.json, or pass --js-command "<command with {files}>".',
    );
  }
  const own = (project !== "." && turboScript(root)) || TEST;
  // An explicit --command is run as given.
  const chained =
    root === null
      ? null
      : unchain((custom ?? own).replace(/\s*\{files\}\s*$/, ""), packageScripts(root, project));
  if (chained) {
    return `${chained} ${list(files)}`;
  }
  if (custom) {
    return custom.includes("{files}")
      ? custom.replace("{files}", list(files))
      : `${custom} ${list(files)}`;
  }
  // npm passes arguments to the script only after `--`; pnpm, yarn and bun pass them as they are.
  return `${own}${/^npm (?:test|run )/.test(own) ? " --" : ""} ${list(files)}`;
}

const runnerOf = (path) => RUNNERS.find((runner) => runner.code.test(path));

// A changed file is a test to run, test support, or source the proof takes out.
function kind(path) {
  const runner = runnerOf(path);
  if (!runner) {
    return null;
  }
  if (runner.test.test(path)) {
    return "test";
  }
  return runner.support.test(path) ? "support" : "source";
}

// The folder a test belongs to: the nearest one holding one of its language's project files,
// else the repository root.
function projectOf(path, markers, root) {
  let dir = dirname(path);
  while (dir !== "." && dir !== "") {
    const names = readdirSync(join(root, dir));
    if (
      markers.some((marker) =>
        typeof marker === "string" ? names.includes(marker) : names.some((n) => marker.test(n)),
      )
    ) {
      return dir;
    }
    dir = dirname(dir);
  }
  return ".";
}

// One run per language and project folder. With --command, one run of every test.
function testRuns(files, root) {
  if (argument("--command")) {
    return [{ name: "custom", cwd: ".", command: testCommand(files), env: {}, prepare: "" }];
  }
  const perPackage = !argument("--js-command") && turboScript(root) !== null;
  const groups = new Map();
  for (const file of files) {
    const runner = runnerOf(file);
    const markers = runner.name === "JS/TS" && perPackage ? ["package.json"] : runner.markers;
    const project = markers.length > 0 ? projectOf(file, markers, root) : ".";
    const key = `${runner.name}\0${project}`;
    const group = groups.get(key) ?? { runner, project, files: [] };
    group.files.push(file);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ runner, project, files: group }) => {
    // Forward slashes on Windows too: every runner takes them, and they need no quoting.
    const local = group.map((file) =>
      project === "." ? file : relative(project, file).replaceAll("\\", "/"),
    );
    return {
      name: runner.name,
      cwd: project,
      command: runner.command(root, project, local),
      env: runner.env,
      prepare: runner.prepare,
    };
  });
}

function runOne(run, worktree, root) {
  const cwd = join(worktree, run.cwd);
  const env = {
    ...process.env,
    CI: "1",
    NO_COLOR: "1",
    ...(typeof run.env === "function" ? run.env(cwd, root, run.cwd, process.env) : run.env),
  };
  const prepare = run.prepare ? run.prepare(cwd) : "";
  if (prepare) {
    spawnSync(prepare, [], { cwd, shell: true, encoding: "utf8", env });
  }
  const result = spawnSync(run.command, [], { cwd, shell: true, encoding: "utf8", env });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`
    .split("\n")
    .filter((line) => line.trim() !== "");
  return {
    command: `${run.cwd === "." ? "" : `(in ${run.cwd}) `}${run.command}`,
    passed: result.status === 0,
    tail: output.slice(-MAX_LINES).join("\n"),
  };
}

// Green only when every run passes; red when at least one fails.
function runTests(runs, worktree, root) {
  const results = runs.map((run) => runOne(run, worktree, root));
  const failed = results.filter((result) => !result.passed);
  return {
    command: results.map((result) => result.command).join("\n$ "),
    passed: failed.length === 0,
    tail: (failed.length > 0 ? failed : results).map((result) => result.tail).join("\n"),
  };
}

// Links each installed package into the scratch worktree. A workspace package (a link back into
// the repository) is pointed at its copy in the worktree, so taking a change out reaches it too.
function linkModules(from, to, root, worktree) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    if (entry.name.startsWith("@") && entry.isDirectory()) {
      linkModules(source, join(to, entry.name), root, worktree);
      continue;
    }
    let target = source;
    if (entry.isSymbolicLink()) {
      if (!existsSync(source)) {
        // A dangling link, such as a workspace package that was removed: nothing to link.
        continue;
      }
      const real = realpathSync(source);
      if (real.startsWith(`${root}${sep}`) && !real.includes(`${sep}node_modules${sep}`)) {
        target = join(worktree, relative(root, real));
      }
    }
    symlinkSync(target, join(to, entry.name));
  }
}

// The scratch worktree has no dependencies of its own: link every node_modules folder in.
function linkDependencies(root, worktree, rel = "", depth = 0) {
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === ".git") {
      continue;
    }
    const path = join(rel, entry.name);
    if (entry.name === "node_modules") {
      if (existsSync(join(worktree, rel)) && !existsSync(join(worktree, path))) {
        linkModules(join(root, path), join(worktree, path), root, worktree);
      }
    } else if (depth < 3 && !entry.name.startsWith(".")) {
      linkDependencies(root, worktree, path, depth + 1);
    }
  }
}

// Plants bugs in the branch's own lines, with the worktree back at HEAD.
function plantBugs({ base, tests, sources, root, worktree, count, min }) {
  git(["checkout", "HEAD", "--", "."], worktree);
  for (const { status, path } of sources) {
    if (status === "D") {
      rmSync(join(worktree, path), { force: true });
    }
  }
  const changed = tests.map(({ path }) => path);
  return checkBranch({
    base,
    root,
    worktree,
    count,
    min,
    tests: changed.filter((path) => !isPin(path)),
    added: tests.filter(({ status, path }) => status === "A" && !isPin(path)).map((t) => t.path),
    pins: changed.filter(isPin),
    older: git(["ls-files"], worktree)
      .split("\n")
      .filter((path) => kind(path) === "test" && !changed.includes(path)),
    sources: sources.filter(({ status }) => status !== "D").map(({ path }) => path),
    runsFor: (files) => testRuns(files, root),
  });
}

// Runs the changed tests on HEAD, then without the source changes. Returns why the proof failed,
// or null; the caller removes the worktree either way.
async function prove({ base, tests, sources, root, worktree, count, min }) {
  linkDependencies(realpathSync(root), worktree);
  const files = tests.map(({ path }) => path);
  const runs = testRuns(files, root);
  const green = runTests(runs, worktree, root);
  if (!green.passed) {
    return `The changed tests fail on HEAD itself, so there is nothing to prove yet:\n$ ${green.command}\n${green.tail}`;
  }
  if (sources.length === 0) {
    console.log("Only tests changed and they pass; no source change to take out.");
    return null;
  }
  const mergeBase = git(["merge-base", base, "HEAD"], root);
  for (const { status, path } of sources) {
    if (status === "A") {
      rmSync(join(worktree, path), { force: true });
    } else {
      git(["checkout", mergeBase, "--", path], worktree);
    }
  }
  const red = runTests(runs, worktree, root);
  if (red.passed) {
    const hollow = files.filter((file) => !isPin(file));
    if (hollow.length === 0) {
      console.log(
        "Only pins changed (`pinned` in the file name): they pass with and without the source changes, which is what a change that keeps behavior needs. New behavior or a fix still needs a test that fails without it (the reviewer judges which this is).",
      );
      return null;
    }
    return [
      "These tests pass with or without the branch's source changes, so they prove nothing about them:",
      ...hollow.map((file) => `  ${file}`),
      "Make at least one assert what the change does, as a caller or user sees it.",
      `$ ${red.command}  (sources reverted to ${mergeBase.slice(0, 12)})`,
    ].join("\n");
  }
  console.log(
    `Proven: the changed tests pass on HEAD and fail without the source changes.\n${red.tail.split("\n").slice(-5).join("\n")}`,
  );
  // One failing file proves the branch; each file on its own shows which tests prove nothing,
  // such as those hidden behind another file's import error.
  if (files.length > 1) {
    const hollow = files.filter(
      (file) => !isPin(file) && runTests(testRuns([file], root), worktree, root).passed,
    );
    if (hollow.length > 0) {
      console.log(
        [
          "These changed tests pass without the source changes too, so on their own they prove nothing:",
          ...hollow.map((file) => `  ${file}`),
          "Fine for a test of unchanged behavior; otherwise make it assert what the change does.",
        ].join("\n"),
      );
    }
  }
  return count === 0 ? null : plantBugs({ base, tests, sources, root, worktree, count, min });
}

function changes(base, cwd) {
  const lines = git(["diff", "--name-status", "--no-renames", `${base}...HEAD`], cwd).split("\n");
  return lines.filter(Boolean).map((line) => {
    const [status, path] = line.split("\t");
    return { status, path };
  });
}

// What the branch is compared with: --base, else the default branch.
function baseRef(root) {
  return (
    argument("--base") ??
    [`origin/${DEFAULT_BRANCH}`, DEFAULT_BRANCH].find(
      (ref) => git(["rev-parse", "--verify", "--quiet", ref], root) !== "",
    )
  );
}

function record(root) {
  const head = git(["rev-parse", "HEAD"], root);
  writeFileSync(
    git(["rev-parse", "--path-format=absolute", "--git-path", "agent-proof"], root),
    `${head}\n`,
  );
  console.log(`Recorded proof of ${head.slice(0, 12)}.`);
}

async function main() {
  const root = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (!root) {
    fail("Not inside a git repository.");
  }
  const base = baseRef(root);
  if (!base) {
    fail(`No base to compare with: pass --base <ref>.`);
  }
  if (git(["status", "--porcelain"], root) !== "") {
    console.log("Uncommitted changes are not part of the proof; it checks the committed HEAD.");
  }
  const all = changes(base, root);
  const tests = all.filter(({ path, status }) => status !== "D" && kind(path) === "test");
  const sources = all.filter(({ path }) => kind(path) === "source");
  const uncovered = all.filter(({ path, status }) => status !== "D" && OTHER_CODE.test(path));
  const mark = process.argv.includes("--mark");
  const count = wholeNumber("--bugs", 30);
  const min = wholeNumber("--min", 80);

  if (uncovered.length > 0) {
    console.log(
      [
        "Not covered by this proof (no test runner for these languages); prove them by hand:",
        ...uncovered.slice(0, 10).map(({ path }) => `  ${path}`),
        ...(uncovered.length > 10 ? [`  ... and ${uncovered.length - 10} more`] : []),
      ].join("\n"),
    );
  }
  if (process.argv.includes("--dry-run")) {
    const runs = testRuns(
      tests.map(({ path }) => path),
      root,
    );
    for (const run of runs) {
      console.log(`${run.name}: ${run.cwd === "." ? "" : `(in ${run.cwd}) `}${run.command}`);
    }
    console.log(`Sources taken out: ${sources.length}`);
    return;
  }

  if (tests.length === 0) {
    let message = "No code changed; nothing to prove.";
    if (sources.length > 0) {
      message =
        "No test changed. New behavior and bug fixes need a test that fails without them; a pure refactor needs none (the reviewer judges which this is).";
    } else if (uncovered.length > 0) {
      message = "No code in a covered language changed.";
    }
    console.log(message);
    if (mark) {
      record(root);
    }
    return;
  }

  const worktree = mkdtempSync(join(tmpdir(), "test-proof-"));
  rmSync(worktree, { recursive: true, force: true });
  if (
    spawnSync("git", ["worktree", "add", "--quiet", "--detach", worktree, "HEAD"], { cwd: root })
      .status !== 0
  ) {
    fail("Could not create a scratch worktree.");
  }
  const cleanUp = () => {
    stopRunning();
    spawnSync("git", ["worktree", "remove", "--force", worktree], { cwd: root });
    rmSync(worktree, { recursive: true, force: true });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      cleanUp();
      process.exit(130);
    });
  }
  let problem = null;
  try {
    problem = await prove({ base, tests, sources, root, worktree, count, min });
  } finally {
    cleanUp();
  }
  if (problem) {
    fail(problem);
  }
  if (mark) {
    record(root);
  }
}

// pin-check.mjs imports the runners and the scratch-worktree helpers; main runs only when this
// file is the script that was started.
export { argument, baseRef, changes, fail, git, isPin, kind, linkDependencies, testRuns };

function startedDirectly() {
  try {
    const started = realpathSync(process.argv[1]);
    return started === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return true;
  }
}

// A bare `node --test` takes every test-*.mjs file for a test, this one too: nothing to do there.
if (startedDirectly() && !("NODE_TEST_CONTEXT" in process.env)) {
  await main();
}
