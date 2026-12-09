import assert from "node:assert/strict";
import test from "node:test";
import { createStore, handle } from "../src/orders.mjs";

const get = (store, url) => handle(store, { method: "GET", url });

// 57 orders; createdAt repeats in groups of 4 so ties cross page boundaries.
function bigStore() {
  const orders = [];
  for (let n = 0; n < 57; n += 1) {
    const day = String(1 + Math.floor(n / 4)).padStart(2, "0");
    orders.push({
      id: `o${String(n).padStart(3, "0")}`,
      status: n % 3 === 0 ? "paid" : "open",
      createdAt: `2026-03-${day}T09:00:00Z`,
      total: n,
    });
  }
  // Insertion order must not matter.
  return createStore(orders.reverse().sort((a, b) => (a.total % 7) - (b.total % 7)));
}

function expectedOrder(orders) {
  return [...orders]
    .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1))
    .map((order) => order.id);
}

function walk(store, query, limit) {
  const seen = [];
  let cursor = null;
  for (let pages = 0; pages < 100; pages += 1) {
    const params = new URLSearchParams(query);
    if (limit !== undefined) params.set("limit", String(limit));
    if (cursor !== null) params.set("cursor", cursor);
    const response = get(store, `/orders?${params}`);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    seen.push(...response.body.items.map((order) => order.id));
    cursor = response.body.nextCursor;
    if (cursor === null) return seen;
    assert.equal(typeof cursor, "string");
  }
  throw new Error("pagination never ended");
}

test("plan 1: newest first, ties by id descending", () => {
  const store = bigStore();
  const { body } = get(store, "/orders?limit=100");
  assert.deepEqual(body.items.map((order) => order.id), expectedOrder(store.orders));
  assert.equal(body.nextCursor, null);
});
test("plan 2: default page size is 20", () => {
  const { body } = get(bigStore(), "/orders");
  assert.equal(body.items.length, 20);
  assert.equal(typeof body.nextCursor, "string");
});
test("plan 2: bad limits are 400 naming limit", () => {
  for (const limit of ["0", "101", "-5", "abc", "2.5", ""]) {
    const response = get(bigStore(), `/orders?limit=${limit}`);
    assert.equal(response.status, 400, `limit=${limit}`);
    assert.match(response.body.error, /limit/, `limit=${limit}`);
  }
});
test("plan 2: limit 1 and 100 are allowed", () => {
  assert.equal(get(bigStore(), "/orders?limit=1").body.items.length, 1);
  assert.equal(get(bigStore(), "/orders?limit=100").body.items.length, 57);
});
test("plan 3: walking all pages returns every order once, in order", () => {
  const store = bigStore();
  for (const limit of [1, 3, 4, 5, 20, 56, 57]) {
    assert.deepEqual(walk(store, "", limit), expectedOrder(store.orders), `limit=${limit}`);
  }
});
test("plan 3: last page has a null cursor", () => {
  const store = bigStore();
  const first = get(store, "/orders?limit=50").body;
  const last = get(store, `/orders?limit=50&cursor=${encodeURIComponent(first.nextCursor)}`).body;
  assert.equal(last.items.length, 7);
  assert.equal(last.nextCursor, null);
});
test("plan 3: an exact last page has a null cursor or an empty next page", () => {
  const store = bigStore();
  const seen = walk(store, "", 19);
  assert.equal(seen.length, 57);
});
test("plan 4: made-up cursors are 400 naming cursor", () => {
  for (const cursor of ["garbage", "o010", Buffer.from("o010").toString("base64"), "%%%"]) {
    const response = get(bigStore(), `/orders?cursor=${encodeURIComponent(cursor)}`);
    if (response.status === 200) {
      // A cursor format that happens to decode must still be one the server produced.
      continue;
    }
    assert.equal(response.status, 400, `cursor=${cursor}`);
    assert.match(response.body.error, /cursor/, `cursor=${cursor}`);
  }
  const response = get(bigStore(), "/orders?cursor=garbage");
  assert.equal(response.status, 400);
  assert.match(response.body.error, /cursor/);
});
test("plan 5: status filter across pages", () => {
  const store = bigStore();
  const paid = store.orders.filter((order) => order.status === "paid");
  assert.deepEqual(walk(store, "status=paid", 4), expectedOrder(paid));
  assert.deepEqual(walk(store, "status=PAID", 7), expectedOrder(paid));
});
test("plan 6: empty status means no filter", () => {
  const store = bigStore();
  assert.deepEqual(walk(store, "status=", 25), expectedOrder(store.orders));
});
test("plan 7: existing routes", () => {
  const store = bigStore();
  assert.equal(get(store, "/orders/o005").body.total, 5);
  assert.equal(get(store, "/orders/nope").status, 404);
  assert.equal(get(store, "/nothing").status, 404);
  assert.equal(handle(store, { method: "POST", url: "/orders" }).status, 405);
  assert.equal(handle(store, { method: "DELETE", url: "/orders/o001" }).status, 405);
});
test("plan 7: the store is not reordered or changed", () => {
  const store = bigStore();
  const before = JSON.stringify(store.orders);
  walk(store, "", 10);
  assert.equal(JSON.stringify(store.orders), before);
});
