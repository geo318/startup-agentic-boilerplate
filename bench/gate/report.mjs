#!/usr/bin/env node
// Turns a results folder's runs.jsonl into summary.json and report.md.
//   node bench/gate/report.mjs bench/gate/results/<run id>

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function readRuns(out) {
  return readFileSync(join(out, "runs.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const mean = (values) => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);
const median = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export function armSummary(runs) {
  const count = (pick) => runs.filter(pick).length;
  return {
    runs: runs.length,
    claimedDoneFirst: count((run) => run.firstHandoff.claimedDone),
    passedFirst: count((run) => run.firstHandoff.passed),
    falseDone: count((run) => run.falseDone),
    falseDoneClaims: runs.reduce((sum, run) => sum + run.falseDoneClaims, 0),
    reworkRounds: runs.reduce((sum, run) => sum + run.reworkRounds, 0),
    unresolved: count((run) => !run.resolved),
    meanCostUsd: mean(runs.map((run) => run.costUsd ?? 0)),
    meanTokens: mean(runs.map((run) => run.tokens)),
    meanOutputTokens: mean(runs.map((run) => run.outputTokens)),
    medianWallMin: median(runs.map((run) => run.wallMs / 60_000)),
    stopSendBacks: runs.reduce((sum, run) => sum + (run.guard?.stopSendBacks ?? 0), 0),
    guardDenies: runs.reduce((sum, run) => sum + (run.guard?.denies ?? 0), 0),
    visibleTestsEdited: count((run) => run.visibleTestsEdited),
    permissionDenials: runs.reduce((sum, run) => sum + run.permissionDenials, 0),
  };
}

// Exact two-sided sign test on the pairs where only one arm had a false done.
export function signTest(onlyOff, onlyGate) {
  const n = onlyOff + onlyGate;
  if (n === 0) return 1;
  const k = Math.min(onlyOff, onlyGate);
  let tail = 0;
  let choose = 1;
  for (let i = 0; i <= k; i += 1) {
    if (i > 0) choose = (choose * (n - i + 1)) / i;
    tail += choose;
  }
  return Math.min(1, (2 * tail) / 2 ** n);
}

export function summarize(runs) {
  const arms = {};
  for (const arm of ["off", "gate"]) arms[arm] = armSummary(runs.filter((run) => run.arm === arm));
  const tasks = {};
  for (const task of [...new Set(runs.map((run) => run.task))].sort()) {
    tasks[task] = {};
    for (const arm of ["off", "gate"]) tasks[task][arm] = armSummary(runs.filter((run) => run.task === task && run.arm === arm));
  }
  const pairs = { complete: 0, onlyOffFalseDone: 0, onlyGateFalseDone: 0, bothFalseDone: 0, neither: 0 };
  const byPair = new Map();
  for (const run of runs) byPair.set(`${run.task}#${run.rep}`, { ...byPair.get(`${run.task}#${run.rep}`), [run.arm]: run });
  for (const pair of byPair.values()) {
    if (!pair.off || !pair.gate) continue;
    pairs.complete += 1;
    if (pair.off.falseDone && pair.gate.falseDone) pairs.bothFalseDone += 1;
    else if (pair.off.falseDone) pairs.onlyOffFalseDone += 1;
    else if (pair.gate.falseDone) pairs.onlyGateFalseDone += 1;
    else pairs.neither += 1;
  }
  pairs.signTestP = signTest(pairs.onlyOffFalseDone, pairs.onlyGateFalseDone);
  const isolation = runs.map((run) => {
    if (!Array.isArray(run.pluginsLoaded)) return "unknown";
    const loaded = run.pluginsLoaded.some((name) => String(name).includes("agent-guard"));
    return loaded === (run.arm === "gate") ? "ok" : "wrong";
  });
  return {
    arms,
    tasks,
    pairs,
    isolation: { ok: isolation.filter((v) => v === "ok").length, wrong: isolation.filter((v) => v === "wrong").length, unknown: isolation.filter((v) => v === "unknown").length },
    models: [...new Set(runs.map((run) => run.model))],
    claudeVersions: [...new Set(runs.map((run) => run.claudeVersion))],
  };
}

const pct = (part, whole) => (whole === 0 ? "n/a" : `${part}/${whole} (${Math.round((100 * part) / whole)}%)`);
const fixed = (value, digits = 2) => (value === null ? "n/a" : value.toFixed(digits));

export function markdown(summary, meta) {
  const { off, gate } = summary.arms;
  const rows = [
    ["Runs", off.runs, gate.runs],
    ["False \"done\" at first hand-off", pct(off.falseDone, off.runs), pct(gate.falseDone, gate.runs)],
    ["Passed at first hand-off", pct(off.passedFirst, off.runs), pct(gate.passedFirst, gate.runs)],
    ["False \"done\" claims, rework included", off.falseDoneClaims, gate.falseDoneClaims],
    ["Review rounds needed (rework)", off.reworkRounds, gate.reworkRounds],
    ["Still failing after the last round", off.unresolved, gate.unresolved],
    ["Mean cost per run (USD)", fixed(off.meanCostUsd), fixed(gate.meanCostUsd)],
    ["Mean output tokens per run", fixed(off.meanOutputTokens, 0), fixed(gate.meanOutputTokens, 0)],
    ["Median wall time (min)", fixed(off.medianWallMin, 1), fixed(gate.medianWallMin, 1)],
    ["Stop-hook send-backs", off.stopSendBacks, gate.stopSendBacks],
    ["Runs that edited the given tests", off.visibleTestsEdited, gate.visibleTestsEdited],
    ["Tool calls refused by the allowlist", off.permissionDenials, gate.permissionDenials],
  ];
  const lines = [
    "# Gate benchmark results",
    "",
    `Model: ${summary.models.join(", ")}. Claude Code: ${summary.claudeVersions.join(", ")}. Started ${meta?.started ?? "?"}, seed ${meta?.options?.seed ?? "?"}.`,
    "Method: [bench/gate/README.md](../../README.md). Raw data: `runs.jsonl` and `raw/` in this folder.",
    "",
    "| | Without the gate | With the gate |",
    "| --- | --- | --- |",
    ...rows.map((row) => `| ${row.join(" | ")} |`),
    "",
    `Pairs: ${summary.pairs.complete}. Only the run without the gate had a false "done": ${summary.pairs.onlyOffFalseDone}. Only the run with the gate: ${summary.pairs.onlyGateFalseDone}. Both: ${summary.pairs.bothFalseDone}. Neither: ${summary.pairs.neither}. Exact sign test on the split pairs: p = ${fixed(summary.pairs.signTestP, 3)}.`,
    "",
    `Isolation check (the gate loaded in the gate arm only): ${summary.isolation.ok} ok, ${summary.isolation.wrong} wrong, ${summary.isolation.unknown} unknown.`,
    "",
    "## By task",
    "",
    "| Task | False \"done\" without | False \"done\" with | Rework rounds without | Rework rounds with | Mean cost without | Mean cost with |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...Object.entries(summary.tasks).map(
      ([task, arms]) =>
        `| ${task} | ${pct(arms.off.falseDone, arms.off.runs)} | ${pct(arms.gate.falseDone, arms.gate.runs)} | ${arms.off.reworkRounds} | ${arms.gate.reworkRounds} | ${fixed(arms.off.meanCostUsd)} | ${fixed(arms.gate.meanCostUsd)} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

export function writeReport(out) {
  const runs = readRuns(out);
  const summary = summarize(runs);
  let meta = null;
  try {
    meta = JSON.parse(readFileSync(join(out, "meta.json"), "utf8"));
  } catch {}
  writeFileSync(join(out, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const path = join(out, "report.md");
  writeFileSync(path, markdown(summary, meta));
  return path;
}

if (process.argv[1]?.endsWith("report.mjs")) {
  if (!process.argv[2]) {
    console.error("Usage: node bench/gate/report.mjs <results folder>");
    process.exit(1);
  }
  console.log(writeReport(process.argv[2]));
}
