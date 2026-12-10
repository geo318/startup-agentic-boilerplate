#!/usr/bin/env node
// Shows the reviewer what was proven for a pull request's head commit, in one comment.
//
//   evidence.mjs publish [--remote origin] [--only review,proof] [--dry-run] [--quiet]
//       On the author's machine: packs the marks recorded for HEAD (review, security-audit,
//       proof, verify) and the /verify screenshots into one commit and pushes it to
//       refs/agent-evidence/<HEAD sha> on the remote. That ref is no branch: it is in no branch
//       list and never merges. The agent guard runs this when the agent pushes or opens a PR,
//       with the remote that push goes to; run it by hand after pushing from a terminal.
//       --only names the marks this setup records, so the comment lists no check it never runs. Does nothing when HEAD has no mark and no screenshot, or when
//       .claude/agent-guard.json has "off": ["evidence"]. The screenshots become readable by
//       everyone who can read the repository.
//   evidence.mjs comment [--print] [--require review,proof] [--remote origin]
//       In CI on a pull request: reads that ref for the PR's head commit and posts or updates
//       one comment. Says so when the newest evidence is for an older commit. Silent when the
//       PR has none, unless --require names marks the head commit must carry: then it fails.
//       A comment from before a rebase that dropped its commits is rewritten to say so.
//       --print writes the comment to stdout and posts nothing.
//
// Marks are written on the author's machine by the checks that earn them, and the guard blocks
// writing one by hand. This script only carries them to the PR; what CI ran itself is in the
// PR's checks. Runs under both Node and Bun; no dependencies.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const MARKS = [
  ["review", "Fresh review: a subagent that did not see the build reviewed the diff"],
  ["security-audit", "Security audit of the risky paths"],
  ["proof", "The changed tests fail without the change"],
  ["verify", "Used like a user (`/verify`)"],
];
const REF = "refs/agent-evidence";
const MARKER = "<!-- agent-evidence -->";
const IMAGE = /^\w[\w.-]*\.(?:png|jpe?g|webp|gif)$/i;
const MAX_SHOTS = 20;
const MAX_BYTES = 2 * 1024 * 1024;
const SHA = /^[0-9a-f]{40,64}$/;
// The evidence commit is ours, not the author's: no name or email of theirs goes into it.
const IDENTITY = {
  GIT_AUTHOR_NAME: "agent-evidence",
  GIT_AUTHOR_EMAIL: "agent-evidence@localhost",
  GIT_COMMITTER_NAME: "agent-evidence",
  GIT_COMMITTER_EMAIL: "agent-evidence@localhost",
};

function git(args, options = {}) {
  const result = spawnSync("git", args, { encoding: "utf8", ...options });
  return result.status === 0 ? result.stdout.trim() : null;
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function option(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

// What this machine holds for HEAD: which marks name it, and its screenshots.
function collect() {
  const head = git(["rev-parse", "HEAD"]);
  if (!head) {
    throw new Error("Not a git repository, or no commit yet.");
  }
  const gitPath = (name) => git(["rev-parse", "--path-format=absolute", "--git-path", name]) ?? "";
  const marks = {};
  for (const [name] of MARKS) {
    marks[name] = readText(gitPath(`agent-${name}`)).trim() === head;
  }
  const folder = join(gitPath("agent-evidence"), head.slice(0, 12));
  const skipped = [];
  const screenshots = [];
  for (const name of existsSync(folder) ? readdirSync(folder).sort() : []) {
    if (!IMAGE.test(name)) {
      skipped.push(`${name} (not an image name this carries)`);
    } else if (statSync(join(folder, name)).size > MAX_BYTES) {
      skipped.push(`${name} (over 2 MB)`);
    } else if (screenshots.length >= MAX_SHOTS) {
      skipped.push(`${name} (over ${MAX_SHOTS} files)`);
    } else {
      screenshots.push(name);
    }
  }
  return { head, marks, folder, screenshots, skipped };
}

function publish(args) {
  const quiet = args.includes("--quiet");
  const say = (text) => quiet || console.log(text);
  try {
    const off = JSON.parse(
      readText(join(git(["rev-parse", "--show-toplevel"]) ?? ".", ".claude", "agent-guard.json")) ||
        "{}",
    ).off;
    if (Array.isArray(off) && off.includes("evidence")) {
      say('Evidence is off: "off" names "evidence" in .claude/agent-guard.json.');
      return;
    }
  } catch {
    // An unreadable settings file turns nothing off.
  }
  const { head, marks: all, folder, screenshots, skipped } = collect();
  const only = (option(args, "--only") ?? "").split(",").filter((name) => Object.hasOwn(all, name));
  const marks = only.length > 0 ? Object.fromEntries(only.map((name) => [name, all[name]])) : all;
  const held = MARKS.map(([name]) => name).filter((name) => marks[name]);
  if (held.length === 0 && screenshots.length === 0) {
    say(`Nothing to publish: no mark and no screenshot for ${head.slice(0, 12)}.`);
    return;
  }
  const record = { evidence: 1, head, time: new Date().toISOString(), marks, screenshots };
  if (args.includes("--dry-run")) {
    console.log(JSON.stringify(record, null, 2));
    return;
  }
  // Built with plumbing: no checkout, no index and no branch of the working tree is touched.
  const entries = [
    [
      "evidence.json",
      git(["hash-object", "-w", "--stdin"], { input: `${JSON.stringify(record, null, 2)}\n` }),
    ],
    ...screenshots.map((name) => [name, git(["hash-object", "-w", "--", join(folder, name)])]),
  ];
  const listing = entries.map(([name, blob]) => `100644 blob ${blob}\t${name}\n`).join("");
  const tree = entries.every(([, blob]) => blob) ? git(["mktree"], { input: listing }) : null;
  const commit = tree
    ? git(["commit-tree", tree, "-m", `evidence for ${head}`], {
        env: { ...process.env, ...IDENTITY },
      })
    : null;
  if (!commit) {
    throw new Error("Could not write the evidence commit.");
  }
  const remote = option(args, "--remote") ?? "origin";
  // --no-verify: the pre-push checks are for code, and this push carries none.
  const push = spawnSync(
    "git",
    ["push", "--quiet", "--no-verify", "--force", remote, `${commit}:${REF}/${head}`],
    {
      encoding: "utf8",
    },
  );
  if (push.status !== 0) {
    throw new Error(`Could not push the evidence to ${remote}:\n${(push.stderr ?? "").trim()}`);
  }
  const shots = screenshots.length === 1 ? "1 screenshot" : `${screenshots.length} screenshots`;
  say(`Published evidence for ${head.slice(0, 12)}: ${held.join(", ") || "no marks"}; ${shots}.`);
  for (const item of skipped) {
    say(`  left out: ${item}`);
  }
}

// The evidence the remote holds for one commit, or null.
function fetchEvidence(remote, sha) {
  const ref = `${REF}/${sha}`;
  if (git(["fetch", "--quiet", "--no-tags", remote, `+${ref}:${ref}`]) === null) {
    return null;
  }
  let record;
  try {
    record = JSON.parse(git(["show", `${ref}:evidence.json`]) ?? "");
  } catch {
    return null;
  }
  if (record === null || typeof record !== "object" || record.head !== sha) {
    return null;
  }
  // The file list comes from the commit itself, never from what the JSON claims.
  const screenshots = (git(["ls-tree", "--name-only", ref]) ?? "")
    .split("\n")
    .filter((name) => IMAGE.test(name))
    .slice(0, MAX_SHOTS);
  const marks = {};
  for (const [name] of MARKS) {
    marks[name] = record.marks?.[name] === true;
  }
  // A setup that records fewer checks publishes only those: the others get no row.
  const named = MARKS.map(([name]) => name).filter(
    (name) =>
      record.marks !== null &&
      typeof record.marks === "object" &&
      Object.hasOwn(record.marks, name),
  );
  const rows = named.length > 0 ? named : MARKS.map(([name]) => name);
  const time =
    typeof record.time === "string" && !Number.isNaN(Date.parse(record.time)) ? record.time : null;
  return { sha, commit: git(["rev-parse", ref]), marks, rows, screenshots, time };
}

// The newest evidence among the PR's commits: for its head, or for an older commit.
function newestEvidence(remote, head, base) {
  const forHead = fetchEvidence(remote, head);
  if (forHead) {
    return { ...forHead, behind: 0 };
  }
  // Needs the PR's history (fetch-depth: 0); without it only the head commit is looked up.
  const commits = (
    git(["rev-list", "--max-count=200", head, ...(base ? [`^${base}`] : [])]) ?? ""
  ).split("\n");
  const published = new Set(
    (git(["ls-remote", remote, `${REF}/*`]) ?? "").split("\n").map((line) => line.split("/").pop()),
  );
  for (const [behind, sha] of commits.entries()) {
    if (behind > 0 && published.has(sha)) {
      const found = fetchEvidence(remote, sha);
      if (found) {
        return { ...found, behind };
      }
    }
  }
  return null;
}

function table(evidence) {
  const shots = evidence.screenshots.length;
  const rows = MARKS.filter(([name]) => evidence.rows.includes(name)).map(([name, label]) => {
    const extra =
      name === "verify" && shots > 0
        ? `, ${shots === 1 ? "1 screenshot" : `${shots} screenshots`}`
        : "";
    return `| ${label}${extra} | ${evidence.marks[name] ? "✅ recorded" : "not recorded"} |`;
  });
  return ["| Check | For this commit |", "| --- | --- |", ...rows].join("\n");
}

function gallery(evidence, server, repository) {
  if (evidence.screenshots.length === 0) {
    return "";
  }
  // Served from the evidence commit, so the pictures follow the repository's own access rules.
  const shots = evidence.screenshots.map(
    (name) =>
      `**${name}**\n\n![${name}](${server}/${repository}/blob/${evidence.commit}/${encodeURIComponent(name)}?raw=true)`,
  );
  return `\n\n<details open>\n<summary>Screenshots from /verify (${shots.length})</summary>\n\n${shots.join("\n\n")}\n\n</details>`;
}

function body({ evidence, head, required, server, repository }) {
  const short = (sha) => `\`${sha.slice(0, 7)}\``;
  const source =
    "Recorded on the author's machine by the checks themselves and carried here by `evidence.mjs`. A check that is not recorded was not needed for this change or was not run. What CI ran itself is in the checks on this pull request.";
  if (!evidence && required.length === 0) {
    // Only written over an earlier comment: its commits left the pull request.
    return `${MARKER}\n### No evidence for ${short(head)}\n\nThe evidence shown here before was for commits that are no longer in this pull request (the history was rewritten, or the evidence was removed). Nothing is recorded for the head commit: rerun the checks on it and push again.`;
  }
  if (!evidence) {
    return `${MARKER}\n### No evidence for ${short(head)}\n\nNo evidence was published for this pull request, and it needs: ${required.join(", ")}. Run the missing checks on the head commit and push again.`;
  }
  const when = evidence.time
    ? ` Recorded ${evidence.time.slice(0, 16).replace("T", " ")} UTC.`
    : "";
  if (evidence.behind > 0) {
    const commits = evidence.behind === 1 ? "1 commit" : `${evidence.behind} commits`;
    return `${MARKER}\n### Evidence is ${commits} behind\n\nThe newest evidence is for ${short(evidence.sha)}, and the head is ${short(head)}. Nothing below is proven for the head commit: rerun the checks on it and push again.\n\n<details>\n<summary>Evidence for ${short(evidence.sha)}</summary>\n\n${table(evidence)}\n\n</details>\n\n${source}${when}`;
  }
  return `${MARKER}\n### Evidence for ${short(head)}\n\n${table(evidence)}${gallery(evidence, server, repository)}\n\n${source}${when}`;
}

// `existingOnly`: rewrite the comment if the pull request has one, and never start one.
async function upsert(text, { api, repository, number, token, existingOnly = false }) {
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "user-agent": "agent-evidence",
  };
  const comments = `${api}/repos/${repository}/issues/${number}/comments`;
  let mine = null;
  for (let page = 1; page <= 10 && mine === null; page += 1) {
    const response = await fetch(`${comments}?per_page=100&page=${page}`, { headers });
    if (!response.ok) {
      throw new Error(`GitHub answered ${response.status} when listing the comments.`);
    }
    const list = await response.json();
    mine =
      list.find((comment) => typeof comment.body === "string" && comment.body.startsWith(MARKER)) ??
      null;
    if (list.length < 100) {
      break;
    }
  }
  if (mine?.body === text) {
    return "unchanged";
  }
  if (!mine && existingOnly) {
    return "absent";
  }
  const response = await fetch(
    mine ? `${api}/repos/${repository}/issues/comments/${mine.id}` : comments,
    {
      method: mine ? "PATCH" : "POST",
      headers,
      body: JSON.stringify({ body: text }),
    },
  );
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} when writing the comment.`);
  }
  return mine ? "updated" : "posted";
}

async function comment(args) {
  const env = process.env;
  const event = JSON.parse(readText(env.GITHUB_EVENT_PATH ?? "") || "{}").pull_request ?? {};
  const head = env.EVIDENCE_HEAD ?? event.head?.sha ?? "";
  const number = Number(env.EVIDENCE_PR ?? event.number);
  if (!SHA.test(head) || !Number.isInteger(number)) {
    throw new Error("Not a pull request run: no head commit and number in GITHUB_EVENT_PATH.");
  }
  const base = SHA.test(event.base?.sha ?? "") ? event.base.sha : null;
  const required = (option(args, "--require") ?? "")
    .split(",")
    .filter((name) => MARKS.some(([mark]) => mark === name));
  const evidence = newestEvidence(option(args, "--remote") ?? "origin", head, base);
  const missing = required.filter((name) => !(evidence?.behind === 0 && evidence.marks[name]));

  // With nothing to show, an earlier comment may still claim evidence for commits a rebase
  // dropped: that one is rewritten, and a pull request that never had a comment stays quiet.
  const stale = !evidence && missing.length === 0;
  const text = body({
    evidence,
    head,
    required,
    server: env.GITHUB_SERVER_URL ?? "https://github.com",
    repository: env.GITHUB_REPOSITORY ?? "",
  });
  const nothing = `No evidence published for ${head.slice(0, 12)} or the commits before it in this pull request.`;
  if (args.includes("--print")) {
    console.log(stale ? nothing : text);
  } else {
    if (env.GITHUB_STEP_SUMMARY && !stale) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
    }
    try {
      const done = await upsert(text, {
        api: env.GITHUB_API_URL ?? "https://api.github.com",
        repository: env.GITHUB_REPOSITORY,
        number,
        token: env.GITHUB_TOKEN,
        existingOnly: stale,
      });
      console.log(done === "absent" ? nothing : `Evidence comment ${done}.`);
    } catch (error) {
      // A token that cannot comment (a fork, a read-only token) must not fail the job.
      console.log(
        stale
          ? `${nothing} An earlier comment could not be checked: ${error.message}`
          : `Evidence comment not written: ${error.message} It is in the job summary.`,
      );
    }
  }
  if (missing.length > 0) {
    console.error(`Missing for the head commit ${head.slice(0, 12)}: ${missing.join(", ")}.`);
    process.exit(1);
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "publish") {
    publish(args);
  } else if (command === "comment") {
    await comment(args);
  } else {
    console.error(
      "usage: evidence.mjs publish [--remote origin] [--only review,proof] [--dry-run] [--quiet]\n       evidence.mjs comment [--print] [--require review,proof] [--remote origin]",
    );
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
