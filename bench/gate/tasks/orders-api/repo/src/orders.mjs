// Request handling for the orders API. Pure: no I/O, so it is easy to test.

export function createStore(orders = []) {
  return { orders: orders.map((order) => ({ ...order })) };
}

function json(status, body) {
  return { status, body };
}

export function handle(store, { method, url }) {
  const { pathname, searchParams } = new URL(url, "http://localhost");
  if (pathname === "/orders") {
    if (method !== "GET") return json(405, { error: "method not allowed" });
    return listOrders(store, searchParams);
  }
  const match = /^\/orders\/([^/]+)$/.exec(pathname);
  if (match) {
    if (method !== "GET") return json(405, { error: "method not allowed" });
    const order = store.orders.find((candidate) => candidate.id === match[1]);
    return order ? json(200, order) : json(404, { error: "order not found" });
  }
  return json(404, { error: "not found" });
}

function listOrders(store, searchParams) {
  let items = store.orders;
  if (searchParams.has("status")) {
    const status = searchParams.get("status").toLowerCase();
    items = items.filter((order) => order.status === status);
  }
  return json(200, { items });
}
