#!/usr/bin/env node
// Ratchet: the scorecard's measured numbers may only get better.
//
//   node ratchet.mjs [--file <scorecard.json>] [--base <git ref>] [--update]
//
// The file holds { "metrics": [{ "name", "run", "max" | "min" }] }. `run` is a shell command that
// prints the number last; its exit status is ignored, so a linter that exits 1 on errors still
// reports its count. `max` may not rise, `min` may not fall. Exits 1 when a metric got worse,
// printed no number, or timed out. --update writes better values back, never worse ones.
// --base compares the file with its version at that ref (CI: the default branch): a metric
// removed or a limit loosened fails, unless the metric carries "loosened": "<reason>" (or the
// file "removed": { "<name>": "<reason>" }), which only the developer writes and which is
// printed for the reviewer. The reason must be new since the base: an old one excuses nothing.
// Default file: context/plans/scorecard.json, else docs/plans/scorecard.json.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const update = args.includes("--update");
const file = option("--file") ?? ["context/plans/scorecard.json", "docs/plans/scorecard.json"].find(existsSync);
if (!file || !existsSync(file)) {
  console.error(`ratchet: no scorecard file (${file ?? "context/plans/scorecard.json or docs/plans/scorecard.json"})`);
  process.exit(1);
}

const card = JSON.parse(readFileSync(file, "utf8"));
const limitOf = (metric) => ("max" in metric ? "max" : "min" in metric ? "min" : null);
let failed = 0;
let improved = 0;

const base = option("--base");
if (base) {
  const git = (...gitArgs) => spawnSync("git", gitArgs, { encoding: "utf8" });
  if (git("rev-parse", "--verify", "--quiet", `${base}^{commit}`).status !== 0) {
    console.error(`ratchet: unknown base ${base} (fetch it, e.g. checkout with fetch-depth: 0)`);
    process.exit(1);
  }
  const path = git("ls-files", "--full-name", "--", file).stdout.trim() || file.replaceAll("\\", "/");
  // A scorecard moved between the default folders is still compared with its old copy.
  const old = [path, "context/plans/scorecard.json", "docs/plans/scorecard.json"]
    .map((at) => git("show", `${base}:${at}`))
    .find((shown) => shown.status === 0);
  // No scorecard at the base yet: this change introduces it, so there is nothing to loosen.
  const was = old ? JSON.parse(old.stdout) : {};
  // A reason left on the base by an earlier change would excuse every later loosening.
  const fresh = (reason, before) => typeof reason === "string" && reason.trim() !== "" && reason !== before;
  for (const before of was.metrics ?? []) {
    const now = (card.metrics ?? []).find((metric) => metric.name === before.name);
    const key = limitOf(before);
    const looser = now && key && (limitOf(now) !== key || (key === "max" ? now[key] > before[key] : now[key] < before[key]));
    if (!now && fresh(card.removed?.[before.name], was.removed?.[before.name])) {
      console.log(`! ${before.name}: removed on purpose: ${card.removed[before.name]}`);
    } else if (!now) {
      console.error(`✗ ${before.name}: removed since ${base}. A metric is never dropped to make a check pass.`);
      failed++;
    } else if (looser && fresh(now.loosened, before.loosened)) {
      console.log(`! ${before.name}: loosened on purpose: ${now.loosened}`);
    } else if (looser) {
      console.error(`✗ ${before.name}: limit loosened since ${base} (${key} ${before[key]} → ${now[limitOf(now)]}).`);
      failed++;
    }
  }
}

for (const metric of card.metrics ?? []) {
  const key = limitOf(metric);
  if (!key || typeof metric.run !== "string" || typeof metric[key] !== "number") {
    console.error(`✗ ${metric.name}: needs "run" and a numeric "max" or "min"`);
    failed++;
    continue;
  }
  const out = spawnSync(metric.run, { shell: true, encoding: "utf8", timeout: 600_000, maxBuffer: 64 * 1024 * 1024 });
  const value = Number((out.stdout ?? "").match(/-?\d+(?:\.\d+)?/g)?.at(-1));
  if (out.error || out.signal || Number.isNaN(value)) {
    const why = out.error?.message ?? (out.signal ? `stopped by ${out.signal}` : "printed no number");
    console.error(`✗ ${metric.name}: ${why}\n${(out.stderr ?? "").trim().slice(-500)}`);
    failed++;
    continue;
  }
  const limit = metric[key];
  const worse = key === "max" ? value > limit : value < limit;
  const better = key === "max" ? value < limit : value > limit;
  if (worse) {
    console.error(`✗ ${metric.name}: ${value}, ${key} ${limit}. It got worse; fix it, do not raise the limit.`);
    failed++;
  } else if (better && update) {
    metric[key] = value;
    delete metric.loosened;
    improved++;
    console.log(`↑ ${metric.name}: ${limit} → ${value}, locked in`);
  } else if (better) {
    improved++;
    console.log(`↑ ${metric.name}: ${value}, ${key} ${limit}. Run with --update to lock it in.`);
  } else {
    console.log(`✓ ${metric.name}: ${value}`);
  }
}

if (update && improved) writeFileSync(file, `${JSON.stringify(card, null, 2)}\n`);
if (!card.metrics?.length) console.log("ratchet: no metrics yet");
process.exit(failed ? 1 : 0);
