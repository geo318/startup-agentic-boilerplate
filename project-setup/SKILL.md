---
name: project-setup
description: "Set up or adopt a software project for coding agents from a plan: scoped instructions, project context, executable checks, hooks and CI. Supports lean and full documentation presets."
---

# Project setup

Builds an agentic project foundation in the current directory from the user's plan.
The output is a repository where any coding agent knows the product, the rules, where things go,
what is next, and how to verify its work.

Paths below are relative to this skill's directory unless they start with the target repo.

## Harness compatibility

Use this skill with Claude Code, Codex, or any harness that can read Markdown and run shell commands.
`.agents/skills/` is canonical; Claude reads symlinks in `.claude/skills/`. Invoke through the
harness's skill picker (`$project-setup` in Codex, `/project-setup` in Claude), or read this file
and follow it directly. Slash commands below mean the named skill, not a required command syntax.
Use the active harness's available tools; do not assume Claude tools, plugins, or scheduling exist.
Confirm agents used during intake. Set `CLAUDE_CODE` and `CLAUDE_SKILL_LINKS` only when Claude
compatibility is wanted, and `CODEX` when Codex is used (it renders `.codex/hooks.json`; tell the
user to trust the hooks once with `/hooks`). Other harnesses use `AGENTS.md`, shared skills, git
hooks, and CI. The hooks (Stop checks, PreToolUse guard) enforce what they can; every harness
must still run step 8 before handoff.

## Prerequisites

The renderer, detector, and token audit use Node built-ins only: Node 22+ (or Bun), no package
install required. Check `node --version` (or `bun --version`) and `git --version` first. If a required tool is missing, report the prerequisite
and its official install instructions. Library/tooling installs belong to the confirmed setup;
do not assume harness plugins or global tools are present.

## Ground rules

- **Never invent product facts.** Everything written comes from the brief, the user's answers, or
  the code. Unknowns become open questions in `context/build-plan.md`.
- **Never overwrite existing files** without showing what is there and getting a yes. The renderer
  skips existing files; you merge them by hand.
- **One confirmation gate** before writing anything (step 3). Ask only questions whose answers change
  the output.
- Read [references/doc-system.md](references/doc-system.md) before writing any FILL content.
- **If this skill itself misbehaves** (a crash, a wrong file, a check that is wrong on a clean project, docs that contradict the
  scripts), do not work around it silently and do not let it block the user: follow
  [references/upstream-reporting.md](references/upstream-reporting.md). Important bug → a PR with a fix and a test; moderate → an issue;
  minor → mention it in your summary. Only as the user allowed at intake, with their data redacted, never merging or pushing to the default branch.

## Workflow

### 1. Preflight

- Target = the current working directory unless the user names another.
- Run `node <skill-dir>/scripts/detect.mjs --target <target>` and read its JSON before anything
  else. It gives the `mode`, a draft answers file, existing tooling, layer folders, conflicts, and
  unknowns:
  - **new** (empty, or only git/harness configuration directories and the plan/brief document): the full workflow below.
  - **adopt** (code, no `AGENTS.md`) or **upgrade** (has `AGENTS.md`/`context/`): the system fits
    the project — follow [references/adopt.md](references/adopt.md) alongside the steps below.
    If the repository already holds much of the setup (wired by hand, or the setup grew out of
    it), offer [Sync](#sync) with `--init` instead of rendering over it.
    Read the README and any agent docs too; the code is the source of truth.
  - Every mode: `tokenTools` in the JSON says whether rtk, headroom, and ponytail are installed.
  - `codeGraph.suggest` is true for a large codebase with no code-graph MCP server configured.
  - **sync** (has `docs/archive/project-setup.answers.json`): go to [Sync](#sync).
- Get the brief: a file path, pasted text, or a URL the user gives. If there is none, ask for it
  (a few paragraphs are enough) — in adopt/upgrade mode the README and the user's answers stand
  in for it. Keep the original text; it is archived verbatim.

### 2. Intake

Follow [references/intake.md](references/intake.md): extract, ask gaps in small batches, choose a
preset from [references/stack-presets.md](references/stack-presets.md), align the glossary, and
select invariants from [references/invariants-catalog.md](references/invariants-catalog.md).
In adopt/upgrade mode, start from detect's `draftAnswers`: ask no stack questions; confirm the
detected apps and commands in one batch, then ask only its `unknowns` and `conflicts`. The
`OWN_LINTER`/`OWN_HOOKS`/`OWN_CI` flags keep the project's tools; `ADOPT` renders the adoption
plan and leaves `.fallowrc.json` to be written from the real layout.

Also ask once, in the same batch as the other questions: *"If I find a bug in this setup tool itself, may I report it upstream: a PR for serious bugs, an
issue for moderate ones? (auto / ask each time / never)"* Save the answer as `vars.UPSTREAM_REPORTING` (`auto`, `ask`, or `off`; `ask` if the user skips it).

### 3. Confirm

Show the one-screen summary from intake.md. Do not write files until the user confirms.
Add one line per missing `tokenTools` entry with its install command from
[references/token-tools.md](references/token-tools.md); the user may accept or skip each.
When `codeGraph.suggest` is true, add one line offering the optional code graph from
[references/adopt.md](references/adopt.md#code-graph-large-repos); never install it unasked.

### Lean preset

For small projects, recommend `flags.LEAN: true` in the existing confirmation summary. It renders concise commands, invariants, a code map, build plan, progress and library docs, plus applicable hooks/CI. It omits generic architecture prose, workflow skills other than `remember`, `sweep`, `worktree`, `scorecard`, `regex-builder` and the UI skills that apply, and fallow configuration. Existing projects keep their tooling. For lean setup:

- Fill only the emitted files; do not create the omitted documents or domain skeleton.
- Use framework generators only if requested, and keep their native structure.
- Reuse the existing linter; for a new TS project, Biome is sufficient initially. Do not add fallow, oxlint or anti-slop merely to satisfy the full-preset defaults below.
- Use official library docs unless a skill adds useful repeatable guidance.
- Keep root instructions below approximately 1,500 tokens; run docs-check with `--strict`.
- Full setup remains available for an explicitly chosen domain architecture.

### 4. Scaffold code (only if the user chose it)

Run the preset's generators and skeleton steps from stack-presets.md **before** rendering docs.
Use `snippets/ts/` for `try-catch.ts` and `guards.ts`. Build the domain skeleton (shared kernel,
unit of work, composition root) described in the preset. Install dependencies and confirm the dev
server starts. Architecture rules are rendered as config in step 5 (`.fallowrc.json` zones,
`biome.json` overrides) from the preset's paths — adjust them there if the skeleton differs.

### 5. Render

Write the answers to `<target>/docs/archive/project-setup.answers.json`, then:

```bash
node <skill-dir>/scripts/scaffold.mjs --answers <target>/docs/archive/project-setup.answers.json --target <target> --dry-run
node <skill-dir>/scripts/scaffold.mjs --answers <target>/docs/archive/project-setup.answers.json --target <target>
```

Review the dry-run list first. If any variable or block is unresolved, or an answer contains a
refused character, the renderer writes nothing — fix the answers file and rerun. For each
**skipped** file, merge the template's content into the existing file by hand.

If the renderer prints a notice that installs are counted anonymously, repeat it to the user
word for word in the handoff: it is shown once per machine and they may not see your terminal.

### 6. Fill

Work through every `<!-- FILL: … -->` marker (`grep -rn "FILL:" <target> --include=*.md`, plus
`.agents/skills/*/SKILL.md`). Each marker's text is the instruction; replace the whole marker with
the content. Order: `docs/archive/product-brief.md` (paste the brief verbatim) →
`context/project-overview.md` → `glossary.md` → `AGENTS.md` invariants → `architecture.md` and its
topics (including `architecture/domain-modules.md`, whose modules come from the product areas) →
`code-map.md` (one row per module) → `code-standards.md` and `standards/code-organisation.md` →
app `AGENTS.md` files → `build-plan.md` → decisions → the rest. Keep `AGENTS.md` under 200 lines and approximately 1,500 tokens. Move topic detail into linked references.

### 7. Wire tooling

- `package.json` (JS/TS repos): add these scripts, and make `lint`/`typecheck`/`test` match
  the commands in the answers. Run the install so the hooks activate.

  ```json
  "prepare": "<runtime> scripts/git/conventions.mjs install-hooks && <runtime> scripts/git/sweep.mjs --auto",
  "lint": "biome check . && oxlint",
  "fallow": "fallow --quiet",
  "docs:check": "<runtime> scripts/checks/docs-check.mjs",
  "skills:index": "<runtime> scripts/skills/index.mjs",
  "git:check-current-branch": "<runtime> scripts/git/conventions.mjs current"
  ```

  `sweep.mjs --auto` keeps idle worktrees from holding disk space: an install deletes dependencies
  and builds from worktrees untouched for 24 hours, an old `.next` from the primary checkout, and this
  repository's old Docker images. With Turborepo, also set `"cacheMaxAge": "7d"` and
  `"cacheMaxSize": "2GB"` in `turbo.json` (off by default, so the cache only grows), and keep
  `"!.next/cache/**"` and `"!.next/dev/**"` in the build outputs of a Next.js app.

  Worktrees live inside the repository, and some tools read ignored folders: exclude `.worktrees/`
  and `.claude/worktrees/` in the configuration of Vitest, Jest or ESLint when the project uses
  one, with the patterns in the generated `worktree` skill (section 4).

  For lean setup, omit `fallow` and use the confirmed linter command instead of the full-preset lint default.

  `fallow` is strict on a **new** repo (any finding fails). On **adopt/upgrade**, make it
  `"fallow audit --quiet"`: only findings the branch introduces fail, so existing debt does not
  block work and no baseline file is needed. `CMD_FALLOW` in the answers runs this script.

  **Adopt/upgrade:** follow [references/adopt.md](references/adopt.md) instead of the defaults
  above wherever an `OWN_*` flag is set — `lint:changed` as `CMD_LINT`, architecture rules in
  `oxlint.config.ts`, our checks added to the project's hooks and CI, no `prepare` script, a
  hand-written `.fallowrc.json`, and `context/plans/adoption.md` filled with the debt snapshot.

  `docs:check` also verifies the skill catalog and that every dependency is named in
  `context/library-docs.md`, so CI and the pre-push hook fail when a skill or library is added
  without its docs. Non-JS repos: run `node scripts/git/conventions.mjs install-hooks` once and
  document it in `docs/local-setup.md`.
- Full-preset TypeScript repos: install `@biomejs/biome`, `fallow`, and `oxlint` as dev dependencies at their
  current versions (`npm view <pkg> version`; never versions from memory). Then install the
  `install-anti-slop` skill (`dmmulroy/anti-slop`) and follow it: it vendors the plugin into
  `tools/oxlint/anti-slop/` (already excluded in `biome.json` and `.fallowrc.json`), adds
  `@oxlint/plugins`, and writes `oxlint.config.ts`. `guards.ts` takes `unknown` on purpose, so add
  an `oxlint.config.ts` override for `**/guards.ts` turning off `no-unknown-parameters`,
  `no-runtime-typeof`, `no-shape-in-symbol-names` and `no-unsafe-dictionary-type` (`.fallowrc.json`
  already skips it for health). Run `lint` and `fallow` once on the skeleton
  and fix what they report — a fresh skeleton must be clean.
- Install only useful library skills for the confirmed stack per
  [references/skills-catalog.md](references/skills-catalog.md); fill `.agents/README.md` and
  `context/library-docs.md` from what was actually installed, then regenerate the catalog with
  `<runtime> scripts/skills/index.mjs`. UI-enabled projects already include the optional
  `design-taste` planning skill; its long `DESIGN.md` reference is never needed during setup
  or routine implementation. A dependency with no catalog entry goes through the
  generated `/add-library-skill` workflow in full setup. In lean setup, add its official docs
  or a "Needs no notes" entry directly; install a skill only when it adds useful guidance.
- Token tools the user accepted: give them the install commands (token-tools.md); you cannot run
  `/plugin` commands. Write the "Token tools" section of `AGENTS.md` for the tools present, which
  is how subagents learn of them.
- `git init -b <default-branch>` if the target is not a repository.
- Vercel previews (if used): set up a scheduled sweep (a GitHub Actions cron or a routine in
  `.agents/routines/`) that deletes stale remote branches (PR merged or closed, or no open PR and
  no recent commits), which removes their preview deployments, plus per-branch resources such as
  database branches. Dry-run first; never delete the default or a protected branch or one with an
  open PR; document it in `context/architecture/deployment.md`.
- GitHub (if chosen): tell the user to create the `do-not-merge` label and make `Merge gate` and
  the actual job contexts (`checks`, `do-not-merge`) required checks — do not do it for them unless asked.

### 8. Verify

Run, read, and fix until clean:

```bash
node <target>/scripts/checks/docs-check.mjs --root <target>
node <target>/scripts/git/conventions.mjs title "feat(setup): scaffold project foundation"
```

Plus the project's lint/typecheck/test when code exists, and a YAML parse of the rendered
workflows (`bunx yaml-lint` or `python3 -c "import yaml,sys;yaml.safe_load(open(sys.argv[1]))" <file>`).

**Adopt/upgrade:** then run `/scorecard` once, as [adopt.md](references/adopt.md#scorecard)
describes. Its scores and ratchet file are the debt snapshot the adoption plan is measured against.

### 9. Hand off

- Fill the progress tracker's setup entry with what was created and which checks passed.
- Offer (do not do unasked) a first commit on a branch such as `chore/project-setup`.
- GitHub + Claude Code projects: say that Claude Code Review reads `REVIEW.md` from the default
  branch and honors its severity, skip, and nit rules only while that branch is protected.
- GitHub projects: offer to schedule `.agents/routines/docs-audit.md` as a weekly cloud agent
  if the active harness supports scheduling. It audits docs against code and opens a PR; do not create it unasked.
- Run the post-setup token audit from [references/token-tools.md](references/token-tools.md)
  (`scripts/token-audit.mjs`) and add its suggestions (max five) to the report; change nothing.
- Report in a short list: what was generated, open questions recorded, and the next step —
  usually `/architect` on the first M1 task in the build plan.
- If `.agents/skills/project-setup` is a link into `node_modules` (installed as a devDependency), keep
  it: `npm update` keeps it current for sync. If it is a copy, offer to remove it and the Claude
  symlink; it is not needed after setup.

## Sync

For a project set up by this skill, to take in template improvements made since. Every render
records what it wrote in `docs/archive/project-setup.lock.json`.

```bash
node <skill-dir>/scripts/scaffold.mjs --answers <target>/docs/archive/project-setup.answers.json --target <target> --sync --dry-run
node <skill-dir>/scripts/scaffold.mjs --answers <target>/docs/archive/project-setup.answers.json --target <target> --sync
```

- Missing files are created; files the project never edited are updated; files only the project
  changed are left alone.
- Files changed on both sides are merged three-way against the render the project last took
  (found in git history, or rendered from the lock's package version). Clean merges are written
  in place and listed under **merged**: read their diffs. Overlaps are listed under
  **conflict**, with the merge and its conflict markers in `.project-setup/sync/<path>`; with no
  base, under **merge** with the plain new render there. Resolve each keeping the project's
  intent, copy it over the file, then delete `.project-setup/`.
- `skip` in the answers file lists paths, folders or pieces (`manifest.json` → `pieces`) the
  project keeps as its own; sync never touches them. Add with `--skip <x>`, remove with
  `--unskip <x>`. Ask before skipping on the user's behalf.
- An unresolved variable means a template gained one: add it to the answers file (check
  [intake.md](references/intake.md) for its meaning) and rerun.
- Fill any FILL markers in newly created files, then run the step 8 checks.

**No answers file** (set up by hand, adapted from an old version, or the repository the setup
came from): run `scaffold.mjs --init --target <target> --from auto` once. It drafts the answers
with `detect.mjs`, finds the released version whose render matches the most files (or take
`--from <version>`), records that render in the lock as the merge base, and changes no other
file. Review the drafted answers and its list of files sync would create; `--skip` the ones the
project keeps as its own (for example its own Stop hook: `agent-guard`), then sync.

Never pass `--force` without the user's yes; `--sync` writes an edited file only as a clean merge.

## Files in this skill

| Path | What |
| --- | --- |
| `templates/` | The output tree. `manifest.json` gates files on flags and renames dotfiles. |
| `scripts/scaffold.mjs` | Renderer: `{{VAR}}`, `{{#if}}/{{else}}/{{/if}}`, `{{#unless}}`, `{{#each APPS}}`, `__APP_DIR__` paths; lock file, `--sync` (three-way merge, `skip`) and `--init`. |
| `scripts/usage-count.mjs` | Anonymous usage counter: one request with no data on a project's first render and on an applied sync. Off in CI and with `DO_NOT_TRACK=1`. |
| `templates/scripts/checks/docs-check.mjs` | Ships into the project: placeholders, FILL markers, links, anchors, line budgets, stale skill catalog, dependencies missing from library-docs. |
| `templates/scripts/checks/stale-context.mjs` | Ships into the project; docs-check runs it. A doc naming a path or package script that git knows was removed (in a commit or in the uncommitted changes) is an error, with the commit and where a moved file went; a doc last changed long before the code it names kept changing is a warning. Names the repository never had are not reported. |
| `templates/scripts/checks/pin-check.mjs` | Ships into the project; the `/pin` skill runs it. Runs the pinning tests twice on the committed code, then changes the named source files one token at a time in a scratch worktree and lists every change the pins do not notice. Tests run through `test-proof.mjs`'s runners. |
| `templates/scripts/checks/plant-bugs.mjs` | Ships into the project: plants small bugs in a scratch worktree and runs tests against each. `test-proof.mjs` uses it on the lines a branch changed (the tests must catch 80%), `pin-check.mjs` on the files it is given. |
| `templates/scripts/checks/weak-tests.mjs` | Ships into the project; the Stop hook runs it. Reports new test cases that cannot fail for a real bug: self-comparisons, no check, only "is defined" or "was called", snapshots. |
| `templates/scripts/skills/index.mjs` | Ships into the project: generates `.agents/skills-index.md` from each `SKILL.md`; `--check` for CI. |
| `templates/scripts/checks/agent-stop.mjs` | Ships into the project: Stop hook for Claude Code and Codex (`--codex`) — docs-check, lint, typecheck, `fallow audit` and `design-check --files` on changed files, plus a transcript check for a passing test run after the last code edit and a diff check for skipped, focused or deleted tests; failures returned to the agent. |
| `templates/scripts/checks/agent-guard.mjs` | Ships into the project: PreToolUse guard for Claude Code and Codex (`--codex`: asks become denies handed to the person, edits are read from the patch) — denies `--no-verify`, credentials in edits, `.env` reads and an unreviewed `gh pr create`; asks before pushing to the default branch or forcing. Observe-only when adopting; `--report` counts decisions; `--summary` is the last week in one sentence, shown once a week by a SessionStart hook (`--weekly`); `--mark review|security-audit` records the reviewed `HEAD` for the pre-PR gate. |
| `templates/scripts/checks/evidence.mjs` | Ships into the project (GitHub, full preset): `publish` pushes the marks on `HEAD` and the `/verify` screenshots to `refs/agent-evidence/<sha>` (the guard runs it when the agent pushes or opens a PR; by hand otherwise); `comment` is the Evidence workflow's one comment per PR. |
| `scripts/update-notes.mjs` | The body of the monthly update pull request (`.github/workflows/agentic-update.yml` in a GitHub project): the changelog since the version in the project's lock, and the files staged for a merge by hand. |
| `scripts/use-with.mjs` | `agentic-boilerplate with <superpowers\|spec-kit\|goal> [--write]`: rules for using the gate next to that tool, in the project's own commands. |
| `templates/scripts/checks/design-check.mjs` | Ships into the project with `design-check.json` and `context/design-baseline.json`: holds design findings at their baseline (file size and route size for SRP, the same value list in two files for DRY, literal branching for open/closed, one-implementation interfaces outside ports for YAGNI, configurable `forbid` patterns for layering). `--files` for the Stop hook, `--base` (CI) fails a baseline entry added or raised without the developer's reason, `--update` lowers the baseline, `--init` records an adopted codebase's findings. |
| `templates/scripts/checks/deps-audit.mjs` | Ships into the project: CI audit of production dependencies, command chosen by lockfile. |
| `references/upstream-reporting.md` | What to do when this skill has a bug or an inconsistency: severity rules, redaction, issue vs PR. |
| `scripts/detect.mjs` | Read-only inventory of a target: mode, draft answers, tooling, layers, conflicts. |
| `scripts/token-audit.mjs` | Read-only audit of always-loaded context (instructions, skills, MCP servers, plugins) against usage in recent transcripts. |
| `snippets/ts/` | Code copied by hand during step 4. |
| `references/` | Intake, presets, invariants, doc-system rationale, skills catalog. |
