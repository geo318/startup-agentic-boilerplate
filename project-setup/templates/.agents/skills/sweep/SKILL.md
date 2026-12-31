---
name: sweep
description: Clean up leftover project processes, stale local caches, unused Git worktrees, and merged or stale branches. Use when asked to sweep or reclaim local disk space, or when diagnosing abandoned development resources.
---

# Sweep

Inspect the current project, identify disposable resources, then clean up verified candidates.
A sweep request authorizes the safe cleanup below; report uncertain candidates without deleting
or stopping them. This skill uses existing OS, Git, and project tools directly.

## Keeping the disk free

Each worktree installs its own dependencies and build output, up to several GB, and nothing
else removes them. These keep that in check without anyone running this skill:

- The `prepare` script in `package.json` runs `scripts/git/sweep.mjs --auto`, so an install,
  including the one in a new worktree, deletes `node_modules`, `.venv`, `.next`, `.turbo` and
  `Pods` from worktrees untouched for 24 hours, and `.next` from the primary checkout after 72.
  Code, `.env` files, branches and uncommitted work stay, and it never removes a worktree.
- With Bun it also deletes package versions nothing links to from `node_modules/.bun`, which Bun
  never removes. Restart a dev server that was running during an install.
- It also deletes this repository's old Docker images: ones tagged with one of its commits
  (`app:<sha>`), except the newest of each name, and untagged ones whose
  `org.opencontainers.image.revision` label is such a commit. Images without either stay, since
  nothing proves whose they are. An image under 24 hours old, or used by any container, even a stopped one,
  stays. It never touches containers, volumes or build cache, and skips Docker when it is not
  running on this machine.
- It does nothing when `CI` is set. `sweep.log` in the main `.git` directory says what it deleted
  or why it could not.
- With Turborepo, `cacheMaxAge` and `cacheMaxSize` in `turbo.json` limit the local task cache.

When asked to free space, first run `{{RUNTIME}} scripts/git/sweep.mjs` to list what qualifies, then again
with `--apply`. It skips worktrees that are locked or in use; `git worktree lock`
one that must keep its dependencies. The listed sizes are upper limits: package managers on macOS
share file copies, so deleting may free less. Then go through the sections below for
what it leaves: merged worktrees, processes and other caches. To work in a swept worktree again,
set it up like a new one.

## Inspect first

- Establish the repository root, current checkout, and `git worktree list --porcelain`.
- Inspect project scripts and cache configuration, candidate sizes and modification times, and
  running processes with their command, working directory, and owner (`ps` and `lsof` where available).
- Age alone does not prove abandonment. Preserve resources used by another task, user, build,
  dev server, or watcher. If activity or ownership cannot be verified, skip the candidate.

## Leftover processes

Stop only processes attributable to this task that are no longer needed, or specific abandoned
project processes the user has authorized stopping. Recheck PID identity and working directory
immediately before sending SIGTERM; verify exit. Never kill by port or process name, use broad
`pkill`, or assume every process in this repository belongs to this task. Report survivors;
force-killing requires specific authorization.

## Stale caches

Identify reproducible, project-local tool caches from configuration and the tool's documented
behavior (for example `.next/cache`, `.turbo`, `.vite`, or `node_modules/.cache`). Clean caches
that are unused and obsolete, implicated in stale behavior, or included in the requested disk
cleanup. Prefer a tool's scoped cache-clean command after checking what it deletes.

Before deletion, verify the exact path stays inside the intended checkout, is not a symlink or
reached through one, contains no tracked files, and has no active users. Use explicit paths;
never broad globs, `git clean -fdx`, or whole output-directory deletion as a cache shortcut.
Gitignored does not mean disposable. Preserve dependencies, secrets, databases, uploads,
volumes, logs needed for diagnosis, and user output. Shared/global package caches and any Docker
cleanup beyond what `sweep.mjs` deletes (containers, build cache, `docker system prune`) require a
separate explicit request: they are shared with other projects. Report stopped containers that keep
an old image of this repository. Report that cleared caches rebuild on next use.

## Stale worktrees

1. Inspect `git worktree list --porcelain`; use `git worktree prune --dry-run --verbose` to
   identify obsolete administrative records. Run ordinary `git worktree prune --verbose` only
   for verified abandoned records; preserve locked worktrees and temporarily unavailable mounts.
   Do not override Git's expiration defaults.
2. For an existing worktree, establish that it belongs to this task or is confirmed abandoned.
   Never remove the primary checkout, current checkout, locked worktrees, another task's worktree,
   or a worktree with running processes or an ongoing Git operation.
3. Check staged, unstaged, and untracked files, submodules, and ignored files. Preserve any local
   work or non-reproducible ignored data. Fetch the configured remote before evaluating branch
   status; if freshness cannot be established, skip removal.
4. Verify HEAD is included in the current remote default branch with `git merge-base --is-ancestor`.
   An old directory, missing upstream branch, or closed PR alone is insufficient. Preserve
   unmerged/unpushed commits. Squash merges need separate verification; skip ambiguous cases.
   Apply the same reachability check to detached worktrees.
5. Recheck status and activity, then use `git worktree remove <exact-path>` without `--force`.
   Leave local branches intact unless branch deletion was also requested. Report failed removals;
   never bypass Git's refusal with recursive deletion.

## Stale branches

Runs when branch cleanup is requested ("sweep branches"); deleting remote branches also needs that
request to say remote. A plain sweep only reports candidates.

1. `git fetch --prune <remote>`; if it fails, skip: freshness is unverified. Never touch the
   default branch, the current branch, or a branch checked out in any worktree (`git worktree list`).
2. Merged, by one of: tip is an ancestor of the remote default branch
   (`git merge-base --is-ancestor`); or the host's PR for that head branch is MERGED **and its final
   head SHA equals the branch tip** (squash and rebase merges leave the tip outside the default
   branch, so ancestry alone misses them; list PRs once, e.g. `gh pr list --state all --json
   headRefName,state,headRefOid`). No open PR may exist for the name. If the tip differs from the
   PR head, commits were pushed after the PR: keep it.
3. Delete only branches that pass step 2. Local: `git branch -D` (squash merges are not ancestors,
   so `-d` refuses). Remote: `git push <remote> --delete <names>`, then `git fetch --prune`.
4. Keep and report, with the reason: open PR; closed without merging; no PR and not an ancestor;
   upstream gone but merge unverified; tip differs from the merged PR head; in a worktree. A
   closed PR or a missing upstream alone is not proof of merged.

## Report

List what was removed/stopped, space reclaimed when measured, and what remains with reasons.
Do not claim a complete cleanup when checks were unavailable or candidates were skipped.
