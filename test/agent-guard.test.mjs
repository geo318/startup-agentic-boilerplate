import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

function project(flags = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agent-guard-"));
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.flags = { ...answers.flags, ...flags };
  const answersPath = join(dir, "answers.json");
  writeFileSync(answersPath, JSON.stringify(answers));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersPath, "--target", dir], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "fixture");
  git("checkout", "-qb", "feat/work");
  const guard = (payload, args = []) => spawnSync(process.execPath, [join(dir, "scripts/checks/agent-guard.mjs"), ...args], {
    cwd: dir, input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  const decide = (payload) => {
    const result = guard(payload);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout === "" ? "allow" : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
  };
  const bash = (command) => decide({ tool_name: "Bash", tool_input: { command } });
  return { dir, git, guard, decide, bash };
}

// Built by concatenation so no file in this repo holds a real-looking key.
const PRIVATE_KEY = `-----BEGIN ${"RSA PRIVATE"} KEY-----\nMIIE\n`;
const AWS_KEY = `AK${"IA"}ABCDEFGHIJKLMNOP`;

test("guard blocks hook bypasses, secrets and env reads, and asks before risky pushes", () => {
  const { git, bash, decide } = project();
  const cases = [
    ["git commit --no-verify -m wip", "deny"],
    ["git commit -nm wip", "deny"],
    ["git -C . commit --no-verify", "deny"],
    ['git commit -m "docs: explain why we never use --no-verify"', "allow"],
    ["git commit -m \"$(cat <<'EOF'\nfix: mention -n and --no-verify\nEOF\n)\"", "allow"],
    ["git push --no-verify origin feat/work", "deny"],
    ["git push origin feat/work", "allow"],
    ["git push", "allow"],
    ["git push --force-with-lease origin feat/work", "ask"],
    ["git push origin +feat/work", "ask"],
    ["git push origin main", "ask"],
    ["git push origin HEAD:refs/heads/main", "ask"],
    ["npm test && git push origin main", "ask"],
    ["cat .env", "deny"],
    ["source apps/web/.env.local", "deny"],
    ["cat .env.example", "allow"],
    ["cp .env.example .env", "allow"],
    ["git push --no-verify origin main", "deny"],
  ];
  for (const [command, expected] of cases) {
    assert.equal(bash(command), expected, command);
  }
  git("checkout", "-q", "main");
  assert.equal(bash("git push"), "ask", "plain push while on the default branch");
  assert.equal(bash("git push origin HEAD"), "ask");

  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: "key.pem", content: PRIVATE_KEY } }), "deny");
  assert.equal(decide({ tool_name: "Edit", tool_input: { file_path: "a.ts", new_string: `const key = "${AWS_KEY}";` } }), "deny");
  assert.equal(decide({ tool_name: "Edit", tool_input: { file_path: "a.ts", new_string: "const key = env.AWS_KEY;" } }), "allow");
  assert.equal(decide({ tool_name: "Read", tool_input: { file_path: ".env" } }), "allow", "Read is left to settings");
});

test("guard requires /review, and /security-audit for risky paths, before gh pr create", () => {
  const { dir, git, bash } = project();
  const mark = (name, sha) => writeFileSync(join(dir, git("rev-parse", "--git-path", name)), `${sha}\n`);
  assert.equal(bash("gh pr create --fill"), "deny");
  mark("agent-review", git("rev-parse", "HEAD"));
  assert.equal(bash("gh pr create --fill"), "allow");

  mkdirSync(join(dir, "src/routes"), { recursive: true });
  writeFileSync(join(dir, "src/routes/users.ts"), "export {};\n");
  git("add", ".");
  git("commit", "-qm", "feat: add users route");
  assert.equal(bash("gh pr create --fill"), "deny", "stale review marker");
  mark("agent-review", git("rev-parse", "HEAD"));
  const missingAudit = spawnSync(process.execPath, [join(dir, "scripts/checks/agent-guard.mjs")], {
    cwd: dir, input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "gh pr create" } }), encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  assert.match(missingAudit.stdout, /\/security-audit/);
  assert.doesNotMatch(missingAudit.stdout, /\/review and/);
  mark("agent-security-audit", git("rev-parse", "HEAD"));
  assert.equal(bash("gh pr create --fill"), "allow");
});

test("adopted repos observe: denies are logged, not enforced, and --report counts them", () => {
  const { guard, bash } = project({ ADOPT: true });
  assert.equal(bash("git commit --no-verify"), "allow");
  assert.equal(bash("cat .env"), "allow");
  assert.equal(bash("git push origin main"), "ask", "ask still asks");
  const report = guard({}, ["--report"]);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /1 {2}no-verify deny \(observe\)/);
  assert.match(report.stdout, /1 {2}push-default ask \(observe\)/);
});

for (const flags of [{ LEAN: true }, { GITHUB: false }, { TYPESCRIPT: false }]) {
  test(`guard renders without the PR gate where its skills or GitHub are absent (${JSON.stringify(flags)})`, () => {
    const { dir, bash } = project(flags);
    const source = readFileSync(join(dir, "scripts/checks/agent-guard.mjs"), "utf8");
    const gated = flags.TYPESCRIPT === false;
    assert.equal(source.includes("RISKY_PATHS"), gated);
    assert.equal(bash("gh pr create --fill"), gated ? "deny" : "allow");
    assert.equal(spawnSync(process.execPath, ["--check", join(dir, "scripts/checks/agent-guard.mjs")]).status, 0);
  });
}

test("settings register the guard and keep real env files out of the session", () => {
  const { dir } = project();
  const settings = JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8"));
  assert.equal(settings.hooks.PreToolUse[0].matcher, "Bash|Edit|Write");
  assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /agent-guard\.mjs/);
  assert.ok(settings.permissions.deny.includes("Read(./.env)"));
  assert.ok(!settings.permissions.deny.some((rule) => rule.includes(".env.example") || rule === "Read(./.env.*)"));
  assert.ok(settings.permissions.ask.includes("Bash(gh release create *)"));
});
