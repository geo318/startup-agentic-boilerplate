# Go, Swift and other languages

## Go: rex

`go get github.com/hedhyw/rex`. [Docs](https://github.com/hedhyw/rex). Checked with 1.1.0. It returns a
normal `*regexp.Regexp`.

```go
import "github.com/hedhyw/rex/pkg/rex"

// ACME-2026-0042
var invoiceNumber = rex.New(
	rex.Chars.Begin(),
	rex.Group.Define(rex.Chars.Upper().Repeat().Between(2, 4)).WithName("client"),
	rex.Common.Text("-"),
	rex.Group.Define(rex.Chars.Digits().Repeat().Exactly(4)).WithName("year"),
	rex.Common.Text("-"),
	rex.Group.Define(rex.Chars.Digits().Repeat().OneOrMore()).WithName("number"),
	rex.Chars.End(),
).MustCompile()
```

`rex.Common.Text` escapes its text; `rex.Common.Raw` does not. Go's engine runs in linear time, and has
no look-around or backreferences.

## Swift: RegexBuilder

Built in from Swift 5.7 (iOS 16, macOS 13): `import RegexBuilder`, then `Regex { ... }` with
`Capture`, `OneOrMore`, `Repeat`, `ChoiceOf` and `Anchor`.
[Docs](https://developer.apple.com/documentation/regexbuilder). For an older deployment target, use the
fallback below.

## Any other language

1. The language's own builder, if it has one.
2. Otherwise search its package registry. Take a library only if it returns the language's native
   regex type, escapes literal text, supports named captures, has a licence the project can use,
   and installs on the project's version. Run one pattern through it before adopting it.
3. None fits: build the pattern from named string parts, or use the engine's verbose mode (`(?x)`,
   where whitespace and comments are ignored) with one commented part per line. Escape literal
   text with the language's own escape function.
