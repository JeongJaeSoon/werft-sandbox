import { describe, expect, it } from "vitest";
import { buildReceipt } from "../src/lib/receipt.js";

describe("buildReceipt", () => {
  it("receipt total equals charged amount with a discount", () => {
    const order: any = {
      discountPercent: 10,
      items: [
        { sku: "a", quantity: 1, unitPrice: 105 },
        { sku: "b", quantity: 1, unitPrice: 105 },
        { sku: "c", quantity: 1, unitPrice: 105 },
      ],
    };
    const r = buildReceipt(order);
    expect(r.total).toBe(r.charged);
    expect(r.lines.reduce((s, l) => s + l.amount, 0)).toBe(r.charged);
  });
});
