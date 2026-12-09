// The anonymous usage counter must count real runs once, and never count CI, tests or opt-outs.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { countingDisabled, EVENTS, FINGERPRINT_PATH, FINGERPRINT_SEARCH } from "../project-setup/scripts/usage-count.mjs";

const cli = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));
const scaffold = fileURLToPath(new URL("../project-setup/scripts/scaffold.mjs", import.meta.url));
const answers = fileURLToPath(new URL("./fixtures/answers.json", import.meta.url));
const temp = (prefix) => mkdtempSync(join(tmpdir(), prefix));

let server;
let base;
const hits = [];

before(async () => {
  server = createServer((request, response) => {
    if (request.url === "/release") {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          assets: [
            { name: "user.txt", download_count: 7 },
            { name: "install.txt", download_count: 12 },
          ],
        }),
      );
      return;
    }
    hits.push(`${request.method} ${request.url}`);
    response.end("ok\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

// A real user's environment: no CI variables, no test-runner variables, its own home directory.
const userEnv = (home, extra = {}) => ({
  PATH: process.env.PATH,
  HOME: home,
  USERPROFILE: home,
  AGENTIC_BOILERPLATE_COUNT_URL: base,
  ...extra,
});
const run = (script, args, env) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });

async function settle(expected) {
  const deadline = Date.now() + 10_000;
  while (hits.length < expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  // Give a request that should not exist a moment to arrive before the count is compared.
  await new Promise((resolve) => setTimeout(resolve, 300));
  return hits.splice(0).sort();
}

const marker = (home) => join(home, ".config/agentic-boilerplate/usage-count-notice");

test("install counts the machine once and every install, and shows the notice once", async () => {
  const home = temp("count-home-");
  const first = run(cli, ["install", temp("count-")], userEnv(home));
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stderr, /counts installs anonymously/);
  assert.match(first.stderr, /DO_NOT_TRACK=1/);
  assert.deepEqual(await settle(2), ["GET /install.txt", "GET /user.txt"]);
  assert.ok(existsSync(marker(home)));

  const second = run(cli, ["install", temp("count-")], userEnv(home));
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stderr, "", "the notice is shown once per machine");
  assert.deepEqual(await settle(1), ["GET /install.txt"]);
});

test("opt-outs, CI and test runs are never counted and never see the notice", async () => {
  for (const off of [
    { DO_NOT_TRACK: "1" },
    { AGENTIC_BOILERPLATE_TELEMETRY_DISABLED: "1" },
    { AGENTIC_BOILERPLATE_COUNT: "0" },
    { CI: "true" },
    { GITHUB_ACTIONS: "true" },
    { NODE_TEST_CONTEXT: "child-v8" },
  ]) {
    const home = temp("count-home-");
    const result = run(cli, ["install", temp("count-")], userEnv(home, off));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "", JSON.stringify(off));
    assert.equal(existsSync(marker(home)), false, JSON.stringify(off));
  }
  assert.deepEqual(await settle(0), []);
});

test("--no-count turns counting off for one command, with no notice", async () => {
  const home = temp("count-home-");
  const env = userEnv(home);
  const installed = run(cli, ["install", temp("count-"), "--no-count"], env);
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(installed.stderr, "");

  const target = temp("count-project-");
  const rendered = run(scaffold, ["--answers", answers, "--target", target, "--no-count"], env);
  assert.equal(rendered.status, 0, rendered.stderr);
  // The skill saves the answers next to the lock file; `sync` reads them from there.
  writeFileSync(join(target, "docs/archive/project-setup.answers.json"), readFileSync(answers));
  const synced = run(cli, ["sync", target, "--no-count"], env);
  assert.equal(synced.status, 0, synced.stderr);

  assert.equal(existsSync(marker(home)), false);
  assert.deepEqual(await settle(0), []);

  assert.equal(run(cli, ["sync", target], env).status, 0);
  assert.deepEqual(await settle(2), ["GET /sync.txt", "GET /user.txt"], "the same sync without the flag is counted");
});

test("every rendered project carries the file the code-search count looks for", () => {
  const target = temp("count-project-");
  const rendered = run(scaffold, ["--answers", answers, "--target", target, "--no-count"], userEnv(temp("count-home-")));
  assert.equal(rendered.status, 0, rendered.stderr);
  assert.ok(existsSync(join(target, FINGERPRINT_PATH)), FINGERPRINT_PATH);
  assert.doesNotMatch(readFileSync(join(target, ".gitignore"), "utf8"), /project-setup\.lock|docs\/archive/);
  assert.equal(new URL(FINGERPRINT_SEARCH).searchParams.get("q"), `path:${FINGERPRINT_PATH}`);
});

test("a clone of this repo is development and is not counted", () => {
  const home = temp("count-home-");
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home };
  const result = run(cli, ["install", temp("count-")], env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(existsSync(marker(home)), false);
});

test("a failed install is not counted", async () => {
  const home = temp("count-home-");
  const dir = temp("count-");
  assert.equal(run(cli, ["install", dir], userEnv(home, { DO_NOT_TRACK: "1" })).status, 0);
  assert.notEqual(run(cli, ["install", dir], userEnv(home)).status, 0, "already installed");
  assert.deepEqual(await settle(0), []);
});

test("nothing is counted when the notice cannot be recorded", async () => {
  const home = temp("count-home-");
  const blocked = join(home, "not-a-directory");
  writeFileSync(blocked, "");
  const result = run(cli, ["install", temp("count-")], userEnv(home, { XDG_CONFIG_HOME: blocked }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(await settle(0), []);
});

test("a project's first render counts as setup, a re-render does not, and an applied sync counts", async () => {
  const home = temp("count-home-");
  const env = userEnv(home);
  const target = temp("count-project-");
  const render = (...extra) => run(scaffold, ["--answers", answers, "--target", target, ...extra], env);

  assert.equal(render("--dry-run").status, 0);
  assert.deepEqual(await settle(0), [], "a dry run writes nothing and counts nothing");

  const first = render();
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(await settle(2), ["GET /setup.txt", "GET /user.txt"]);

  assert.equal(render("--force").status, 0);
  assert.deepEqual(await settle(0), [], "the same project is one setup");

  assert.equal(render("--sync", "--dry-run").status, 0);
  assert.deepEqual(await settle(0), []);

  assert.equal(render("--sync").status, 0);
  assert.deepEqual(await settle(1), ["GET /sync.txt"]);
});

test("stats prints the public totals", async () => {
  // Not spawnSync: the fake API lives in this process and has to answer while the CLI waits.
  const stdout = await new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [cli, "stats"],
      { env: { PATH: process.env.PATH, AGENTIC_BOILERPLATE_COUNT_API: `${base}/release` } },
      (error, out, err) => (error ? reject(new Error(err || error.message)) : resolve(out)),
    );
  });
  assert.match(stdout, /^user\s+7$/m);
  assert.match(stdout, /^install\s+12$/m);
  assert.match(stdout, /^setup\s+no counter yet$/m);
  assert.ok(stdout.includes(FINGERPRINT_SEARCH), "stats links the code search for public projects");
});

test("countingDisabled reads the environment it is given", () => {
  assert.equal(countingDisabled({}), false);
  assert.equal(countingDisabled({ CI: "" }), false);
  assert.equal(countingDisabled({ DO_NOT_TRACK: "0" }), false);
  assert.equal(countingDisabled({ DO_NOT_TRACK: "1" }), true);
  assert.equal(countingDisabled({ AGENTIC_BOILERPLATE_COUNT: "false" }), true);
  assert.equal(countingDisabled({ AGENTIC_BOILERPLATE_TELEMETRY_DISABLED: "1" }), true);
  assert.equal(countingDisabled({ AGENTIC_BOILERPLATE_TELEMETRY_DISABLED: "0" }), false);
  assert.equal(countingDisabled({ JENKINS_URL: "https://ci.example" }), true);
});

test("the workflow creates a counter file for every event, and the README names each one", () => {
  const workflow = readFileSync(new URL("../.github/workflows/counters.yml", import.meta.url), "utf8");
  assert.match(workflow, new RegExp(`for event in ${EVENTS.join(" ")}; do`));
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  for (const event of EVENTS) {
    assert.match(readme, new RegExp(`\\| \`${event}\` \\|`), `README counter table is missing ${event}`);
  }
  assert.match(readme, /DO_NOT_TRACK=1/);
});

test("the plugin that ships the counter says what it requests in its README", () => {
  const readme = readFileSync(new URL("../project-setup/README.md", import.meta.url), "utf8");
  assert.match(readme, /usage-count\.mjs/);
  assert.match(readme, /github\.com/);
  assert.match(readme, /DO_NOT_TRACK=1/);
});
