import { describe, expect, it } from "vitest";
import { calc2, lineAmounts } from "../src/lib/pricing.js";

describe("calc2", () => {
  it("sums lines", () => {
    expect(calc2([{ sku: "a", quantity: 2, unitPrice: 1000 }], 0)).toBe(2000);
  });
  it("applies a discount", () => {
    expect(calc2([{ sku: "a", quantity: 1, unitPrice: 10000 }], 10)).toBe(9000);
  });
});

import { buildReceipt } from "../src/lib/receipt.js";

describe("receipt with discount", () => {
  const items = [
    { sku: "a", quantity: 1, unitPrice: 1001 },
    { sku: "b", quantity: 1, unitPrice: 1001 },
    { sku: "c", quantity: 1, unitPrice: 1001 },
  ];
  it("receipt total equals charged amount", () => {
    const r = buildReceipt({ id: "1", customerId: "c", items, discountPercent: 15, status: "open" } as any);
    expect(r.total).toBe(r.charged);
    expect(r.lines.reduce((s, l) => s + l.amount, 0)).toBe(r.charged);
  });
  it("line amounts always sum to calc2", () => {
    for (const d of [1, 3, 7, 10, 12.5, 33, 50]) {
      expect(lineAmounts(items, d).reduce((a, b) => a + b, 0)).toBe(calc2(items, d));
    }
  });
});
