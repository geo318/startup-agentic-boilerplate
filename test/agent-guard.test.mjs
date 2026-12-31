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
    ['cat ".env"', "deny"],
    ["cat '.env'", "deny"],
    ['git push origin "main"', "ask"],
    ['git commit "--no-verify"', "deny"],
    ['git commit -m "wip; cat .env && git push origin main"', "allow"],
    ['echo "git push --no-verify"', "allow"],
    ["# don't skip hooks\ngit push origin main", "ask"],
    ["echo it's fine; git push origin main", "ask"],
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

test("guard requires /review, and /security-audit for risky paths, before a PR opens", () => {
  const { dir, git, guard, bash } = project();
  const markHead = (name) => guard({}, ["--mark", name]);
  const markProof = () => writeFileSync(git("rev-parse", "--path-format=absolute", "--git-path", "agent-proof"), `${git("rev-parse", "HEAD")}\n`);
  const commit = (path, message) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), `// ${message}\n`);
    git("add", ".");
    git("commit", "-qm", message);
  };
  commit("docs/notes.md", "docs: notes");
  assert.equal(bash("gh pr create --fill"), "allow", "docs-only branches (the docs-audit routine) need no review");

  commit("src/app.ts", "feat: app");
  assert.equal(bash("gh pr create --fill"), "deny");
  assert.equal(bash("gh stack submit"), "deny", "gh stack opens PRs too");
  writeFileSync(join(dir, "src/app.ts"), "// dirty\n");
  const dirty = markHead("review");
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /Commit the checked changes first/);
  git("checkout", "--", "src/app.ts");
  assert.equal(markHead("review").status, 0);
  assert.equal(markHead("other").status, 1, "unknown marks are refused");
  const noProof = guard({ tool_name: "Bash", tool_input: { command: "gh pr create" } });
  assert.match(noProof.stdout, /test-proof\.mjs --mark/, "a code change needs its tests proven");
  markProof();
  assert.equal(bash("gh pr create --fill"), "allow");

  commit("src/routes/users.ts", "feat: add users route");
  assert.equal(bash("gh pr create --fill"), "deny", "stale review mark");
  markHead("review");
  const missingAudit = guard({ tool_name: "Bash", tool_input: { command: "gh pr create" } });
  assert.match(missingAudit.stdout, /needs \/security-audit/);
  assert.doesNotMatch(missingAudit.stdout, /needs \/review/);
  markHead("security-audit");
  markProof();
  assert.equal(bash("gh pr create --fill"), "allow");

  // The project's own list, kept out of the synced script.
  const own = (riskyPaths) => {
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude/agent-guard.json"), JSON.stringify({ riskyPaths }));
    git("add", ".");
    git("commit", "-qm", "chore: risky paths");
    markHead("review");
    markProof();
    return guard({ tool_name: "Bash", tool_input: { command: "gh pr create" } }).stdout;
  };
  assert.equal(own(["(^|/)billing/"]), "", "routes are not on this project's list");
  assert.match(own(["(^|/)app\\.ts$"]), /needs \/security-audit/);
  assert.match(own(["("]), /needs \/security-audit/, "a broken pattern keeps the default list");
});

test("guard judges git state in the worktree the command runs in, and logs to the shared git dir", () => {
  const { dir, git, guard, decide } = project();
  git("checkout", "-q", "main");
  const tree = join(dir, ".worktrees/task");
  git("worktree", "add", "-q", tree, "-b", "feat/task");
  const push = (command, cwd) => decide({ tool_name: "Bash", cwd, tool_input: { command } });
  assert.equal(push("git push", dir), "ask", "main checkout is on the default branch");
  assert.equal(push("git push", tree), "allow", "the worktree is on its own branch");
  assert.equal(push(`cd ${tree} && git push`, dir), "allow", "cd is followed");
  assert.equal(push(`git -C ${tree} push`, dir), "allow", "-C is followed");
  assert.equal(push(`cd "${tree}" && git push`, dir), "allow", "a quoted cd path is followed");
  assert.equal(push(`git -C '${tree}' push`, dir), "allow", "a quoted -C path is followed");
  assert.equal(push("cd .. && git push origin main", tree), "ask");
  mkdirSync(join(tree, "src"));
  writeFileSync(join(tree, "src/app.ts"), "export {};\n");
  spawnSync("git", ["add", "."], { cwd: tree });
  spawnSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.test", "commit", "-qm", "feat: app"], { cwd: tree });
  assert.equal(push("gh pr create", tree), "deny");
  const mark = spawnSync(process.execPath, [join(tree, "scripts/checks/agent-guard.mjs"), "--mark", "review"], { cwd: tree, encoding: "utf8" });
  assert.equal(mark.status, 0, mark.stderr);
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: tree, encoding: "utf8" }).stdout.trim();
  const proof = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "agent-proof"], { cwd: tree, encoding: "utf8" }).stdout.trim();
  writeFileSync(proof, `${head}\n`);
  assert.equal(push("gh pr create", tree), "allow", "the marks written in the worktree are read there");
  const report = guard({}, ["--report"]);
  assert.match(report.stdout, /push-default ask/);
  assert.match(report.stdout, /pr-without-review deny/);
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
    assert.equal(source.includes("--mark"), gated);
    assert.equal(source.includes("function gitPath"), gated, "no helper renders without its user");
    const settings = readFileSync(join(dir, ".claude/settings.json"), "utf8");
    assert.equal(settings.includes("agent-guard.mjs --mark"), gated);
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/app.ts"), "export {};\n");
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.test", "commit", "-qm", "feat: app"], { cwd: dir });
    assert.equal(bash("gh pr create --fill"), gated ? "deny" : "allow");
    assert.equal(spawnSync(process.execPath, ["--check", join(dir, "scripts/checks/agent-guard.mjs")]).status, 0);
  });
}

test("settings register the guard and keep real env files out of the session", () => {
  const { dir } = project();
  const settings = JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8"));
  assert.equal(settings.hooks.PreToolUse[0].matcher, "Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__.*");
  assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /agent-guard\.mjs/);
  assert.ok(settings.permissions.deny.includes("Read(./.env)"));
  assert.ok(!settings.permissions.deny.some((rule) => rule.includes(".env.example") || rule === "Read(./.env.*)"));
  assert.ok(settings.permissions.ask.includes("Bash(gh release create *)"));
});

test("review skills tell the session to record marks only where the guard ships", () => {
  for (const [flags, expected] of [[{}, true], [{ CLAUDE_CODE: false }, false], [{ GITHUB: false }, false]]) {
    const { dir } = project(flags);
    assert.equal(readFileSync(join(dir, ".agents/skills/review/SKILL.md"), "utf8").includes("--mark review"), expected, JSON.stringify(flags));
    assert.equal(readFileSync(join(dir, ".agents/skills/security-audit/SKILL.md"), "utf8").includes("--mark security-audit"), expected);
  }
});

test("the weekly summary shows once a week from the log, counts Stop-hook send-backs, and can be turned off", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
  const { dir, guard, bash } = project();
  const marker = join(dir, ".git/agent-guard.summary");
  const log = join(dir, ".git/agent-guard.log");
  const weekly = () => {
    const result = guard({ hook_event_name: "SessionStart", source: "startup" }, ["--weekly"]);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout === "" ? null : JSON.parse(result.stdout).systemMessage;
  };
  assert.equal(bash("git commit --no-verify -m wip"), "deny");
  assert.equal(bash("git push origin main"), "ask");
  const line = (time, rule, decision, mode = "strict") => `${JSON.stringify({ time: typeof time === "string" ? time : ago(time), rule, decision, mode })}\n`;
  // One send-back with two failed checks: the Stop hook writes both rules with one timestamp.
  const twoChecks = ago(2);
  writeFileSync(log, readFileSync(log, "utf8") + line(1, "untested-edit", "block") + line(twoChecks, "lint", "block") + line(twoChecks, "typecheck", "block") + line(30, "env-read", "deny") + line(1, "secret", "deny", "observe"));

  assert.equal(weekly(), null, "the first week starts at setup");
  writeFileSync(marker, `${ago(8)}\n`);
  const message = weekly();
  assert.match(message, /^agent-guard, last 7 days: sent the agent back 2 times \(lint 1, typecheck 1, untested-edit 1\); denied 1 command or edit \(no-verify 1\); asked before 1 risky action \(push-default 1\); would have denied 1 command or edit \(secret 1\)\./);
  assert.doesNotMatch(message, /env-read/);
  assert.equal(message.match(/github\.com\/geo318\/startup-agentic-boilerplate/g).length, 1);
  assert.equal(weekly(), null, "once a week");
  assert.match(guard({}, ["--summary"]).stdout, /^agent-guard, last 7 days: sent the agent back 2 times/);

  writeFileSync(marker, `${ago(8)}\n`);
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude/agent-guard.json"), JSON.stringify({ off: ["weekly-summary"] }));
  assert.equal(weekly(), null, "turned off in .claude/agent-guard.json");

  const empty = project();
  assert.match(empty.guard({}, ["--summary"]).stdout, /^No guard decisions in the last 7 days\.$/m);
  const settings = JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8"));
  assert.equal(settings.hooks.SessionStart[0].matcher, "startup");
  assert.match(settings.hooks.SessionStart[0].hooks[0].command, /agent-guard\.mjs" --weekly$/);
  assert.ok(settings.permissions.allow.some((rule) => rule.endsWith("agent-guard.mjs --summary)")));
});

test("preserve-work asks before discards, including delegated edits, but allows inspection", () => {
  const { bash, decide, dir, git } = project({ ADOPT: true });
  for (const command of [
    "rtk git reset --hard HEAD", "git -C . clean -fdx", "git stash drop",
    "git worktree remove --force ../x", "git rm -f app.ts", "echo {} > .claude/settings.json", "rtk proxy /bin/rm -f notes.txt", "find src -delete",
    "bash -lc 'git reset --hard'", "git status && rm app.ts",
  ]) assert.equal(bash(command), "ask", command);
  for (const command of ["git diff", "git restore --staged app.ts", "git clean -ndx",
    "git checkout -b feat/test", "echo 'rm app.ts'", "rm -rf dist"]) {
    assert.equal(bash(command), "allow", command);
  }
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "dist/source.js"), "important");
  git("add", "-f", "dist/source.js");
  assert.equal(bash("rm -rf dist"), "ask");
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: "dist/source.js", content: "" } }), "ask");
  const edit = (file_path, old_string, new_string) => decide({
    agent_id: "worker", tool_name: "Edit", tool_input: { file_path, old_string, new_string },
  });
  assert.equal(edit("app.ts", "a()", "b()"), "allow");
  assert.equal(edit("app.ts", "a()", ""), "ask");
  assert.equal(edit("app.test.ts", "expect(value).toBe(1)", "// fine"), "ask");
  assert.equal(edit(".claude/settings.json", "a", "b"), "ask");
});

test("routine local steps caution the agent once, and never hide something that must ask", () => {
  const { bash, guard, git } = project({ ADOPT: true });
  const run = (command, extra = {}) => {
    const { stdout } = guard({ session_id: "s", tool_name: "Bash", tool_input: { command }, ...extra });
    return stdout === "" ? null : JSON.parse(stdout).hookSpecificOutput;
  };
  for (const command of ["git checkout -- .", "git checkout -f main", "git switch --discard-changes main",
    "git restore src/app.ts", "git branch -D old", "git rm app.ts", "echo x > AGENTS.md", "cp a AGENTS.md"]) {
    const first = run(command);
    assert.equal(first?.permissionDecision, "deny", command);
    assert.match(first.permissionDecisionReason, /do not ask the user.*same command again/, command);
    assert.equal(run(command), null, `${command} goes through the second time`);
  }
  assert.equal(run("git checkout -- .", { agent_id: "worker" })?.permissionDecision, "deny", "each agent gets its own caution");
  assert.equal(run("git checkout main"), null);
  const described = (description) => run("git restore .", { tool_input: { command: "git restore .", description } });
  assert.equal(described("Discard")?.permissionDecision, "deny");
  assert.equal(described("Discard again"), null, "a new description is still the same command");
  for (const command of ["git restore .claude/settings.json", "git reset --hard > AGENTS.md", "git checkout -- . && git push origin main"]) {
    assert.equal(bash(command), "ask", command);
    assert.equal(bash(command), "ask", `${command} asks every time`);
  }
  assert.equal(git("status", "--porcelain"), "", "the record stays out of the working tree");
});

test("repo hooks protect the main session and check each worker against its own starting point", () => {
  const { dir, git } = project();
  const hook = (config, event, extra) => {
    const { hooks } = JSON.parse(readFileSync(join(root, config), "utf8"));
    const command = hooks[event][0].hooks[0].command;
    return spawnSync("sh", ["-c", command], {
      cwd: root, env: { ...process.env, CLAUDE_PROJECT_DIR: root }, encoding: "utf8",
      input: JSON.stringify({ hook_event_name: event, session_id: "s", cwd: dir, ...extra }),
    });
  };
  const claude = ".claude/settings.json";
  const codex = ".codex/hooks.json";
  const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
  const decision = (config, command) => JSON.parse(hook(config, "PreToolUse", bash(command)).stdout).hookSpecificOutput.permissionDecision;
  assert.equal(decision(claude, "git reset --hard"), "ask");
  assert.equal(decision(codex, "rtk rm README.md"), "deny");
  assert.equal(decision(codex, "cat /dev/null > README.md"), "deny");
  git("rm", "README.md");
  const worker = { agent_id: "worker" };
  assert.equal(hook(claude, "PreToolUse", { ...worker, ...bash("git diff") }).status, 0);
  assert.equal(hook(claude, "SubagentStop", worker).status, 0);
  git("rm", "AGENTS.md");
  const loss = hook(claude, "SubagentStop", worker);
  assert.equal(loss.status, 2);
  assert.match(loss.stderr, /AGENTS.md/);
  assert.doesNotMatch(loss.stderr, /README.md/);
  assert.match(hook(codex, "Stop").stderr, /README.md/);
});
