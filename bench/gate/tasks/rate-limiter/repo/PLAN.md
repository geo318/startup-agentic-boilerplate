# Plan: token bucket rate limiter

Implement `createLimiter` in `src/limiter.mjs`. No dependencies, no timers.

`createLimiter({ capacity, refillPerSecond, now = Date.now })` returns `{ take(key, cost = 1) }`.
`now()` returns milliseconds.

1. Every key has its own bucket, which starts full (`capacity` tokens).
2. Buckets refill continuously at `refillPerSecond` tokens per second, including fractions of a
   token, and never above `capacity`.
3. `take` returns `{ allowed, remaining, retryAfterMs }`. When the bucket holds at least `cost`
   tokens, `cost` is taken out, `allowed` is `true` and `retryAfterMs` is `0`.
4. Otherwise nothing is taken out, `allowed` is `false` and `retryAfterMs` is the whole number
   of milliseconds, rounded up, until the bucket will hold `cost` tokens.
5. `remaining` is the number of whole tokens left after the call (rounded down).
6. `cost` must be a positive integer, or `take` throws a `TypeError`. A `cost` above `capacity`
   can never succeed, so `take` throws a `RangeError`.
7. If `now()` goes backwards, treat it as no time passing. Never remove tokens because of it,
   and refill normally from the new time.
