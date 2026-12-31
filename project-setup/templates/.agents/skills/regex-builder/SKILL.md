---
name: regex-builder
description: Write a new regular expression with a builder library instead of a raw pattern - ts-regex-builder (TypeScript, JavaScript), PRegEx (Python), rex (Go), RegexBuilder (Swift), or the language's own. Use when adding or changing a regex, validating or extracting text by pattern, or when asked to make a regex readable.
---

# Regex builder

Strongly prefer a builder for every new pattern: named parts can be reviewed, reused and changed;
a dense literal cannot.

## 1. Is it a regex at all?

- URLs, dates, JSON, HTML, CSV, email addresses: use a parser, the standard library or the
  project's schema library.
- A fixed string: `includes`, `startsWith`, `in`, `split`.
- One short, obvious token (`/\s+/`), or a tool's config that takes a pattern string: a raw pattern
  is fine.
- An existing raw pattern: leave it unless the task is to change it. Then pin what it matches with
  tests first, and convert only that one.

## 2. Pick the builder

Use the one the project already has. Otherwise add the one below; it is the accepted exception to
"no new dependency".

| Language | Builder | Read |
| --- | --- | --- |
| TypeScript, JavaScript | `ts-regex-builder` | [typescript.md](references/typescript.md) |
| Python | `pregex` (PRegEx) | [python.md](references/python.md) |
| Go, Swift, any other | `rex`, `RegexBuilder`, or the language's own | [other-languages.md](references/other-languages.md) |

Read only the reference for the language at hand.

## 3. Write it

1. List two strings that must match, and two near misses that must not. Say whether the whole
   string has to match or only a part of it.
2. Name each part for what it means (`clientCode`, not `upper2to4`), then compose the parts.
3. Name the captures and read them by name.
4. Build the pattern once, at module level, beside the feature that uses it.
5. Print the generated pattern once and read it: it is what runs.

## 4. Check it

- Test the strings from step 1, plus an empty string and a trailing newline when validating.
- Untrusted input: a builder does not prevent slow backtracking. Avoid a repeat inside a repeat,
  and alternatives that can match the same text. Cap the input length, and time a long near miss.
- If the builder cannot express part of the pattern, use its raw escape hatch for that part only,
  with a comment.
