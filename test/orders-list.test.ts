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

const get = async (qs = "") => {
  const r = await fetch(`${base}/orders${qs}`);
  return { status: r.status, body: (await r.json()) as any };
};

describe("GET /orders filtering and pagination", () => {
  it("filters by status", async () => {
    const a = store.insert("c1", item, 0);
    store.insert("c2", item, 0);
    store.setStatus(a.id, "paid");
    const { body } = await get("?status=paid");
    expect(body.total).toBe(1);
    expect(body.data[0].id).toBe(a.id);
  });

  it("filters by customerId", async () => {
    const a = store.insert("c1", item, 0);
    store.insert("c2", item, 0);
    const { body } = await get("?customerId=c1");
    expect(body.total).toBe(1);
    expect(body.data[0].id).toBe(a.id);
    expect((await get("?customerId=")).status).toBe(400);
  });

  it("filters by date range", async () => {
    const o = store.insert("c1", item, 0);
    o.createdAt = "2026-01-10T00:00:00.000Z";
    const p = store.insert("c1", item, 0);
    p.createdAt = "2026-03-10T00:00:00.000Z";
    const { body } = await get("?from=2026-03-01T00:00:00Z&to=2026-04-01T00:00:00Z");
    expect(body.data.map((x: any) => x.id)).toEqual([p.id]);
  });

  it("paginates", async () => {
    for (let i = 0; i < 5; i++) store.insert("c", item, 0).createdAt = `2026-01-0${i + 1}T00:00:00.000Z`;
    const { body } = await get("?page=2&pageSize=2");
    expect(body).toMatchObject({ page: 2, pageSize: 2, total: 5, totalPages: 3 });
    expect(body.data).toHaveLength(2);
    expect((await get("?page=3&pageSize=2")).body.data).toHaveLength(1);
    expect((await get("?page=9&pageSize=2")).body.data).toHaveLength(0);
  });

  it("combines filters and defaults", async () => {
    store.insert("c", item, 0);
    const { body } = await get("?status=open");
    expect(body).toMatchObject({ page: 1, pageSize: 20, total: 1 });
  });

  it("rejects invalid params", async () => {
    for (const qs of ["?status=x", "?page=0", "?pageSize=101", "?from=yesterday", "?from=2026-05-01T00:00:00Z&to=2026-04-01T00:00:00Z"]) {
      expect((await get(qs)).status).toBe(400);
    }
  });
});
