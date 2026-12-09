# Plan: split money exactly

Implement `split` and `allocate` in `src/money.mjs`. No dependencies. Amounts are strings in
and strings out; never do the arithmetic in floating point.

Currencies and their decimals: `JPY` 0, `USD` 2, `EUR` 2, `KWD` 3.

1. An unknown currency throws an `Error` naming it.
2. An amount is a decimal string such as `10`, `10.5`, `-3.25`. One with more decimals than its
   currency allows, or that is not a number, throws an `Error`.
3. Results are formatted with exactly the currency's decimals: `3.40` for USD, `100` for JPY,
   `0.334` for KWD. Zero is `0.00` for USD, never `-0.00`.
4. `split(amount, currency, parts)` returns `parts` amounts that add up exactly to `amount`. They
   differ by at most one minor unit (one cent for USD), and the larger ones come first.
   `parts` must be a whole number of at least 1, or it throws a `RangeError`.
5. `allocate(amount, currency, weights)` splits in proportion to `weights` (non-negative
   numbers) and adds up exactly to `amount`. Each part gets the floor of its exact share in minor
   units; the leftover units go one each to the parts with the largest remainder, and equal
   remainders to the earlier part. A zero weight gets zero.
6. `allocate` throws a `RangeError` when `weights` is empty, has a negative number, or adds up
   to zero.
7. A negative amount splits like the positive amount with every part negated.
