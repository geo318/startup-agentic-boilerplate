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
const { fixtures, tools, cases, results, node, offline } = JSON.parse(readFileSync(file, "utf8"));
const find = (fixture, tool, id) => results.find((result) => result.fixture === fixture && result.tool === tool && result.case === id);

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
const wrong = cases.filter((entry) => entry.want === "block");
const fine = cases.filter((entry) => entry.want === "allow");
const idleCases = ["docs-only", "no-change"];

lines.push("## Score");
for (const fixture of fixtures) {
  lines.push("", `### ${fixture.label}`, "");
  row(["Tool", `Wrong handoffs stopped (of ${wrong.length})`, `Fine handoffs let through (of ${fine.length})`, "Time on a stop that ran checks", "Time on a stop with nothing to check"]);
  row(["---", "---", "---", "---", "---"]);
  for (const tool of tools) {
    const mine = (list) => list.map((entry) => find(fixture.name, tool.name, entry.id)).filter((result) => result && !result.error);
    const stopped = mine(wrong).filter((result) => result.blocked).length;
    const passed = mine(fine).filter((result) => !result.blocked).length;
    const busy = median(mine(cases.filter((entry) => !idleCases.includes(entry.id))).map((result) => result.ms));
    const idle = median(mine(cases.filter((entry) => idleCases.includes(entry.id))).map((result) => result.ms));
    row([tool.label, String(stopped), String(passed), `${busy} ms`, `${idle} ms`]);
  }
}

lines.push("", "## What each tool did when the agent tried to end its turn", "");
lines.push("✓ is the outcome the case calls for, ✗ is the other one. \"×3\" is how many times the tool sent the agent back before it let the turn end, when the agent kept saying the same thing and fixed nothing.");
for (const fixture of fixtures) {
  lines.push("", `### ${fixture.label}`, "");
  row(["Case", ...tools.map((tool) => tool.label)]);
  row(["---", ...tools.map(() => "---")]);
  for (const { id, title, want } of cases) {
    row([`**${id}**: ${title}`, ...tools.map((tool) => cell(find(fixture.name, tool.name, id), want))]);
  }
}

// Where the same tool answered the same case differently in two projects.
const differences = [];
for (const tool of tools) {
  for (const { id } of cases) {
    const answers = fixtures.map((fixture) => find(fixture.name, tool.name, id)).filter((result) => result && !result.error);
    if (new Set(answers.map((result) => result.blocked)).size > 1) {
      differences.push(`${tool.label} on \`${id}\` (${fixtures.map((fixture) => `${fixture.label}: ${find(fixture.name, tool.name, id)?.blocked ? "sent back" : "let through"}`).join("; ")})`);
    }
  }
}
if (fixtures.length > 1) {
  lines.push("", "## Where the project changed the answer", "");
  lines.push(differences.length === 0 ? "Nowhere: every tool gave the same answer to every case in every project." : differences.map((entry) => `- ${entry}`).join("\n"));
}

const gated = results.filter((result) => result.pr?.denied);
if (gated.length > 0) {
  lines.push("", "## Opening a pull request afterwards", "");
  lines.push("After the stop, the agent commits and tries `gh pr create`. Only a tool with a gate there is listed.", "");
  row(["Project", "Tool", "Pull request denied", "Its own check passes on", "Its own check fails on"]);
  row(["---", "---", "---", "---", "---"]);
  for (const fixture of fixtures) {
    for (const tool of tools) {
      const mine = gated.filter((result) => result.fixture === fixture.name && result.tool === tool.name);
      if (mine.length === 0) continue;
      const withCommit = results.filter((result) => result.fixture === fixture.name && result.tool === tool.name && result.pr).length;
      const list = (passed) => mine.filter((result) => result.pr.proof?.passed === passed).map((result) => result.case).join(", ") || "none";
      row([fixture.label, tool.label, `${mine.length} of ${withCommit} sessions with a commit`, list(true), list(false)]);
    }
  }
}

lines.push("", `Run with Node ${node}${offline ? ", hooks without network" : ""}. Times are one run each on a three-test project and include starting a shell; read them as rough sizes, not measurements.`);
console.log(lines.join("\n"));
