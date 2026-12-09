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

const SECRET = "orders-cursor-v1";

function sign(text) {
  let hash = 2166136261;
  for (const char of SECRET + text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return hash.toString(36);
}

function encodeCursor(order) {
  const text = `${order.createdAt}|${order.id}`;
  return Buffer.from(`${text}|${sign(text)}`).toString("base64url");
}

function decodeCursor(cursor) {
  const parts = Buffer.from(cursor, "base64url").toString().split("|");
  if (parts.length !== 3 || sign(`${parts[0]}|${parts[1]}`) !== parts[2]) return null;
  return { createdAt: parts[0], id: parts[1] };
}

const newerFirst = (a, b) =>
  a.createdAt === b.createdAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.createdAt < b.createdAt ? 1 : -1;

function listOrders(store, searchParams) {
  let items = [...store.orders];
  const status = searchParams.get("status");
  if (status) {
    items = items.filter((order) => order.status === status.toLowerCase());
  }
  let limit = 20;
  if (searchParams.has("limit")) {
    const raw = searchParams.get("limit");
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 100) {
      return json(400, { error: "limit must be a whole number from 1 to 100" });
    }
    limit = Number(raw);
  }
  items.sort(newerFirst);
  if (searchParams.has("cursor")) {
    const after = decodeCursor(searchParams.get("cursor"));
    if (!after) return json(400, { error: "invalid cursor" });
    items = items.filter((order) => newerFirst(after, order) < 0);
  }
  const page = items.slice(0, limit);
  const nextCursor = items.length > limit ? encodeCursor(page[page.length - 1]) : null;
  return json(200, { items: page, nextCursor });
}
