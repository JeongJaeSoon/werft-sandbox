import { describe, expect, it } from "vitest";
import { toCsv } from "../src/lib/export.js";

describe("toCsv", () => {
  it("writes a header and one row per order", () => {
    const csv = toCsv([
      {
        id: "o1",
        customerId: "Kim, Lee & Co",
        items: [{ sku: "a", quantity: 1, unitPrice: 1000 }],
        discountPercent: 0,
        status: "open",
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ]);
    expect(csv).toBe('id,customer,status,total\no1,"Kim, Lee & Co",open,1000');
  });
});
