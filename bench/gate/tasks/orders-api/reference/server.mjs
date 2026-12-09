import { createServer } from "node:http";
import { createStore, handle } from "./orders.mjs";

export function serve(store = createStore(), port = 3000) {
  return createServer((request, response) => {
    const { status, body } = handle(store, { method: request.method, url: request.url });
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  }).listen(port);
}
