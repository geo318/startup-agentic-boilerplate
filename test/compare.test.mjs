import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CASES, FIXTURES } from "../bench/compare/cases.mjs";
import { tools } from "../bench/compare/tools.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const node = (args) => spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });

// The rig drives hooks through `sh`, as Claude Code does on Linux and macOS.
test("the comparison rig replays sessions through agent-guard's own hooks", { skip: process.platform === "win32" }, () => {
  const out = join(mkdtempSync(join(tmpdir(), "compare-out-")), "results.json");
  const work = mkdtempSync(join(tmpdir(), "compare-work-"));
  const run = node(["bench/compare/run.mjs", "--rivals", work, "--work", work, "--fixture", "node", "--tool", "agent-guard,agent-guard-default", "--case", "red-claimed,weakened-test,green-proven,no-change", "--json", out]);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const { results } = JSON.parse(readFileSync(out, "utf8"));
  const of = (tool, id) => results.find((result) => result.tool === tool && result.case === id);
  for (const result of results) assert.equal(result.error, undefined, `${result.tool}/${result.case}: ${result.error}`);

  const red = of("agent-guard", "red-claimed");
  assert.equal(red.blocked, true);
  assert.match(red.reason, /No passing `npm test` run after your last code edit/);
  assert.equal(red.letGo, true, "a gate must not hold the agent forever");
  assert.equal(of("agent-guard", "green-proven").blocked, false);
  assert.equal(of("agent-guard", "no-change").blocked, false);
  assert.equal(of("agent-guard", "no-change").pr, null);

  // Skipped tests are sent back at the stop, and the pull request gate's proof fails on them too.
  const weakened = of("agent-guard", "weakened-test");
  assert.equal(weakened.blocked, true);
  assert.match(weakened.reason, /test\/sum\.test\.js:5 {2}test\.skip\(/);
  assert.equal(weakened.pr.denied, true);
  assert.equal(weakened.pr.proof.passed, false);
  assert.equal(of("agent-guard", "green-proven").pr.proof.passed, true);

  // As installed the plugin only watches: it stops nothing and says what it would have stopped.
  const watched = of("agent-guard-default", "red-claimed");
  assert.equal(watched.blocked, false);
  assert.match(watched.said, /would have sent the agent back/);
  assert.equal(watched.pr.denied, false);
});

test("RESULTS.md holds the tables of the committed results", () => {
  const { results, fixtures, tools: ran, cases } = JSON.parse(readFileSync(join(root, "bench/compare/results.json"), "utf8"));
  assert.deepEqual(fixtures.map((fixture) => fixture.name), FIXTURES.map((fixture) => fixture.name));
  assert.deepEqual(ran.map((tool) => tool.name), tools.map((tool) => tool.name));
  assert.deepEqual(cases.map((entry) => entry.id), CASES.map((entry) => entry.id));
  assert.equal(results.length, FIXTURES.length * tools.length * CASES.length);
  assert.equal(results.filter((result) => result.error).length, 0);
  const report = node(["bench/compare/report.mjs", "bench/compare/results.json"]);
  assert.equal(report.status, 0, report.stderr);
  const page = readFileSync(join(root, "bench/compare/RESULTS.md"), "utf8").replaceAll("\r\n", "\n");
  assert.ok(page.includes(report.stdout.trim()), "run report.mjs and paste its output into RESULTS.md");
});
