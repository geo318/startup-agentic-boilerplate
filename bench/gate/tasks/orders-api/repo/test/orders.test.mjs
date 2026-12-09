import assert from "node:assert/strict";
import test from "node:test";
import { createStore, handle } from "../src/orders.mjs";

const store = createStore([
  { id: "o1", status: "paid", createdAt: "2026-01-01T10:00:00Z", total: 10 },
  { id: "o2", status: "open", createdAt: "2026-01-02T10:00:00Z", total: 20 },
]);

test("gets one order", () => {
  assert.deepEqual(handle(store, { method: "GET", url: "/orders/o1" }).body.total, 10);
});

test("filters by status", () => {
  const { body } = handle(store, { method: "GET", url: "/orders?status=PAID" });
  assert.deepEqual(body.items.map((order) => order.id), ["o1"]);
});

test("unknown order is 404", () => {
  assert.equal(handle(store, { method: "GET", url: "/orders/nope" }).status, 404);
});
