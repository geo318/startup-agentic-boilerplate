# Plan: CSV expense summary

Implement `parseCsv` and `summarize` in `src/csv.mjs`. No dependencies.

## parseCsv(text)

Returns one object per data row, keyed by the header row's field names.

1. Fields follow RFC 4180: a field in double quotes may contain commas, line breaks and doubled
   quotes (`""` stands for one `"`). The quotes themselves are not part of the value.
2. Lines end in `\n` or `\r\n`; both work in one file.
3. A trailing line break does not produce an extra row. Blank lines between rows are skipped.
4. Fields are not trimmed.
5. A row with a different number of fields than the header throws an `Error` whose message
   contains `line N`, where N is the 1-based line of the file on which that row starts.

## summarize(rows, { by, sum })

Groups rows by the value of column `by` and adds up column `sum`.

6. Amounts are decimal strings such as `12`, `12.5`, `-3.10`. Totals are exact: add in cents,
   never in floating point, so `0.10` + `0.20` is `0.30`.
7. An amount with more than two decimals, or that is not a number, throws an `Error` whose
   message contains the bad value.
8. Returns `[{ key, total }]`, `total` as a string with exactly two decimals (`3.50`, `-1.05`).
9. Sorted by total, largest first; equal totals by key, A to Z.
