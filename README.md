<div align="center">

# 🤖 Agentic Boilerplate

**Turn a product plan into a repo that coding agents can actually build in.**

[![npm](https://img.shields.io/npm/v/@geo318/agentic-boilerplate?color=cb3837&logo=npm)](https://www.npmjs.com/package/@geo318/agentic-boilerplate)
[![CI](https://github.com/geo318/startup-agentic-boilerplate/actions/workflows/ci.yml/badge.svg)](https://github.com/geo318/startup-agentic-boilerplate/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)
![works with](https://img.shields.io/badge/works%20with-Claude%20Code%20·%20Codex%20·%20any%20agent-6b4fbb)

[Quick start](#-quick-start) · [What you get](#-what-you-get) · [Staying up to date](#-staying-up-to-date) · [Release notes](CHANGELOG.md)

</div>

---

## Why

Coding agents are fast, but in a bare repo they work blind:

- 🧠 **They forget everything.** Every session starts from zero, and you re-explain the product, the stack and the rules.
- 🧭 **They guess.** Where does this code go? Which library do we use? They don't know, so each session invents its own answer.
- ✅ **They say "done" without proof.** Nothing checks that tests ran, the docs still match the code, or the architecture held.
- 📉 **Docs rot.** Whatever context you wrote goes stale the moment the code moves, and the agent trusts it anyway.
- 🔁 **Every project starts from scratch.** You rebuild the same rules, hooks and CI by hand, a little differently each time.

## What it does

One skill, `project-setup`, reads your plan and sets up the repo so any agent knows **what the product is, where things go, what's next, and how to prove its work.**

| Problem | What the setup gives you |
| --- | --- |
| Agents forget | `AGENTS.md` plus a routed `context/` doc set: the product, glossary, code map and architecture, loaded only when needed |
| Agents guess | Invariants, code standards and a "where do I change X?" map, with scoped rules per app |
| No proof of done | Git hooks, CI with a merge gate, and a required check run before handoff (in Claude Code, a stop hook sends failures back to the agent automatically) |
| Docs rot | `docs-check` fails on dead links, leftover placeholders, oversized docs and undocumented dependencies |
| No plan | A build plan with milestones and a progress tracker that records dated evidence |
| Lost sessions | A `remember` skill that saves and restores a handoff between sessions |
| Same setup every time | One command, one template source, and **sync** to roll improvements into every project |

Structure is rendered **deterministically** by a script with no dependencies. Only the prose that needs judgement is written by the agent, from your plan, and the checks fail until it's all filled in.

## 🚀 Quick start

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

The skill is a symlink into `node_modules`, so `npm update` updates it too, and it works for teammates after `npm install` as long as you commit both links (`.agents/skills/project-setup` and `.claude/skills/project-setup`).

> Want it in every project? `npx @geo318/agentic-boilerplate install --global`

## 📦 What you get

| Area | Files | What it's for |
| --- | --- | --- |
| **Agent rules** | `AGENTS.md`, `CLAUDE.md`, `apps/*/AGENTS.md` | Root rules plus a dev loop and scoped rules per app |
| **Project context** | `context/project-overview.md`, `glossary.md`, `code-map.md` | What it is, the vocabulary, and where code lives |
| **Architecture** | `context/architecture/*` | Domain modules, deployment, security boundaries, tenant isolation, auth, AI |
| **Standards** | `context/standards/*` | Design principles, code organisation, React, TypeScript, testing, delivery, database |
| **UI** | `ui-rules.md`, `ui-tokens.md`, `ui-registry.md`, `design-taste` skill | Visual rules and on-demand design guidance |
| **Next.js** | `page-load` skill | Static shells, deferred third parties, LCP and bundle budgets |
| **Planning** | `build-plan.md`, `progress-tracker.md`, `decisions/` | Milestones, dated progress, ADRs |
| **Skills** | `architect`, `architecture`, `review`, `security-audit`, `data-access-audit`, `recover`, `remember`, `sweep`, `imprint`, `skeleton`, `navigation`, `add-library-skill` | Planning, architecture from the first implementation, and repeatable workflows |
| **Checks** | `scripts/checks/docs-check.mjs`, Claude Code stop hook | Docs stay true; in Claude Code, failures go back to the agent |
| **Git & CI** | `.githooks/`, `ci.yml`, `merge-gate.yml`, PR template, `REVIEW.md`, Dependabot | Branch, commit and PR rules, enforced |
| **Code quality** | `biome.json`, strict `tsconfig`, `.fallowrc.json`, oxlint | Boundaries, dead code, duplication, complexity |

Files are gated by flags (UI, Next.js, DB, auth, multi-tenant, AI, jobs, GitHub, TypeScript), so a backend-only or non-TypeScript project gets only what applies.

### Lean or full

| | **Full** (default) | **Lean** (`flags.LEAN: true`) |
| --- | --- | --- |
| Commands, invariants, code map, plan, tracker, library docs | ✅ | ✅ |
| Hooks and CI | ✅ | ✅ |
| Architecture and standards docs | ✅ | — |
| Workflow skills | all | `remember`, `sweep` |
| fallow config | ✅ | — |

## 🏗️ Existing projects

The same command works in a repo that already has code. It inventories the repo first (package manager, apps, frameworks, linter, hooks, CI, agent docs) and **fits around it** instead of reshaping it:

- Your linter, hooks and CI stay; the new checks are added alongside them.
- Lint and `fallow audit` judge **only changed code**, so existing lint and structure debt doesn't block you. Full test, typecheck and docs checks still run, so fix those first.
- Existing `AGENTS.md`, `CLAUDE.md` and `.claude/settings.json` are merged, never overwritten.
- `context/plans/adoption.md` records the debt you started with and optional moves toward the defaults.

## 🔄 Staying up to date

Templates improve over time. Pull the improvements into any project:

```bash
npm update @geo318/agentic-boilerplate
npx agentic-boilerplate sync --dry-run   # preview
npx agentic-boilerplate sync             # apply
```

| File state | What sync does |
| --- | --- |
| You never edited it | Updated |
| Only you changed it | Left alone |
| You **and** the template changed it | Staged in `.project-setup/sync/` for you or your agent to merge |
| Missing | Created |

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

- **Turn it off:** set `DO_NOT_TRACK=1` (or `AGENTIC_BOILERPLATE_COUNT=0`).
- **Never counted:** CI, test runs, dry runs, and a git clone of this repo.
- **First run:** a two-line notice is printed once per machine. If that can't be recorded, nothing is counted.
- **See the totals:** `npx agentic-boilerplate stats`. They are public.

## 🤝 Works with

**Claude Code**, **Codex**, or any agent that can read Markdown and run shell commands. `.agents/skills/` is the canonical location, and Claude gets symlinks in `.claude/skills/`. Requires **Node 22+** (or Bun) and Git.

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
bin/cli.mjs             npm CLI: install, sync, stats
install.sh              install from a clone (--link for live edits)
```

- **Test:** `node --test 'test/*.test.mjs'`
- **Try a template change:** render with `node project-setup/scripts/scaffold.mjs --answers a.json --target /tmp/x`, stand in for the agent's prose with `grep -rl --null '<!-- FILL:' /tmp/x | xargs -0 perl -0pi -e 's/<!-- FILL:.*?-->/Fixture./gs'`, then run `node /tmp/x/scripts/checks/docs-check.mjs --root /tmp/x`
- **Token audit:** `node project-setup/scripts/token-audit.mjs --target <repo> --harness claude|codex|all`
- **Release:** merge to `main`, then on an up-to-date `main` commit a `CHANGELOG.md` entry, then run `npm version patch && git push --follow-tags`. CI publishes the tag only if its commit is on `main`.
- **Usage counts:** `npx agentic-boilerplate stats` prints the totals. The `counters` release is created by the "Usage counters" workflow the first time it reaches `main`; never delete or re-upload its files, because that resets the counts. Set `DO_NOT_TRACK=1` in your own shell so your installs in other projects aren't counted. Work in a clone of this repo is never counted.
- **Install from a clone:** `./install.sh --global --link`, so edits here apply immediately.

The skill can report setup bugs it hits back upstream (`auto`, `ask` or `off`, default `ask`), using synthetic examples with project data redacted. See [upstream reporting](project-setup/references/upstream-reporting.md).

</details>
