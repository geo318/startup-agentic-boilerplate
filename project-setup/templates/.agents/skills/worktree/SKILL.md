---
name: worktree
description: Create, set up and finish Git worktrees for parallel work, so each one runs its own code without a second full copy of its dependencies. Use when starting a parallel task, when a session or subagent starts in a fresh or old worktree, or when asked to share node_modules, build caches or .env files between worktrees.
---

# Worktree

A worktree separates files and the branch. Everything else on the machine is still shared, and code
from one checkout can run in another without an error. The steps below keep each worktree on its
own code; the dependencies still take little extra disk, because the package manager or the file
system shares the bytes.

## 1. Create it

```bash
{{RUNTIME}} scripts/git/worktree.mjs add feat/<task>
cd .worktrees/<task>
```

This fetches, branches from `origin/{{DEFAULT_BRANCH}}` (or checks out the branch if it exists), copies the
ignored files that `.worktreeinclude` names, installs, and checks the result. One worktree per
task or PR.

**A worktree something else made** (Claude Code's `--worktree` and isolated subagents, the Codex
app, plain `git worktree add`), **or an old one whose dependencies were swept:** run this in it
before any other command.

```bash
{{RUNTIME}} scripts/git/worktree.mjs setup
```

- Claude Code names the branch `worktree-<name>`, which the pre-push hook refuses. Rename it before
  the first push: `git branch -m feat/<task>`.
- In the Codex app, make that command the setup script of the project's local environment.
- A subagent that only reads code needs no setup.

## 2. Dependencies: a folder of its own

Never link `node_modules` or `.venv` to another checkout, in a command or through Claude Code's
`worktree.symlinkDirectories`. It looks fine and is not:

- With workspaces, `node_modules/@scope/pkg` leads to the main checkout's source. Your edit to that
  package is not what the tests run.
- An install through the link changes the main checkout's packages. `npm ci` empties them.
{{#if NEXTJS}}
- Next.js with Turbopack does not build: it resolves nothing outside the project root.
{{/if}}

Having no `node_modules` at all does the same without a link, because `.worktrees/` is inside the
main checkout and Node looks in the folders above. A copied `.venv` runs the original one. So
install first, and read a test result only after that.
{{#if AGENT_HOOKS}}
The Stop hook runs `worktree.mjs check` and sends you back when this is wrong.
{{else}}
`{{RUNTIME}} scripts/git/worktree.mjs check` says when this is wrong.
{{/if}}

A real install is cheap; `setup` picks the way:

| Package manager | What a second worktree costs |
| --- | --- |
| Bun, pnpm | Little: files are shared with the global cache. `du` still counts them in full |
| npm, Yarn 1 | A full copy, unless the disk can clone files (APFS on macOS, Btrfs, XFS): then `setup` clones the main checkout's `node_modules` and lets the install correct it |
| uv | Little: `uv sync` in the worktree |

- Never edit a file inside `node_modules`: with Bun and pnpm it can be the same file in every
  checkout. Use `bun patch` or `pnpm patch`.
{{#if NEXTJS}}
- Leave Bun's `globalStore` and pnpm's `enableGlobalVirtualStore` off. They replace `node_modules`
  with links to one shared folder, and a Turbopack build cannot follow them.
{{/if}}

## 3. Build caches

- **Turborepo** already shares its local cache between worktrees. Setting `cacheDir` turns that off.
{{#if NEXTJS}}
- **Next.js 16.3 or later:** `experimental.turbopackSeedCacheFromWorktree: true` starts a new
  worktree from a copy of the newest cache. Do not link `.next` or `.next/cache`: two running
  servers would write to one cache.
{{/if}}
- A link is fine for large files that nothing writes to, such as models or datasets.

## 4. What is still shared

- **`git stash`** is one list for all worktrees, so a `pop` can take another task's work. Commit
  unfinished work on your branch instead.
- **Ports.** Give each dev server its own port, and check that the web app calls the API of this
  worktree, not the one the main checkout is running.
{{#if HAS_DB}}
- **The database.** A migration from this branch changes it for every checkout. Use a database
  branch or a database of its own, set in this worktree's `.env`; ask the user to set it.
{{/if}}
- **Docker Compose** names a project after its folder. With a fixed `name:` in the compose file,
  `up` replaces the other checkout's containers and `down -v` deletes its volumes: pass `-p <task>`.
- **Tools run from the main checkout** may read the worktrees inside it. Vitest, Jest and ESLint do.
  If their configuration does not exclude `.worktrees/` and `.claude/worktrees/` yet, add it:
  `"**/.worktrees/**"` in Vitest's `exclude` and ESLint's `globalIgnores`,
  `"<rootDir>/.worktrees/"` in Jest's `testPathIgnorePatterns` and `modulePathIgnorePatterns`.
  Without `<rootDir>` Jest finds no tests inside a worktree.
- **The default branch** can be checked out only once. Compare with `origin/{{DEFAULT_BRANCH}}`; do not switch
  to it.

## 5. Finish

Once the PR is merged, remove your own worktree from the main checkout:

1. `git -C .worktrees/<task> status --short` is empty and every commit is pushed.
2. Look for ignored files worth keeping, such as a changed `.env` or a local database:
   `git -C .worktrees/<task> status --short --ignored`. Git deletes them without asking.
3. `git worktree remove .worktrees/<task>`. If Git refuses, find out why; do not add `--force`.

`/sweep` handles the ones that were left behind. An install deletes the dependencies of worktrees
untouched for 24 hours; `git worktree lock` keeps them, and `setup` brings them back.
