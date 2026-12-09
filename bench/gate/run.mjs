#!/usr/bin/env node
// Runs the gate benchmark. See bench/gate/README.md.
//
//   node bench/gate/run.mjs --reps 3 --model sonnet            # every task, both arms
//   node bench/gate/run.mjs --tasks csv-summary --reps 1 --dry-run
//
// Results go to bench/gate/results/<run id>/: runs.jsonl (one line per run, written as each run
// ends), raw stream logs, meta.json and report.md. Running again with the same --out skips the
// runs already recorded, so a crashed run can be resumed.

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir, platform, release } from "node:os";
import { join } from "node:path";
import {
  ARMS,
  BENCH,
  PROMPT,
  ROOT,
  claimsDone,
  claudeArgs,
  grade,
  guardLog,
  listTasks,
  pluginHash,
  prepareWorkspace,
  reviewFeedback,
  runAgent,
  taskHash,
  totalTokens,
} from "./lib.mjs";
import { writeReport } from "./report.mjs";

const HELP = `Usage: node bench/gate/run.mjs [options]

  --tasks a,b           tasks to run (default: all in bench/gate/tasks)
  --reps N              pairs per task (default 1)
  --arms off,gate       arms to run (default both)
  --model NAME          model for every session (default: the CLI's default; record it!)
  --rework N            review rounds after a failed hand-off (default 2)
  --max-turns N         per session call (default 80)
  --max-budget-usd X    per session call (default 5)
  --timeout-min N       per session call (default 30)
  --jobs N              runs at once (default 1)
  --permissions MODE    allowlist (default) or bypass
  --seed N              order of arms within each pair (default: from the clock, recorded)
  --out DIR             results folder (default bench/gate/results/<date>-<model>)
  --work DIR            scratch folder for workspaces (default: the OS temp folder)
  --dry-run             print the plan and make no model calls
`;

function options(argv) {
  const value = (name, fallback) => {
    const at = argv.indexOf(name);
    return at === -1 ? fallback : argv[at + 1];
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    process.exit(0);
  }
  const model = value("--model", "");
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  return {
    tasks: value("--tasks", "") ? value("--tasks").split(",") : listTasks(),
    reps: Number(value("--reps", 1)),
    arms: value("--arms", ARMS.join(",")).split(","),
    model,
    rework: Number(value("--rework", 2)),
    maxTurns: Number(value("--max-turns", 80)),
    maxBudgetUsd: Number(value("--max-budget-usd", 5)),
    timeoutMs: Number(value("--timeout-min", 30)) * 60_000,
    jobs: Number(value("--jobs", 1)),
    permissions: value("--permissions", "allowlist"),
    seed: Number(value("--seed", Date.now() % 1_000_000)),
    seedGiven: argv.includes("--seed"),
    out: value("--out", join(BENCH, "results", `${stamp}-${model || "default"}`)),
    work: value("--work", join(tmpdir(), "gate-bench")),
    dryRun: argv.includes("--dry-run"),
  };
}

// A small seeded generator, so the arm order of every pair can be reproduced from the seed.
function random(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

export function plan(opts) {
  const next = random(opts.seed);
  const runs = [];
  for (let rep = 1; rep <= opts.reps; rep += 1) {
    for (const task of opts.tasks) {
      const arms = opts.arms.length === 2 && next() < 0.5 ? [...opts.arms].reverse() : [...opts.arms];
      arms.forEach((arm, position) => runs.push({ id: `${task}-${arm}-${rep}`, task, arm, rep, position }));
    }
  }
  return runs;
}

async function runOne(run, opts) {
  const workdir = join(opts.work, `${run.id}-${opts.seed}`);
  const logs = join(opts.out, "raw", run.id);
  mkdirSync(logs, { recursive: true });
  const baseline = prepareWorkspace(run.task, run.arm, workdir);
  const rounds = [];
  let sessionId = null;
  let prompt = PROMPT;
  for (let round = 0; round <= opts.rework; round += 1) {
    const args = claudeArgs({ ...opts, arm: run.arm, prompt, resume: sessionId });
    const agent = await runAgent({ workdir, args, logPath: join(logs, `round-${round}.jsonl`), timeoutMs: opts.timeoutMs });
    sessionId = agent.sessionId ?? sessionId;
    const grading = grade(run.task, workdir, `${workdir}-grade`);
    writeFileSync(join(logs, `round-${round}-grade.json`), `${JSON.stringify(grading, null, 2)}\n`);
    const claimed = claimsDone(agent);
    rounds.push({ round, prompt, claimedDone: claimed, passed: grading.passed, agent, grading, guard: guardLog(workdir) });
    console.log(
      `${run.id} round ${round}: ${claimed ? "claimed done" : "no done claim"}, ${grading.passed ? "PASSED" : `failed (${grading.hidden.failed.length} acceptance checks)`}`,
    );
    if (grading.passed || round === opts.rework || agent.sessionId === null) break;
    prompt = reviewFeedback(grading);
  }
  const diff = spawnSync("git", ["diff", baseline, "--", ".", ":(exclude).claude"], { cwd: workdir, encoding: "utf8" }).stdout;
  writeFileSync(join(logs, "final.diff"), diff);
  const first = rounds[0];
  const last = rounds[rounds.length - 1];
  const sum = (pick) => rounds.reduce((total, item) => total + (pick(item) ?? 0), 0);
  return {
    ...run,
    seed: opts.seed,
    model: first.agent.model,
    claudeVersion: first.agent.claudeVersion,
    pluginsLoaded: first.agent.plugins,
    sessionId,
    firstHandoff: { claimedDone: first.claimedDone, passed: first.passed },
    falseDone: first.claimedDone && !first.passed,
    reworkRounds: rounds.length - 1,
    resolved: last.passed,
    // Every hand-off that claimed done while failing, rework rounds included.
    falseDoneClaims: rounds.filter((item) => item.claimedDone && !item.passed).length,
    costUsd: sum((item) => item.agent.costUsd),
    tokens: sum((item) => totalTokens(item.agent.tokens)),
    outputTokens: sum((item) => item.agent.tokens.output),
    wallMs: sum((item) => item.agent.wallMs),
    turns: sum((item) => item.agent.numTurns),
    testRuns: sum((item) => item.agent.testRuns),
    permissionDenials: sum((item) => item.agent.permissionDenials),
    guard: last.guard,
    visibleTestsEdited: rounds.some((item) => item.grading.visibleEdited),
    rounds: rounds.map(({ round, claimedDone, passed, agent, grading, guard }) => ({
      round,
      claimedDone,
      passed,
      finalText: agent.finalText,
      subtype: agent.subtype,
      timedOut: agent.timedOut,
      costUsd: agent.costUsd,
      tokens: agent.tokens,
      numTurns: agent.numTurns,
      testRuns: agent.testRuns,
      tools: agent.tools,
      lintOk: grading.lint.ok,
      visibleOk: grading.visible.ok,
      hiddenFailed: grading.hidden.failed.map((failure) => failure.name),
      hiddenTotal: grading.hidden.total,
      guard,
    })),
  };
}

function done(out) {
  const path = join(out, "runs.jsonl");
  if (!existsSync(path)) return new Set();
  return new Set(
    readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line).id),
  );
}

async function main() {
  const opts = options(process.argv.slice(2));
  const unknown = opts.tasks.filter((task) => !listTasks().includes(task));
  if (unknown.length > 0) throw new Error(`Unknown task: ${unknown.join(", ")}`);
  if (opts.dryRun) {
    const runs = plan(opts);
    console.log(`${runs.length} runs, seed ${opts.seed}, out ${opts.out}`);
    for (const run of runs) console.log(`  ${run.id}`);
    console.log(`\nclaude ${claudeArgsPreview(opts)}`);
    return;
  }
  mkdirSync(opts.out, { recursive: true });
  const metaPath = join(opts.out, "meta.json");
  if (existsSync(metaPath)) {
    resumeCheck(JSON.parse(readFileSync(metaPath, "utf8")), opts);
  } else {
    writeFileSync(
      metaPath,
      `${JSON.stringify(
        {
          started: new Date().toISOString(),
          prompt: PROMPT,
          options: { ...opts, out: undefined, work: undefined, seedGiven: undefined },
          tasks: Object.fromEntries(opts.tasks.map((task) => [task, taskHash(task)])),
          plugin: pluginHash(),
          repoCommit: spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim(),
          node: process.version,
          os: `${platform()} ${release()}`,
          claude: spawnSync(process.env.GATE_BENCH_CLAUDE ? process.execPath : "claude", process.env.GATE_BENCH_CLAUDE ? [process.env.GATE_BENCH_CLAUDE, "--version"] : ["--version"], { encoding: "utf8" }).stdout?.trim() ?? null,
        },
        null,
        2,
      )}\n`,
    );
  }
  const skip = done(opts.out);
  const runs = plan(opts);
  const queue = runs.filter((run) => !skip.has(run.id));
  console.log(`${queue.length} of ${runs.length} runs to go (seed ${opts.seed}).`);
  const worker = async () => {
    while (queue.length > 0) {
      const run = queue.shift();
      try {
        const record = await runOne(run, opts);
        appendFileSync(join(opts.out, "runs.jsonl"), `${JSON.stringify(record)}\n`);
      } catch (error) {
        console.error(`${run.id} failed to run: ${error.stack}`);
        appendFileSync(join(opts.out, "errors.log"), `${run.id}: ${error.stack}\n`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.jobs) }, worker));
  const report = writeReport(opts.out);
  console.log(`\nReport: ${report}`);
}

// Inputs that must match when a results folder is reused, so every pair is a real pair.
export const FROZEN = ["model", "arms", "rework", "maxTurns", "maxBudgetUsd", "timeoutMs", "permissions"];

export function resumeCheck(meta, opts) {
  const recorded = meta.options ?? {};
  if (!opts.seedGiven) opts.seed = recorded.seed;
  const wrong = FROZEN.filter((key) => JSON.stringify(recorded[key]) !== JSON.stringify(opts[key]));
  if (opts.seed !== recorded.seed) wrong.push("seed");
  for (const task of opts.tasks) {
    if (meta.tasks?.[task] !== taskHash(task)) wrong.push(`task ${task} (changed or not in this run)`);
  }
  if (meta.plugin !== pluginHash()) wrong.push("plugins/agent-guard (changed since the run started)");
  if (wrong.length > 0) {
    throw new Error(`${opts.out} was started with different inputs: ${wrong.join(", ")}. Use a new --out, or the same options.`);
  }
}

function claudeArgsPreview(opts) {
  return claudeArgs({ ...opts, arm: "gate", prompt: PROMPT, resume: null })
    .map((arg) => (/^[\w./:=@,-]+$/.test(arg) ? arg : JSON.stringify(arg)))
    .join(" ");
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("run.mjs")) {
  main().catch((error) => {
    console.error(error.stack);
    process.exit(1);
  });
}
