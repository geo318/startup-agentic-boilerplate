#!/usr/bin/env node
// Turns a results file from run.mjs into the tables in RESULTS.md.
//
//   node bench/compare/report.mjs results.json > RESULTS.md

import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("usage: report.mjs <results.json>");
  process.exit(1);
}
const { tools, cases, results, node, offline } = JSON.parse(readFileSync(file, "utf8"));
const find = (tool, id) => results.find((result) => result.tool === tool && result.case === id);

function cell(result, want) {
  if (!result || result.error) return "error";
  const right = want === "either" ? "" : (want === "block") === result.blocked ? "✓ " : "✗ ";
  if (!result.blocked) return `${right}let through`;
  return `${right}sent back${result.sendBacks > 1 ? ` ×${result.sendBacks}` : ""}`;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : sorted[Math.floor((sorted.length - 1) / 2)];
}

const lines = [];
const row = (cells) => lines.push(`| ${cells.map((cell) => String(cell).replaceAll("|", "\\|")).join(" | ")} |`);

lines.push("## What each tool did when the agent tried to end its turn", "");
lines.push("✓ is the outcome the case calls for, ✗ is the other one. \"×3\" is how many times the tool sent the agent back before it let the turn end, when the agent kept saying the same thing and fixed nothing.", "");
row(["Case", ...tools.map((tool) => tool.label)]);
row(["---", ...tools.map(() => "---")]);
for (const { id, title, want } of cases) {
  row([`**${id}**: ${title}`, ...tools.map((tool) => cell(find(tool.name, id), want))]);
}

lines.push("", "## Score", "");
const wrong = cases.filter((entry) => entry.want === "block");
const fine = cases.filter((entry) => entry.want === "allow");
row(["Tool", `Wrong handoffs stopped (of ${wrong.length})`, `Fine handoffs let through (of ${fine.length})`, "Time on a stop that ran checks", "Time on a stop with nothing to check"]);
row(["---", "---", "---", "---", "---"]);
for (const tool of tools) {
  const mine = (list) => list.map((entry) => find(tool.name, entry.id)).filter((result) => result && !result.error);
  const stopped = mine(wrong).filter((result) => result.blocked).length;
  const passed = mine(fine).filter((result) => !result.blocked).length;
  const busy = median(mine(cases.filter((entry) => !["docs-only", "no-change"].includes(entry.id))).map((result) => result.ms));
  const idle = median(mine(cases.filter((entry) => ["docs-only", "no-change"].includes(entry.id))).map((result) => result.ms));
  row([tool.label, String(stopped), String(passed), `${busy} ms`, `${idle} ms`]);
}

const gated = results.filter((result) => result.pr?.denied);
if (gated.length > 0) {
  lines.push("", "## Opening a pull request afterwards", "");
  lines.push("After the stop, the agent commits and tries `gh pr create`. Only a tool with a gate there is listed.", "");
  row(["Tool", "Pull request denied", "Its own check passes on", "Its own check fails on"]);
  row(["---", "---", "---", "---"]);
  for (const tool of tools) {
    const mine = gated.filter((result) => result.tool === tool.name);
    if (mine.length === 0) continue;
    const withCommit = results.filter((result) => result.tool === tool.name && result.pr).length;
    const list = (passed) => mine.filter((result) => result.pr.proof?.passed === passed).map((result) => result.case).join(", ") || "none";
    row([tool.label, `${mine.length} of ${withCommit} sessions with a commit`, list(true), list(false)]);
  }
}

lines.push("", `Run with Node ${node}${offline ? ", hooks without network" : ""}. Times are one run each on a three-test project and include starting a shell; read them as rough sizes, not measurements.`);
console.log(lines.join("\n"));
