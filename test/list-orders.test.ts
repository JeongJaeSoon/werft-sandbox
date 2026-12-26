import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.js";
import * as store from "../src/store/orders.js";

let server: Server;
let base: string;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/orders`;
});
afterAll(() => server.close());

const item = [{ sku: "a", quantity: 1, unitPrice: 1000 }];

function seed() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const a = store.insert("c1", item, 0);
  vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
  const b = store.insert("c2", item, 0);
  store.setStatus(b.id, "paid");
  vi.setSystemTime(new Date("2026-03-01T00:00:00Z"));
  const c = store.insert("c3", item, 0);
  vi.useRealTimers();
  return { a, b, c };
}

const get = async (qs = "") => {
  const res = await fetch(`${base}${qs}`);
  return { status: res.status, body: (await res.json()) as any };
};

describe("GET /orders filtering and paging", () => {
  beforeEach(() => store.clear());

  it("returns newest first with paging metadata", async () => {
    const { a, b, c } = seed();
    const { body } = await get();
    expect(body.data.map((o: any) => o.id)).toEqual([c.id, b.id, a.id]);
    expect(body).toMatchObject({ page: 1, pageSize: 20, total: 3, totalPages: 1 });
    expect(body.data[0].total).toBe(1000);
  });

  it("filters by status", async () => {
    const { b } = seed();
    const { body } = await get("?status=paid");
    expect(body.data.map((o: any) => o.id)).toEqual([b.id]);
    expect(body.total).toBe(1);
  });

  it("filters by date range (inclusive)", async () => {
    const { b } = seed();
    const { body } = await get("?from=2026-01-15T00:00:00Z&to=2026-02-01T00:00:00Z");
    expect(body.data.map((o: any) => o.id)).toEqual([b.id]);
  });

  it("combines status and period", async () => {
    seed();
    const { body } = await get("?status=open&from=2026-02-01T00:00:00Z");
    expect(body.total).toBe(1);
    expect(body.data[0].customerId).toBe("c3");
  });

  it("paginates", async () => {
    const { a, b } = seed();
    const p2 = (await get("?pageSize=2&page=2")).body;
    expect(p2.data.map((o: any) => o.id)).toEqual([a.id]);
    expect(p2).toMatchObject({ page: 2, total: 3, totalPages: 2 });
    const p3 = (await get("?pageSize=2&page=3")).body;
    expect(p3.data).toEqual([]);
    expect(b.id).toBeDefined();
  });

  it.each(["status=bogus", "page=0", "pageSize=101", "from=yesterday", "from=2026-03-01T00:00:00Z&to=2026-01-01T00:00:00Z"])(
    "rejects invalid query %s",
    async (qs) => {
      expect((await get(`?${qs}`)).status).toBe(400);
    },
  );
});
