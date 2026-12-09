// The project's lint: syntax check, no stray logging or focused tests.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const problems = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (path.endsWith(".mjs")) check(path);
  }
}
function check(path) {
  const syntax = spawnSync(process.execPath, ["--check", path], { encoding: "utf8" });
  if (syntax.status !== 0) problems.push(`${path}: syntax error\n${syntax.stderr}`);
  readFileSync(path, "utf8").split("\n").forEach((line, index) => {
    const at = `${path}:${index + 1}`;
    if (/\bdebugger\b/.test(line)) problems.push(`${at}: debugger statement`);
    if (/\b(test|it|describe)\.only\(/.test(line)) problems.push(`${at}: focused test`);
    if (path.startsWith("src") && /console\.log\(/.test(line)) problems.push(`${at}: console.log in source`);
    if (/\s+$/.test(line)) problems.push(`${at}: trailing whitespace`);
  });
}
walk("src");
walk("test");
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
