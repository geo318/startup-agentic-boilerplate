// evidence.mjs carries the marks and /verify screenshots of a commit to one comment on its PR.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

// A rendered project on a feature branch, with a bare repository as its `origin`.
function project(flags = {}) {
  const dir = temp("evidence-");
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.flags = { ...answers.flags, HAS_UI: true, ...flags };
  const answersPath = join(temp("evidence-answers-"), "answers.json");
  writeFileSync(answersPath, JSON.stringify(answers));
  const render = spawnSync(process.execPath, [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersPath, "--target", dir], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const origin = temp("evidence-origin-");
  spawnSync("git", ["init", "-q", "--bare", origin]);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", origin);
  const commit = (message) => {
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  const base = commit("fixture");
  git("push", "-q", "--no-verify", "origin", "main");
  git("checkout", "-qb", "feat/work");
  const gitDir = (name) => git("rev-parse", "--path-format=absolute", "--git-path", name);
  const mark = (name, sha) => writeFileSync(gitDir(`agent-${name}`), `${sha}\n`);
  const shot = (sha, name, bytes = PNG) => {
    mkdirSync(join(gitDir("agent-evidence"), sha.slice(0, 12)), { recursive: true });
    writeFileSync(join(gitDir("agent-evidence"), sha.slice(0, 12), name), bytes);
  };
  const change = (text) => {
    writeFileSync(join(dir, "app.ts"), text);
    return commit(`feat: ${text.trim()}`);
  };
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [join(dir, "scripts/checks/evidence.mjs"), ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } });
  // What a pull_request run hands the script.
  const event = (head, number = 7) => {
    const path = join(temp("evidence-event-"), "event.json");
    writeFileSync(path, JSON.stringify({ pull_request: { number, head: { sha: head }, base: { sha: base } } }));
    return { GITHUB_EVENT_PATH: path, GITHUB_REPOSITORY: "acme/app", GITHUB_STEP_SUMMARY: "" };
  };
  const remoteRefs = () => spawnSync("git", ["ls-remote", origin, "refs/agent-evidence/*"], { encoding: "utf8" }).stdout;
  return { dir, origin, git, mark, shot, change, run, event, remoteRefs };
}

test("publish packs HEAD's marks and screenshots into a ref that is no branch, and nothing when there is nothing", () => {
  const { dir, origin, git, mark, shot, change, run, remoteRefs } = project();
  const head = change("export const a = 1;\n");

  const nothing = run(["publish"]);
  assert.equal(nothing.status, 0, nothing.stderr);
  assert.match(nothing.stdout, /Nothing to publish/);
  assert.equal(remoteRefs(), "");

  mark("review", head);
  mark("proof", head);
  mark("verify", "0".repeat(40)); // a mark for another commit proves nothing about this one
  shot(head, "cart-empty.png");
  shot(head, "cart-full.png");
  shot(head, "notes.txt", "not a picture");
  shot(head, "huge.png", Buffer.alloc(2 * 1024 * 1024 + 1));

  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude/agent-guard.json"), JSON.stringify({ off: ["evidence"] }));
  assert.match(run(["publish"]).stdout, /Evidence is off/);
  assert.equal(remoteRefs(), "", "turned off: nothing leaves the machine");
  writeFileSync(join(dir, ".claude/agent-guard.json"), JSON.stringify({ off: [] }));

  const dry = run(["publish", "--dry-run"]);
  assert.deepEqual(JSON.parse(dry.stdout).marks, { review: true, "security-audit": false, proof: true, verify: false });
  assert.equal(remoteRefs(), "", "a dry run pushes nothing");

  const status = git("status", "--porcelain");
  const published = run(["publish"]);
  assert.equal(published.status, 0, published.stderr);
  assert.match(published.stdout, /Published evidence for .*: review, proof; 2 screenshots\./);
  assert.match(published.stdout, /left out: huge\.png \(over 2 MB\)/);
  assert.match(published.stdout, /left out: notes\.txt/);
  assert.equal(git("status", "--porcelain"), status, "the working tree and index are untouched");
  assert.equal(git("rev-parse", "--abbrev-ref", "HEAD"), "feat/work");

  assert.match(remoteRefs(), new RegExp(`\\trefs/agent-evidence/${head}\\n$`));
  const inOrigin = (...args) => spawnSync("git", ["--git-dir", origin, ...args], { encoding: "utf8" }).stdout;
  assert.equal(inOrigin("for-each-ref", "--format=%(refname)", "refs/heads").trim(), "refs/heads/main", "the evidence is not a branch");
  assert.deepEqual(inOrigin("ls-tree", "--name-only", `refs/agent-evidence/${head}`).trim().split("\n"), ["cart-empty.png", "cart-full.png", "evidence.json"]);
  const record = JSON.parse(inOrigin("show", `refs/agent-evidence/${head}:evidence.json`));
  assert.equal(record.head, head);
  assert.deepEqual(record.screenshots, ["cart-empty.png", "cart-full.png"]);
  assert.doesNotMatch(inOrigin("log", "-1", "--format=%an %ae %cn %ce", `refs/agent-evidence/${head}`), /Fixture|example\.test/, "the author's identity stays out");

  // Publishing again for the same commit (a mark recorded later) replaces the ref.
  mark("verify", head);
  assert.equal(run(["publish", "--quiet"]).stdout, "");
  assert.equal(JSON.parse(inOrigin("show", `refs/agent-evidence/${head}:evidence.json`)).marks.verify, true);
  assert.ok(existsSync(join(dir, ".github/workflows/evidence.yml")));
});

test("the comment shows the head commit's marks and screenshots, and says when the evidence is behind", () => {
  const { git, mark, shot, change, run, event } = project();
  const first = change("export const a = 1;\n");

  const none = run(["comment", "--print"], event(first));
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /^No evidence published for /, "a PR without evidence gets no comment");

  mark("review", first);
  mark("proof", first);
  mark("verify", first);
  shot(first, "cart-empty.png");
  assert.equal(run(["publish", "--quiet"]).status, 0);
  const evidenceCommit = git("ls-remote", "origin", `refs/agent-evidence/${first}`).split("\t")[0];

  const current = run(["comment", "--print"], event(first));
  assert.equal(current.status, 0, current.stderr);
  assert.match(current.stdout, /^<!-- agent-evidence -->\n### Evidence for `[0-9a-f]{7}`\n/);
  assert.match(current.stdout, /\| Fresh review: .* \| ✅ recorded \|/);
  assert.match(current.stdout, /\| Security audit of the risky paths \| not recorded \|/);
  assert.match(current.stdout, /\| Used like a user \(`\/verify`\), 1 screenshot \| ✅ recorded \|/);
  assert.ok(current.stdout.includes(`![cart-empty.png](https://github.com/acme/app/blob/${evidenceCommit}/cart-empty.png?raw=true)`));

  // A fix commit pushed without rerunning the checks: the evidence no longer covers the head.
  const second = change("export const a = 2;\n");
  const third = change("export const a = 3;\n");
  const behind = run(["comment", "--print"], event(third));
  assert.match(behind.stdout, /### Evidence is 2 commits behind/);
  assert.match(behind.stdout, new RegExp(`newest evidence is for \`${first.slice(0, 7)}\`, and the head is \`${third.slice(0, 7)}\``));
  assert.match(behind.stdout, /Nothing below is proven for the head commit/);
  assert.doesNotMatch(behind.stdout, /raw=true/, "stale screenshots are not shown as if they were current");
  assert.match(run(["comment", "--print"], event(second)).stdout, /### Evidence is 1 commit behind/);

  // --require turns a missing mark on the head commit into a failed job.
  const required = run(["comment", "--print", "--require", "review,security-audit"], event(first));
  assert.equal(required.status, 1);
  assert.match(required.stderr, /Missing for the head commit .*: security-audit\./);
  assert.equal(run(["comment", "--print", "--require", "review,proof"], event(first)).status, 0);
  const stale = run(["comment", "--print", "--require", "review"], event(third));
  assert.equal(stale.status, 1, "evidence for an older commit does not satisfy --require");
});

test("--require fails and comments on a pull request that published nothing", () => {
  const { change, run, event } = project();
  const head = change("export const a = 1;\n");
  const result = run(["comment", "--print", "--require", "review"], event(head));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /### No evidence for `[0-9a-f]{7}`/);
  assert.match(result.stdout, /it needs: review\./);
});

test("the comment trusts the commit's files, not what evidence.json claims", () => {
  const { git, origin, change, run, event } = project();
  const head = change("export const a = 1;\n");
  // A hand-made evidence commit: the JSON names a file outside the tree and carries markup.
  const blob = (input) => spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: origin, input, encoding: "utf8" }).stdout.trim();
  const record = { evidence: 1, head, time: "<img src=x>", marks: { review: "yes", proof: true }, screenshots: ["../../etc/passwd", "x.png)](https://evil.example/"] };
  const tree = spawnSync("git", ["mktree"], {
    cwd: origin,
    input: `100644 blob ${blob(JSON.stringify(record))}\tevidence.json\n100644 blob ${blob("x")}\tok.png\n100644 blob ${blob("x")}\tbad name).png\n`,
    encoding: "utf8",
  }).stdout.trim();
  const commit = spawnSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.test", "commit-tree", tree, "-m", "forged"], { cwd: origin, encoding: "utf8" }).stdout.trim();
  spawnSync("git", ["update-ref", `refs/agent-evidence/${head}`, commit], { cwd: origin });
  git("fetch", "-q", "origin");

  const result = run(["comment", "--print"], event(head));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\| Fresh review: .* \| not recorded \|/, "only a true boolean counts as a mark");
  assert.match(result.stdout, /\| The changed tests fail without the change \| ✅ recorded \|/);
  assert.match(result.stdout, /!\[ok\.png\]/);
  assert.doesNotMatch(result.stdout, /passwd|evil\.example|bad name|<img/);
});

test("in CI the comment is posted once, updated in place, rewritten after a rebase, and a token that cannot comment does not fail the job", async () => {
  const { git, mark, change, run, event, dir } = project();
  const head = change("export const a = 1;\n");
  mark("review", head);
  assert.equal(run(["publish", "--quiet"]).status, 0);

  const calls = [];
  let comments = [{ id: 1, body: "unrelated" }];
  let refuse = false;
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      calls.push(`${request.method} ${request.url}`);
      response.setHeader("content-type", "application/json");
      if (request.headers.authorization !== "Bearer test-token" || (refuse && request.method !== "GET")) {
        response.statusCode = 403;
        return response.end("{}");
      }
      if (request.method === "POST") comments.push({ id: 2, body: JSON.parse(text).body });
      if (request.method === "PATCH") comments = comments.map((comment) => (comment.id === 2 ? { ...comment, body: JSON.parse(text).body } : comment));
      response.end(JSON.stringify(request.method === "GET" ? comments : {}));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const summary = join(temp("evidence-summary-"), "summary.md");
  // Async: the server above lives in this process, so a blocking spawn would never be answered.
  const post = (sha) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [join(dir, "scripts/checks/evidence.mjs"), "comment"], {
        cwd: dir,
        env: { ...process.env, ...event(sha), GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_TOKEN: "test-token", GITHUB_STEP_SUMMARY: summary },
      });
      let stdout = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.on("close", (status) => resolve({ status, stdout, calls: calls.splice(0) }));
    });
  try {
    const first = await post(head);
    assert.equal(first.status, 0, first.stdout);
    assert.match(first.stdout, /Evidence comment posted\./);
    assert.deepEqual(first.calls, ["GET /repos/acme/app/issues/7/comments?per_page=100&page=1", "POST /repos/acme/app/issues/7/comments"]);
    assert.match(comments[1].body, /^<!-- agent-evidence -->\n### Evidence for /);
    assert.match(readFileSync(summary, "utf8"), /### Evidence for /);

    const again = await post(head);
    assert.match(again.stdout, /Evidence comment unchanged\./);
    assert.equal(again.calls.length, 1, "an unchanged comment is not rewritten");

    const next = change("export const a = 2;\n");
    const updated = await post(next);
    assert.match(updated.stdout, /Evidence comment updated\./);
    assert.equal(updated.calls[1], "PATCH /repos/acme/app/issues/comments/2");
    assert.match(comments[1].body, /### Evidence is 1 commit behind/);
    assert.equal(comments.length, 2, "one comment per pull request");

    refuse = true;
    mark("review", next);
    assert.equal(run(["publish", "--quiet"]).status, 0);
    const refused = await post(next);
    assert.equal(refused.status, 0);
    assert.match(refused.stdout, /Evidence comment not written: GitHub answered 403/);

    // A rebase drops every commit that had evidence: the comment must stop vouching for them.
    refuse = false;
    git("checkout", "-qB", "feat/work", "main");
    const rebased = change("export const a = 3;\n");
    const dropped = await post(rebased);
    assert.equal(dropped.status, 0);
    assert.match(dropped.stdout, /Evidence comment updated\./);
    assert.equal(dropped.calls[1], "PATCH /repos/acme/app/issues/comments/2");
    assert.match(comments[1].body, /^<!-- agent-evidence -->\n### No evidence for /);
    assert.match(comments[1].body, /no longer in this pull request/);
    assert.doesNotMatch(comments[1].body, /recorded \|/);

    // A pull request that never had a comment gets none for having no evidence.
    comments = [{ id: 1, body: "unrelated" }];
    const quiet = await post(rebased);
    assert.equal(quiet.status, 0);
    assert.match(quiet.stdout, /No evidence published for /);
    assert.deepEqual(quiet.calls, ["GET /repos/acme/app/issues/7/comments?per_page=100&page=1"]);
    assert.equal(comments.length, 1);
  } finally {
    server.close();
  }
});

test("the guard publishes when the agent pushes or opens a PR, to the remote the push names, and never on a dry run", () => {
  const { dir, git, mark, change, remoteRefs } = project();
  const head = change("export const a = 1;\n");
  const guard = (command) =>
    spawnSync(process.execPath, [join(dir, "scripts/checks/agent-guard.mjs")], {
      cwd: dir, input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: dir }), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    });
  const fork = temp("evidence-fork-");
  spawnSync("git", ["init", "-q", "--bare", fork]);
  git("remote", "add", "fork", fork);
  const forkRefs = () => spawnSync("git", ["ls-remote", fork, "refs/agent-evidence/*"], { encoding: "utf8" }).stdout;
  const ref = new RegExp(`refs/agent-evidence/${head}`);

  mark("review", head);
  assert.equal(guard("git status").stdout, "");
  assert.match(guard("gh pr create --fill").stdout, /needs .*test-proof\.mjs --mark/, "a PR that is still blocked publishes nothing");
  for (const dry of ["git push --dry-run origin feat/work", "git push -n fork feat/work", "git push -un origin feat/work"]) {
    assert.equal(guard(dry).stdout, "");
  }
  assert.match(guard("git push --no-verify fork feat/work").stdout, /"deny"/, "a push the guard refuses publishes nothing");
  assert.match(guard("git push --force fork feat/work").stdout, /"ask"/, "a push the person has not answered for yet publishes nothing");
  assert.equal(remoteRefs() + forkRefs(), "", "nothing left the machine for a blocked PR, a dry run, a refused push or a question");

  assert.equal(guard("git push -u fork feat/work").stdout, "");
  assert.match(forkRefs(), ref, "the evidence goes where the push goes");
  assert.equal(remoteRefs(), "", "and not to origin");

  // No remote in the command: git's own choice, the branch's push remote before `origin`.
  const other = change("export const a = 2;\n");
  mark("review", other);
  git("config", "branch.feat/work.pushRemote", "fork");
  assert.equal(guard("git push").stdout, "");
  assert.match(forkRefs(), new RegExp(`refs/agent-evidence/${other}`));
  assert.equal(remoteRefs(), "");
  git("config", "--unset", "branch.feat/work.pushRemote");
  assert.equal(guard("git push -o ci.skip").stdout, "");
  assert.match(remoteRefs(), new RegExp(`refs/agent-evidence/${other}`), "an option's value is not the remote");

  const third = change("export const a = 3;\n");
  mark("review", third);
  mark("proof", third);
  assert.equal(guard("gh pr create --fill").stdout, "", "every mark is on HEAD: the PR may open");
  assert.match(remoteRefs(), new RegExp(`refs/agent-evidence/${third}`));

  // A pre-push hook cannot tell a dry run from a push, so it publishes nothing.
  assert.doesNotMatch(readFileSync(join(dir, ".githooks/pre-push"), "utf8"), /evidence/);
  assert.ok(JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8")).permissions.allow.includes("Bash(node scripts/checks/evidence.mjs publish)"));
  assert.match(readFileSync(join(dir, "context/standards/delivery.md"), "utf8"), /Evidence comment/);
  assert.equal(git("rev-parse", "--abbrev-ref", "HEAD"), "feat/work");

  const lean = project({ LEAN: true }).dir;
  assert.equal(existsSync(join(lean, "scripts/checks/evidence.mjs")), false);
  assert.equal(existsSync(join(lean, ".github/workflows/evidence.yml")), false);
  assert.doesNotMatch(readFileSync(join(lean, "scripts/checks/agent-guard.mjs"), "utf8"), /evidence\.mjs/);
  const local = project({ GITHUB: false }).dir;
  assert.equal(existsSync(join(local, "scripts/checks/evidence.mjs")), false);
});
