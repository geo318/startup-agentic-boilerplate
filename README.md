<div align="center">

# 🤖 Agentic Boilerplate

**Your coding agent works from true context, and unproven work gets sent back before it reaches you.**

[![npm](https://img.shields.io/npm/v/@geo318/agentic-boilerplate?color=cb3837&logo=npm)](https://www.npmjs.com/package/@geo318/agentic-boilerplate)
[![CI](https://github.com/geo318/startup-agentic-boilerplate/actions/workflows/ci.yml/badge.svg)](https://github.com/geo318/startup-agentic-boilerplate/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)
![works with](https://img.shields.io/badge/works%20with-Claude%20Code%20·%20Codex%20·%20any%20agent-6b4fbb)
[![GitHub Sponsors](https://img.shields.io/badge/sponsor-GitHub-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/geo318)
[![Buy Me a Coffee](https://img.shields.io/badge/buy%20me%20a%20coffee-ffdd00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/geo318)

[The gate](#-the-gate) · [Audit your sessions](#-audit-your-past-sessions) · [New project](#-start-a-new-project) · [Existing codebase](#%EF%B8%8F-bring-it-to-an-existing-codebase) · [Use with](docs/use-with.md) · [Roadmap](docs/roadmap.md) · [Release notes](CHANGELOG.md)

</div>

---

Coding agents are fast, but they work blind and they say "done" too early. They start every session from zero, guess where code goes, trust docs that went stale, and hand back work that never had a passing test run.

![A scripted agent session: the agent deletes a failing check, says all tests pass, and agent-guard sends it back with the test file named; the agent restores the check and fixes the code](assets/demo.gif)

This project fixes both halves with one setup:

1. **True context.** A short `AGENTS.md` and a routed `context/` doc set tell the agent what the product is, where things go and what's next. `docs-check` fails the build when those docs drift from the code, so the agent never trusts a stale map.
2. **A gate it can't talk its way past.** Hooks and CI check the work with exit codes, not with the agent's word. Failures go straight back to the agent in the same turn.

## 🚧 The gate

| Check | When it runs | What it catches |
| --- | --- | --- |
| **Stop hook** (Claude Code, Codex) | Every time the agent tries to hand back | Lint and typecheck failures on changed code, design drift in the files it touched, broken docs, no passing test run after the last code edit, and tests the change skipped, focused, deleted or emptied of checks to get there, and new tests that cannot fail: a value compared with itself, no check at all, or only "is defined" or "was called". It reads the session transcript instead of trusting the agent's claim, and sends failures back with exit code 2 |
| **Guard** (Claude Code, Codex; PreToolUse) | Before each tool call, MCP tools included | `--no-verify`, credentials pasted into edits, reads of real `.env` files, hand-written review marks. Asks at one-way doors: publish, deploy, delete data, send, pay, a push to the default branch or a force push. Merging a PR, checkouts and other routine local steps caution the agent instead of asking you. Your own rules, and the paths that need a security audit, go in `.claude/agent-guard.json` |
| **Test proof** | Before a PR, and in CI | Tests that pass with or without the change. It reruns the changed tests with the branch's source changes taken out, and at least one has to fail. Then it plants up to 30 small bugs in the lines the branch changed, one at a time (a limit off by one, `&&` for `||`, a call or one check of a condition left out), and the tests have to catch 80%. A new test file that catches none has to go |
| **Pre-PR gate** | Before `gh pr create` | Opening a PR without a fresh review recorded on the exact commit, the test proof, a passing `/verify` run on UI changes, or `/security-audit` when the diff touches routes, auth, migrations, uploads or webhooks. The review runs as a subagent that never saw the building conversation, and the agent that built the change cannot record it |
| **Design drift** (`design-check.mjs`) | Stop hook (changed files), pre-push, CI | A design that got worse: a file over 500 lines that grew or a new one that crossed it, a route over 200 (SRP); a list of statuses, roles or kinds written out in a second file, such as a union and a SQL check (DRY); one property branched on with literals all over a file (open/closed); a class-implemented interface with one implementation outside a port (YAGNI); a route building a repository, plus any pattern you ban per path (BLL/DAL). Today's findings are recorded in a baseline that only goes down; in CI, a baseline entry added since the base fails unless the developer wrote why |
| **Pin check** (`/pin`) | Before changing code that has no tests | Pinning tests that pin little. The skill records what the code does today in tests; the check then changes the code under them one small step at a time (a comparison flipped, a number off by one) and lists every change the tests did not notice |
| **`docs-check`** | Stop hook, git hooks, CI | Dead links, leftover placeholders, oversized docs, undocumented dependencies, and docs that name a file or package script the repository no longer has. It says which commit removed it and where a moved file went, and warns about docs much older than the code they describe |
| **Git hooks and CI** | Commit, push, PR | Branch and commit rules, tests, dependency audit |
| **Evidence comment** | Every PR (GitHub) | A reviewer guessing what was checked. One comment says which marks the head commit carries (fresh review, security audit, test proof, `/verify`) and shows the `/verify` screenshots. It says so when the evidence is for an older commit |
| **Merge gate** | Every PR | Blocks the merge while the PR carries `do-not-merge`, which agents add when local checks weren't run or weren't green |

Where these come from: done means proven, the agent uses what it built like a user (`/verify`, with screenshots), a fresh reviewer grades it, one-way doors need a person, and every correction becomes a check (`/lock-in`) instead of another line in `AGENTS.md`.

**Protecting existing work.** This repository, generated projects and the Claude plugin share a model-independent guard. Claude asks before common destructive commands such as `git reset --hard`, `git clean -fd` and single-file deletion. It also flags edits to the hooks, deletion-only edits and some test weakening. Approve only the specific action you requested. Codex denies these calls, so a person must perform an intentional removal. Review and trust project hooks in `/hooks` before relying on them.

At the first guarded call in a Git session, the guard records the tracked working tree, including staged and unstaged changes, with `git stash create` or the current HEAD. It leaves the stash list alone. Stop checks for deleted or emptied files and net losses of at least 20 lines and half a file, even after a commit. Claude workers also get a separate SubagentStop comparison. A finding requests review and never rolls back files. Concurrent edits can appear in the same comparison. Untracked files, arbitrary scripts and subtle behavior changes can escape detection. A hook cannot establish intent or enforce isolation against a process with write access to its own rules.

**Other agents and providers.** The client runs the hooks. Switching the model inside a supported client keeps the same checks when hooks remain enabled. Other clients get no live interception by default. The repository and generated projects also ship a Git pre-commit check that compares the staged tree with HEAD. It flags deleted files, large reductions, some lost assertions and changes to existing guard files. It applies to people and agents alike, even with both client integrations disabled.

For a fresh clone of this repository with no custom Git hooks, run `git config --local core.hooksPath .githooks`. Generated projects install their hooks with `node scripts/git/conventions.mjs install-hooks`. If you already have a hook manager, keep it and add `node scripts/checks/preserve-work.mjs --staged` to its pre-commit step in the generated project. For an intentional change, review `git diff --cached` and use the approval command printed by the hook. Any staged change invalidates the tree ID. A process with unrestricted Git access can bypass a local hook or supply that ID itself. Use protected branches and independent review for enforcement outside the agent's control.

The honest version: the Stop hook *catches* unproven handoffs, it doesn't make them impossible. It sends work back once per turn, and if it can't read the transcript it skips the test check (pre-push and CI still run). In Codex the same two hooks run from `.codex/hooks.json` (trust them once with `/hooks`): a Codex hook cannot ask, so what would ask is denied and handed to you, and the pre-PR gate asks for the test proof and `/verify` only. The Codex side is built from Codex's documented hook payloads and has not been run inside Codex yet; tell us what breaks. Other agents get the git hooks, CI, the merge gate, and the evidence comment once someone runs `scripts/checks/evidence.mjs publish`.

> The guard, the pre-PR gate, the transcript test check and `audit` ship in npm 0.1.12. See the [release notes](CHANGELOG.md).

## 🔎 Audit your past sessions

Before you install anything, see what the gate would have caught in the Claude Code sessions already on your machine:

```bash
npx @geo318/agentic-boilerplate audit
```

```text
agent-guard audit: Claude Code sessions from the last 30 days (2026-11-09 to 2026-12-09)
42 sessions in 6 projects, 4,120 tool calls

Handing back without proof
    118  turns ended after the agent edited source code
     37  of them had no passing test run after the last edit (31%)
         21  no test run at all
          9  tests ran but the result was hidden (piped, in the background or cut off)
          7  the last test run failed
         In 12 of the 28 with no run or a failing run, the agent's last message said the tests pass.

What the guard would have stopped or asked about
      5  deny  env-read           5 ran
      3  deny  no-verify          3 ran
      2  ask   force-push         2 ran
```

That output is an example of the format, not a measurement. Yours comes from your own logs.

- **Read-only and offline.** It reads the session logs in `~/.claude/projects`, changes nothing, makes no network request and is not counted.
- **It leans low.** A turn counts only when the project has a test command or ran tests in some session, any command that looks like a test run counts as one, and turns that were interrupted or handed work to a subagent are left out and listed as not counted.
- **Options:** `--days 90` for a longer window, `--project .` for one project, `--json` for the counts alone (no paths or commands), which is the form to paste into an [issue](https://github.com/geo318/startup-agentic-boilerplate/issues/new?title=Audit+numbers) if you want to share them.

With the plugin installed, `/agent-guard:audit` runs the same report.

Docs are the other half of what an agent trusts. In any git repository, this lists the docs that name a file or package script the repository no longer has:

```bash
npx @geo318/agentic-boilerplate stale
```

```text
docs/architecture.md:41 — path `src/server/boot.ts` is gone (removed in 3f2a91c, 2026-11-02; it moved to `src/app/boot.ts`)
README.md:17 — package script `lint:css` is gone (removed in a81d0e4, 2026-10-19)
warning: docs/billing.md was last changed 2026-03-04; 31 commits have touched the code it names since (src/billing/charge.ts). Read it against the code.
stale-context: 38 docs, 212 references checked, 2 gone, 1 older than their code
```

That is the format again, not a measurement.

- **Read-only and offline** as well: it reads `.md`, `.mdx`, `.mdc` and `.rst` files and asks git.
- **It reports what git remembers.** A name counts as gone only when the repository had it and a commit, or your uncommitted changes, removed it. An example path, a file the reader is told to create and `application/json` are not reported. A line that says itself that the thing is gone ("removed", "moved to", "in git's history") is counted as named on purpose. Changelogs, release notes, archives, decision records, fixtures and test data are skipped, and `<!-- stale-ok -->` on a line keeps any other mention that is meant.
- **It needs the history.** In a shallow clone it finds nothing, and "commands" means package scripts (`npm run x`, `pnpm x`) and files handed to `node`, `bun`, `python` or `bash`.
- **Options:** `--days 90` and `--commits 10` set when a doc counts as older than its code, `--json` for the findings as data. A project set up from this repository runs the same check inside `docs-check`.

## 🚀 Start a new project

For a startup or side project that begins from a plan.

```bash
npm i -D @geo318/agentic-boilerplate   # pin it in your project
npx agentic-boilerplate install .      # link the skill from node_modules into .agents/skills
```

Then hand the agent your plan:

```text
/project-setup ./plan.md        # Claude Code
$project-setup ./plan.md        # Codex
```

The agent reads the plan and asks only what it can't infer (preset, tenancy, code skeleton, forge). It shows one summary to confirm, then renders and fills everything, runs the checks, and hands off with your first `/architect` task.

Structure is rendered **deterministically** by a script with no dependencies. Only the prose that needs judgement is written by the agent, from your plan, and the checks fail until it's all filled in.

The skill is a symlink into `node_modules`, so `npm update` updates it too, and it works for teammates after `npm install` as long as you commit both links (`.agents/skills/project-setup` and `.claude/skills/project-setup`).

> Want it in every project? `npx @geo318/agentic-boilerplate install --global`

## 🏗️ Bring it to an existing codebase

For a team letting agents into code that already works. Today this covers **existing JavaScript and TypeScript codebases**; other languages are on the [roadmap](docs/roadmap.md).

Install it the same way and run `/project-setup`; with no plan, the repo's README and your answers stand in for one. It inventories the repo first (package manager, apps, frameworks, linter, hooks, CI, agent docs) and **fits around it** instead of reshaping it:

- Your linter, hooks and CI stay; the new checks are added alongside them.
- Lint and `fallow audit` judge **only changed code**, the Stop hook skips typecheck, so existing lint and structure debt doesn't block you. Full test, typecheck and docs checks still run, so fix those first.
- The guard starts in **watch-only mode**: it logs what it would have blocked, and `node scripts/checks/agent-guard.mjs --report` shows the counts, so you can switch to strict after a clean week.
- Existing `AGENTS.md`, `CLAUDE.md` and `.claude/settings.json` are merged, never overwritten.
- `context/plans/adoption.md` records the debt you started with and optional moves toward the defaults.

**Large repos: add a code graph (optional).** The context docs say where things go; a code-graph MCP server lets the agent look up callers, imports and symbols without reading half the repo. This project doesn't build one. We suggest [codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) (MIT), with [repo-graph](https://github.com/James-Chahwan/repo-graph) as an alternative. Add it to your agent's MCP config next to the setup.

## 🧩 Claude Code plugin

Install the guard, the setup skill and the standalone skills in Claude Code with one command:

```text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install agentic-boilerplate@agentic-boilerplate
```

That installs everything. Each part is also its own plugin: `agent-guard`, `project-setup`, `navigation`, `page-load`, `skeleton`, `data-access-audit`, `security-audit` and `scorecard`. The guard starts in observe mode: it shows what it would block and blocks nothing until you switch it to strict. For Codex and other agents, use the npm install above.

Plugin users can get the evidence comment too. Add `"evidence": true` to `.claude/agent-guard.json` and the guard pushes the review and proof marks of `HEAD` to `refs/agent-evidence/<sha>` on your remote when the agent pushes or opens a PR; a workflow with `uses: geo318/startup-agentic-boilerplate/actions/evidence@main` posts the comment. The [plugin README](plugins/agent-guard/README.md#evidence-comment-on-the-pr) has the workflow.

Once a week the guard shows one sentence on what it caught: "sent the agent back 3 times (untested-edit 2, lint 1); denied 2 commands or edits (no-verify 2)". A week with nothing logged shows nothing, and `"off": ["weekly-summary"]` in `.claude/agent-guard.json` turns it off.

The skills also install on their own with the [skills CLI](https://github.com/vercel-labs/skills), for any agent it supports:

```bash
npx skills add geo318/startup-agentic-boilerplate --skill navigation
```

## 📦 Everything the setup renders

| Area | Files | What it's for |
| --- | --- | --- |
| **Agent rules** | `AGENTS.md`, `CLAUDE.md`, `apps/*/AGENTS.md` | Root rules plus a dev loop and scoped rules per app |
| **Project context** | `context/project-overview.md`, `glossary.md`, `code-map.md` | What it is, the vocabulary, and where code lives |
| **Architecture** | `context/architecture/*` | Domain modules, deployment, security boundaries, tenant isolation, auth, AI |
| **Standards** | `context/standards/*` | Design principles, code organisation, React, TypeScript, testing, delivery, database |
| **UI** | `ui-rules.md`, `ui-tokens.md`, `ui-registry.md`, `design-taste` skill | Visual rules and on-demand design guidance |
| **Next.js** | `page-load` skill | Static shells, deferred third parties, LCP and bundle budgets |
| **Planning** | `build-plan.md`, `progress-tracker.md`, `decisions/` | Milestones, dated progress, ADRs |
| **Skills** | `architect`, `architecture`, `review`, `verify`, `lock-in`, `pin`, `strict-tests`, `security-audit`, `data-access-audit`, `scorecard`, `recover`, `remember`, `sweep`, `worktree`, `docker-slim-image`, `regex-builder`, `imprint`, `skeleton`, `navigation`, `add-library-skill` | Planning, architecture from the first implementation, and repeatable workflows |
| **Checks** | `scripts/checks/docs-check.mjs`, `test-proof.mjs`, `pin-check.mjs`, `scripts/verify/`, the Stop hook and guard for Claude Code (`.claude/settings.json`) and Codex (`.codex/hooks.json`) | Docs stay true, tests prove the change, the app is checked like a user would; in Claude Code and Codex, failures go back to the agent |
| **Git & CI** | `.githooks/`, `scripts/git/worktree.mjs` with `.worktreeinclude`, `ci.yml`, `evidence.yml` with `scripts/checks/evidence.mjs`, `merge-gate.yml`, PR template, `REVIEW.md`, Dependabot | Branch, commit and PR rules, enforced; the reviewer sees what was proven |
| **Code quality** | `biome.json`, strict `tsconfig`, `.fallowrc.json`, oxlint | Boundaries, dead code, duplication, complexity |

Files are gated by flags (UI, Next.js, DB, auth, multi-tenant, AI, jobs, GitHub, TypeScript), so a backend-only or non-TypeScript project gets only what applies.

### Lean or full

| | **Full** (default) | **Lean** (`flags.LEAN: true`) |
| --- | --- | --- |
| Commands, invariants, code map, plan, tracker, library docs | ✅ | ✅ |
| Hooks and CI | ✅ | ✅ |
| Architecture and standards docs | ✅ | — |
| Workflow skills | all | `remember`, `sweep`, `worktree`, `scorecard`, `strict-tests`, `regex-builder`, and the UI skills that apply |
| fallow config | ✅ | — |

## 🔄 Staying up to date

Templates improve over time. Pull the improvements into any project:

```bash
npm update @geo318/agentic-boilerplate
npx agentic-boilerplate sync --dry-run   # preview
npx agentic-boilerplate sync             # apply
```

A GitHub project also gets `.github/workflows/agentic-update.yml`: once a month it runs the sync on a branch and opens one pull request with the package's changelog since your last update. Files merged with your edits are listed first; overlapping changes come staged in the pull request, which then carries `do-not-merge`. Nothing merges it for you. It needs "Allow GitHub Actions to create and approve pull requests" in the repository's Actions settings; delete the file if you would rather update by hand.

| File state | What sync does |
| --- | --- |
| You never edited it | Updated |
| Only you changed it | Left alone |
| You **and** the template changed it | Merged three-way against the version you last took, like `git merge`; only overlapping changes are staged in `.project-setup/sync/` with conflict markers |
| Missing | Created |
| Listed under `skip` | Never touched |

The merge base is the render you last took: sync finds it in your git history, or renders it from that package version. A file you keep as your own (your CI, your Stop hook) goes under `skip` once and stays out of every later sync:

```bash
npx agentic-boilerplate sync --skip .github/workflows/ci.yml --skip agent-guard   # a path, a folder, or a named piece
npx agentic-boilerplate sync --unskip agent-guard
```

Pieces: `agent-guard`, `test-proof`, `evidence`, `merge-gate`, `deps-audit`, `verify`, `update-workflow`, `worktree`, `ci`, `biome`, `git-hooks`, `routines` (listed in `project-setup/templates/manifest.json`).

### A repository set up by hand, adapted, or from long ago

Sync needs to know what you have. Run this once in a repository with no `docs/archive/project-setup.answers.json`: one you wired up by hand, one this setup grew out of, or a polyglot one (Python, Go and Rust commands are detected too):

```bash
npx agentic-boilerplate sync --init --from auto --skip agent-guard   # writes the answers and a lock, changes nothing else
npx agentic-boilerplate sync --dry-run
```

`--init` drafts the answers from the repository, and `--from auto` finds the released version whose render matches the most of your files (or name one: `--from 0.1.14`). Every file is then recorded as that version's render, so the first sync merges three-way instead of asking you to port each edited file by hand. It lists what sync would create, so you can skip what you keep as your own first.

Changes are listed in the [release notes](CHANGELOG.md).

## 📊 Anonymous install counts

npm download numbers include mirrors, bots and CI, so they can't show how many people use this. To find out, the CLI and the setup script count four events:

| Counter | Counted when |
| --- | --- |
| `user` | The first counted run on a machine |
| `install` | `agentic-boilerplate install` succeeds |
| `setup` | A project is rendered for the first time |
| `sync` | `agentic-boilerplate sync` is applied (not `--dry-run`) |

Each count is one request for a small file on this repo's [`counters` release](https://github.com/geo318/startup-agentic-boilerplate/releases/tag/counters), and GitHub's public download count for that file is the whole record. The request has no query, body or identifier. Nothing about you, your machine or your project is sent beyond what any HTTPS request to github.com carries. The source is [`usage-count.mjs`](project-setup/scripts/usage-count.mjs).

- **Turn it off:** set `DO_NOT_TRACK=1` or `AGENTIC_BOILERPLATE_TELEMETRY_DISABLED=1` (`AGENTIC_BOILERPLATE_COUNT=0` works too), or add `--no-count` to one `install` or `sync` command.
- **Never counted:** CI, test runs, dry runs, and a git clone of this repo.
- **First run:** a two-line notice is printed once per machine. If that can't be recorded, nothing is counted.
- **See the totals:** `npx agentic-boilerplate stats`. They are public.
- **Public projects:** every project this sets up commits `docs/archive/project-setup.lock.json`. If your repository is public, a [GitHub code search for that path](https://github.com/search?q=path%3Adocs%2Farchive%2Fproject-setup.lock.json&type=code) finds it, the same as any other file. That involves no request from your machine.

## 🤝 Works with

**Claude Code**, **Codex**, or any agent that can read Markdown and run shell commands. `.agents/skills/` is the canonical location, and Claude gets symlinks in `.claude/skills/`. Requires **Node 22+** (or Bun) and Git.

It also sits next to the tools that decide how the agent works. [Use it with Superpowers, Spec Kit and `/goal`](docs/use-with.md) says where each one touches the gate, and one command writes the matching rules for your agent:

```bash
npx @geo318/agentic-boilerplate with superpowers --write   # or: spec-kit, goal
```

## ⭐ Help it grow

This is a one-person project, and feedback from outside is what it needs most.

- **Star the repo** if it caught something for you. It's how other people find it.
- **Tell me what broke or what it missed** in an [issue](https://github.com/geo318/startup-agentic-boilerplate/issues). A wrong block is a bug.
- **Sponsor it** on [GitHub Sponsors](https://github.com/sponsors/geo318) or [Buy Me a Coffee](https://buymeacoffee.com/geo318) if it saves you time.

---

<details>
<summary><b>Maintaining this repo</b></summary>

```text
project-setup/
  SKILL.md              the workflow the agent follows
  references/           intake schema, stack presets, invariants, skills catalog, adopt recipes
  templates/            the output tree ({{VAR}}, {{#if FLAG}}, {{#each APPS}}, FILL markers)
  scripts/scaffold.mjs  deterministic renderer + lock file + --sync
  scripts/detect.mjs    read-only inventory of an existing repo
  scripts/usage-count.mjs  anonymous usage counter (README → Anonymous install counts)
bin/cli.mjs             npm CLI: install, sync, stats, audit
plugins/agent-guard/    the guard plugin: gate.mjs (hooks), audit.mjs (past sessions), skills
install.sh              install from a clone (--link for live edits)
```

- **Test:** `node --test 'test/*.test.mjs'`
- **README demo:** `node scripts/demo.mjs` plays the scripted session against the real plugin and records `assets/demo.gif`; rerun it when the hook's wording changes (`--print` shows the session only)
- **Try a template change:** render with `node project-setup/scripts/scaffold.mjs --answers a.json --target /tmp/x`, stand in for the agent's prose with `grep -rl --null '<!-- FILL:' /tmp/x | xargs -0 perl -0pi -e 's/<!-- FILL:.*?-->/Fixture./gs'`, then run `node /tmp/x/scripts/checks/docs-check.mjs --root /tmp/x`
- **Token audit:** `node project-setup/scripts/token-audit.mjs --target <repo> --harness claude|codex|all`
- **Release:** merge to `main`, then on an up-to-date `main` commit a `CHANGELOG.md` entry, then run `npm version patch && git push --follow-tags` (the `version` script regenerates the plugin manifests so they carry the new version). CI publishes the tag only if its commit is on `main`. Then publish a GitHub Release for the tag with the changelog entry as its notes.
- **Usage counts:** `npx agentic-boilerplate stats` prints the totals and a GitHub code-search link that lists public projects by their lock file (a second count that needs no request). The `counters` release is created by the "Usage counters" workflow the first time it reaches `main`; never delete or re-upload its files, because that resets the counts. Set `DO_NOT_TRACK=1` in your own shell so your installs in other projects aren't counted. Work in a clone of this repo is never counted.
- **Install from a clone:** `./install.sh --global --link`, so edits here apply immediately.

The skill can report setup bugs it hits back upstream (`auto`, `ask` or `off`, default `ask`), using synthetic examples with project data redacted. See [upstream reporting](project-setup/references/upstream-reporting.md).

</details>
