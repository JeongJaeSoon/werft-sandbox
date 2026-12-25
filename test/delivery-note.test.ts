import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import * as store from "../src/store/orders.js";

const item = [{ sku: "a", quantity: 1, unitPrice: 500 }];
let server: Server;
let base: string;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => store.clear());

const patch = async (id: string, body: unknown) => {
  const r = await fetch(`${base}/orders/${id}/delivery-note`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as any };
};

describe("PATCH /orders/:id/delivery-note", () => {
  it("updates the note and trims it", async () => {
    const o = store.insert("c1", item, 0);
    const res = await patch(o.id, { deliveryNote: "  경비실에 맡겨주세요  " });
    expect(res.status).toBe(200);
    expect(res.body.deliveryNote).toBe("경비실에 맡겨주세요");
    expect(store.find(o.id)?.deliveryNote).toBe("경비실에 맡겨주세요");
  });

  it("clears the note with null or an empty string", async () => {
    const o = store.insert("c1", item, 0, "문 앞");
    expect((await patch(o.id, { deliveryNote: null })).body.deliveryNote).toBeNull();
    store.setDeliveryNote(o.id, "문 앞");
    expect((await patch(o.id, { deliveryNote: "  " })).body.deliveryNote).toBeNull();
  });

  it("allows paid orders", async () => {
    const o = store.insert("c1", item, 0);
    store.setStatus(o.id, "paid");
    expect((await patch(o.id, { deliveryNote: "x" })).status).toBe(200);
  });

  it("rejects cancelled orders with 409", async () => {
    const o = store.insert("c1", item, 0);
    store.setStatus(o.id, "cancelled");
    expect((await patch(o.id, { deliveryNote: "x" })).status).toBe(409);
  });

  it("returns 404 for unknown orders", async () => {
    expect((await patch("nope", { deliveryNote: "x" })).status).toBe(404);
  });

  it("returns 400 for missing or too long notes", async () => {
    const o = store.insert("c1", item, 0);
    expect((await patch(o.id, {})).status).toBe(400);
    expect((await patch(o.id, { deliveryNote: "a".repeat(201) })).status).toBe(400);
  });

  it("accepts a note of exactly 200 characters", async () => {
    const o = store.insert("c1", item, 0);
    expect((await patch(o.id, { deliveryNote: "a".repeat(200) })).status).toBe(200);
  });
});
