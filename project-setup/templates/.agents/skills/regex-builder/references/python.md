# Python: PRegEx

Install `pregex`. [Docs](https://github.com/manoss96/pregex). Checked with 2.3.3 on Python 3.13.

```python
import re

from pregex.core.assertions import MatchAtEnd, MatchAtStart
from pregex.core.classes import AnyDigit, AnyUppercaseLetter
from pregex.core.groups import Capture
from pregex.core.quantifiers import AtLeastAtMost, Exactly, OneOrMore

client_code = AtLeastAtMost(AnyUppercaseLetter(), 2, 4)
year = Exactly(AnyDigit(), 4)

# ACME-2026-0042
_invoice_number = (
    Capture(client_code, "client")
    + "-"
    + Capture(year, "year")
    + "-"
    + Capture(OneOrMore(AnyDigit()), "number")
)
INVOICE_NUMBER = re.compile(MatchAtStart(MatchAtEnd(_invoice_number)).get_pattern(), re.ASCII)
# \A(?P<client>[A-Z]{2,4})-(?P<year>\d{4})-(?P<number>\d+)\Z

match = INVOICE_NUMBER.search(text)
client = match["client"] if match else None
```

Compile with `re.compile(pattern.get_pattern(), flags)`: the rest of the code then sees a normal
`re.Pattern`, and the flags are yours.

| Need | Use |
| --- | --- |
| Sequence, literal text | `+`; a string (escaped for you) |
| `*`, `+`, `?`, `{n}`, `{n,m}` | `Indefinite`, `OneOrMore`, `Optional`, `Exactly`, `AtLeastAtMost` |
| Lazy repeat | `OneOrMore(x, is_greedy=False)` |
| Alternatives | `Either(a, b)` |
| Character sets | `AnyFrom("+", "-")`, `AnyBetween("a", "f")`, joined with `\|`; `AnyButFrom(...)` |
| Whole string, line | `MatchAtStart`, `MatchAtEnd`; `MatchAtLineStart`, `MatchAtLineEnd` |
| Look around | `FollowedBy(x, after)`, `PrecededBy(x, before)`, `NotFollowedBy`, `NotPrecededBy` |
| Backreference | `Backreference("name")` to a named `Capture` |
| Raw part | `Pregex(r"...", escape=False)` |

## Traps

- `AnyDigit()`, and `AnyBetween("0", "9")` too, become `\d`, which in Python also matches digits such
  as `٣`. Compile with `re.ASCII` unless you want those.
- `get_compiled_pattern()` always sets `MULTILINE` and `DOTALL`. When you compile yourself, add
  `re.MULTILINE` for the line assertions, and `re.DOTALL` for `Any()` to match a newline.
- `pregex.core` exports `Optional`, which clashes with `typing.Optional`. Import names one by one,
  never `*`.
- The last release is from January 2023. On Python 3.12 and later its first import prints
  `SyntaxWarning: invalid escape sequence`. If the tests turn warnings into errors, ignore that one
  warning; do not turn the setting off.
