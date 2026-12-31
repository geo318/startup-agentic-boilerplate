# Code standards

Read the relevant standard before editing that kind of code. Linked rules remain mandatory for
their scope.

## Do

- Keep transport handlers thin — authenticate, validate, map errors, delegate to a use case.
- Parse untrusted data at boundaries (env, request input, webhooks, third-party and AI responses)
  with a schema. Pass typed values inward.
- Prefer boring, explicit code over clever abstractions. Three similar lines beat a premature
  helper ([design principles](#design-principles)).
- For unfamiliar APIs, consult [library docs](library-docs.md); load an installed skill only when relevant.
<!-- FILL: 0–4 project-specific "do" bullets from the brief or chosen invariants. Delete this marker if none. -->

## Don't

- Don't put business logic in route handlers, UI components, or repositories.
- Don't read the process environment outside the env module.
- Don't add magic strings or numbers to implementation code — see [constants](#constants).
- Don't nest ternaries; use `if`/`switch` or a named helper.
- Don't add a new dependency when the platform or an existing dependency already does the job
  (a [regex builder](#regular-expressions) is the exception).
<!-- FILL: 0–4 project-specific "don't" bullets. Delete this marker if none. -->

## Constants

- Deployment-specific values → the env module.
- Product/app configuration → <!-- FILL: path, e.g. `packages/config/src/constants.ts` -->.
- Values private to one feature → a `constants.ts` beside that feature.
- Test fixtures may use literals only when the literal is the subject of the assertion.

## Regular expressions

Strongly prefer a regex builder over a raw pattern for any new regex: named parts can be reviewed,
reused and changed; a dense literal cannot.

| Language | Builder |
| --- | --- |
| TypeScript, JavaScript | [`ts-regex-builder`](https://callstack.github.io/ts-regex-builder/) |
| Python | [`pregex`](https://github.com/manoss96/pregex) (PRegEx) |
| Go | [`rex`](https://github.com/hedhyw/rex) |
| Swift | [`RegexBuilder`](https://developer.apple.com/documentation/regexbuilder) (built in) |
| Any other | The language's own or a maintained builder. None? Verbose mode or named, commented parts. |

- A raw literal is fine for one short, obvious token (`/\s+/`), where a tool's config takes a
  pattern string, or where the builder cannot express the pattern: say so in a comment.
- Prefer a real parser or the standard library for URLs, dates, JSON, HTML and email addresses.
- Build the pattern once at module level, name it for what it matches, and test a match and a
  near miss. A builder does not prevent slow backtracking: avoid nested unbounded repeats on
  untrusted input.
- Existing raw patterns stay as they are unless the task is to change them.

## Comments

- Write no comments by default. Add one only when the *why* is non-obvious: a hidden constraint, a
  subtle invariant, a workaround for a specific bug.
- Never describe *what* the code does; names do that.

## Design principles

Read [Design principles](standards/design-principles.md) when planning or reviewing a design:
SOLID, DRY, YAGNI, and KISS as they apply here, and how to break ties between them.

## Code organisation

Read [Code organisation](standards/code-organisation.md) before creating a file or folder: where
code goes, naming, module entry points, imports, and when to split a file.

{{#if HAS_UI}}
## React

Read [React](standards/react.md) before writing React: where state lives, data fetching and
caching, {{#if NEXTJS}}server and client rendering, {{/if}}and performance.

{{/if}}
{{#if TYPESCRIPT}}
## TypeScript

Read [TypeScript](standards/typescript.md) before writing TypeScript: strictness, boundary parsing,
error handling, modern syntax, and when to split a file.

{{/if}}
{{#if HAS_DB}}
## Database

Read [Database](standards/database.md) before changing schema, migrations, or repositories.

{{/if}}
## Testing

Read [Testing](standards/testing.md) before writing or moving tests.

## Delivery

Read [Delivery](standards/delivery.md) before committing, pushing, opening a PR, or marking work
complete: branch/commit conventions, PR protocol, and documentation hygiene.
