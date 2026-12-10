# Use it with Superpowers, Spec Kit and `/goal`

Those tools decide **how the agent works**: what it plans, in what order, and when it keeps
going. This project decides **when the work counts as done**: hooks and CI that check with exit
codes. They fit together, and each pairing has one or two places where they touch. This page
names them, and one command writes the matching rules for your agent:

```bash
npx @geo318/agentic-boilerplate with superpowers --write   # or: spec-kit, goal
```

Without `--write` it only prints the rules. With it, a project set up by `project-setup` gets
them in `context/standards/working-with.md` plus one routing row in `AGENTS.md`; any other
project gets them in `AGENTS.md` or `CLAUDE.md`, between markers. Run it again after your
commands change and it refreshes the block in place. It changes no hook and no setting.

Checked against Superpowers 7.0, Spec Kit's documentation and Claude Code's `/goal` page in
December 2026. None of the three was run together with the gate for this page yet: if a pairing
behaves differently for you, [open an issue](https://github.com/geo318/startup-agentic-boilerplate/issues).

## Superpowers

[Superpowers](https://github.com/obra/superpowers) is a skills plugin: brainstorming, plans,
test-driven development, a review after each task, and a skill for finishing a branch. Its
skills are instructions the agent follows, and nothing checks afterwards that it did. The gate
is that check.

| Superpowers does | The gate adds |
| --- | --- |
| `test-driven-development`, `verification-before-completion`: tells the agent to run the tests before it claims anything | The Stop hook reads the transcript for a passing test run after the last code edit (a piped run counts only if its output shows the pass summary), and sends the work back when there is none |
| `requesting-code-review`: a reviewer subagent after each task | Before a PR, one fresh review of the whole branch recorded on the exact commit, by a reviewer and never by the session that built it, and the test proof |
| `finishing-a-development-branch`: merge, push, open a PR or discard | The guard asks you before a push to the default branch, a force push, `gh pr merge`, and deleting a directory tree or a remote branch |
| `using-git-worktrees` | Marks are per worktree, so a review recorded in one checkout does not vouch for another |

Where they touch: Superpowers' per-task review does not record the gate's review mark, so in
strict mode `gh pr create` is denied until the fresh review and the test proof ran on `HEAD`.
The preset tells the agent to do both before it finishes the branch, so the denial is not a
surprise at the end.

## Spec Kit

[Spec Kit](https://github.com/github/spec-kit) drives the work from a specification:
`/speckit.specify`, `/speckit.plan`, `/speckit.tasks`, `/speckit.implement`. It keeps its files
in `.specify/` and writes each feature to `specs/<number>-<feature>/`.

| Spec Kit does | The gate adds |
| --- | --- |
| `spec.md`, `plan.md`, `tasks.md`: what to build and in what order | `AGENTS.md` and `context/`: what is true about the codebase, kept true by `docs-check` |
| `/speckit.implement` ticks tasks off as it goes | The Stop hook checks that tests ran and passed after the last edit. A ticked task is not evidence |
| `/speckit.analyze`, `/speckit.checklist`: is the spec consistent | Is the code right: the test proof, the fresh review (give it the feature's `spec.md`) and `/verify` |

Where they touch:

- `docs-check` reads every Markdown file in the repository. It now skips `.specify/` (Spec
  Kit's own templates) and still checks `specs/`, so a dead link in a spec fails like any other.
- Two rule books: `.specify/memory/constitution.md` and this project's `AGENTS.md` and
  invariants. Keep the constitution about how specs are written and point it at `AGENTS.md` for
  the code rules, so they cannot drift apart.

## `/goal`

[`/goal`](https://code.claude.com/docs/en/goal) keeps Claude Code working until a condition
holds. After each turn a small model reads the conversation and decides. It runs no command and
opens no file, so it can only judge what the agent showed it.

| `/goal` does | The gate adds |
| --- | --- |
| Starts the next turn until the condition is met | Runs lint, typecheck and the transcript test check after every turn, with exit codes |
| Judges from what the agent wrote | Does not take the agent's word: no passing test run in the transcript means the work goes back |
| Runs in whatever permission mode you chose | One-way doors still stop for your yes |

Where they touch: `/goal` is itself a Stop hook, and while it keeps a session going Claude Code
tells every Stop hook that a hook is already continuing the session. This project's Stop hook
used to read that as "I already sent the work back" and skipped its checks, so under a goal it
checked the first turn only. It now remembers its own send-backs instead: it checks every turn
of a goal, and still never sends the work back twice in a row.

Write the condition so the proof shows up in the conversation. `with goal` prints one with
your project's commands filled in:

```text
/goal <what must be true when this is finished>. Proven when `npm test` exits 0, run unpiped
after the last code edit, `npm run lint` is clean, and the last turn ended without the Stop
hook sending the work back. No existing test is edited, skipped or deleted. Or stop after 30
turns and list what is left.
```
