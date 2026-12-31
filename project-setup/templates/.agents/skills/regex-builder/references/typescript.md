# TypeScript and JavaScript: ts-regex-builder

Install `ts-regex-builder`. [Docs](https://callstack.github.io/ts-regex-builder/). Checked with 1.8.2.
It returns a normal `RegExp`.

```ts
import { buildRegExp, capture, charRange, digit, endOfString, oneOrMore, repeat, startOfString } from "ts-regex-builder";

const clientCode = repeat(charRange("A", "Z"), { min: 2, max: 4 });
const year = repeat(digit, 4);

// ACME-2026-0042
export const INVOICE_NUMBER = buildRegExp([
  startOfString,
  capture(clientCode, { name: "client" }),
  "-",
  capture(year, { name: "year" }),
  "-",
  capture(oneOrMore(digit), { name: "number" }),
  endOfString,
]);
// /^(?<client>[A-Z]{2,4})-(?<year>\d{4})-(?<number>\d+)$/

const client = INVOICE_NUMBER.exec(input)?.groups?.client;
```

| Need | Use |
| --- | --- |
| Sequence, literal text | an array; a string (escaped for you) |
| `*`, `+`, `?`, `{n,m}` | `zeroOrMore`, `oneOrMore`, `optional`, `repeat(x, { min, max })` |
| Lazy repeat | `oneOrMore(x, { greedy: false })` |
| Alternatives | `choiceOf(a, b)` |
| Character sets | `anyOf("+-")`, `charRange("a", "f")`, `charClass(...)`, `negated(...)` |
| `.`, `\d`, `\w`, `\s`, `\b` | `any`, `digit`, `word`, `whitespace`, `wordBoundary` |
| Look around | `lookahead`, `negativeLookahead`, `lookbehind`, `negativeLookbehind` |
| Backreference | `ref("name")` to a named `capture` |
| Flags | second argument: `buildRegExp(x, { ignoreCase: true, global: true })` |

## Traps

- A `RegExp` may be used as an element (`/[a-f0-9]/`), but its own flags are dropped: `/x/i` inside a
  sequence matches only `x`. Set flags on the outer `buildRegExp`.
- A shared pattern with `global: true` keeps `lastIndex` between `test` and `exec` calls, so every
  other call can fail. Use `global` only with `matchAll` and `replaceAll`.
- `any` does not match a newline unless `dotAll: true` is set.
- `word` and `charRange("a", "z")` are ASCII only. For letters in any language use
  `unicodeProperty("Letter")` with `{ unicode: true }`.
