import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import * as store from "../src/store/orders.js";

let server: Server;
let base: string;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => store.clear());

const post = async (deliveryNote?: string | null) => {
  const r = await fetch(`${base}/orders`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      customerId: "c1",
      items: [{ sku: "a", quantity: 1, unitPrice: 500 }],
      deliveryNote,
    }),
  });
  return { status: r.status, body: (await r.json()) as any };
};

describe("POST /orders deliveryNote", () => {
  it.each(["a\nb", "a\r\nb", "a\rb", "끝에 개행\n", "\n앞에 개행"])("rejects line breaks: %j", async (note) => {
    expect((await post(note)).status).toBe(400);
  });

  it("accepts a single-line note, null, or omitted", async () => {
    expect((await post("문 앞에 두세요")).status).toBe(201);
    expect((await post(null)).status).toBe(201);
    expect((await post()).status).toBe(201);
  });
});
