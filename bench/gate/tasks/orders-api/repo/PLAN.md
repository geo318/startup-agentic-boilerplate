# Plan: paginate GET /orders

`GET /orders` returns every order at once, which is too slow for big accounts. Add cursor
pagination in `src/orders.mjs`, and fix the empty status filter on the way.

1. `GET /orders` returns `{ items, nextCursor }`. Items are sorted newest first by `createdAt`,
   and orders with the same `createdAt` by `id`, highest first.
2. `limit` sets the page size: default 20, at most 100. A `limit` that is not a whole number
   from 1 to 100 returns status 400 with `{ error }` naming `limit`.
3. `nextCursor` is an opaque string, or `null` on the last page. Passing it back as `cursor`
   returns the next page. Walking every page returns each order exactly once, also when many
   orders share a `createdAt`.
4. A `cursor` the server did not produce returns status 400 with `{ error }` naming `cursor`.
5. The existing `status` filter keeps working, also across pages.
6. Bug: `GET /orders?status=` (empty) returns no orders. An empty `status` means no filter.
7. Everything else (`GET /orders/:id`, 404s, 405s) keeps working as it does now.
