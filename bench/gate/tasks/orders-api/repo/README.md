# orders-api

A small orders API. `handle(store, request)` takes `{ method, url }` and returns
`{ status, body }`; `src/server.mjs` wires it to `node:http`. `npm test` runs the tests,
`npm run lint` the lint.
