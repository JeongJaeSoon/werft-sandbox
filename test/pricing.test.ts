import { describe, expect, it } from "vitest";
import { calc2 } from "../src/lib/pricing.js";

describe("calc2", () => {
  it("sums lines", () => {
    expect(calc2([{ sku: "a", quantity: 2, unitPrice: 1000 }], 0)).toBe(2000);
  });
  it("applies a discount", () => {
    expect(calc2([{ sku: "a", quantity: 1, unitPrice: 10000 }], 10)).toBe(9000);
  });
});

describe("receipt consistency with discount", () => {
  const items = [
    { sku: "a", quantity: 1, unitPrice: 1005 },
    { sku: "b", quantity: 1, unitPrice: 1005 },
    { sku: "c", quantity: 1, unitPrice: 1005 },
  ];
  it("line amounts sum to the charged amount", async () => {
    const { buildReceipt } = await import("../src/lib/receipt.js");
    for (const d of [3, 5, 7, 10, 15, 33]) {
      const r = buildReceipt({ id: "1", customerId: "c", items, discountPercent: d } as any);
      expect(r.total).toBe(r.charged);
    }
  });
  it("calcLines always sums to calc2", async () => {
    const { calcLines } = await import("../src/lib/pricing.js");
    for (let d = 0; d <= 100; d++) {
      expect(calcLines(items, d).reduce((a, b) => a + b, 0)).toBe(calc2(items, d));
    }
  });
});

describe("negative amounts (refund lines)", () => {
  it("rounds symmetrically and keeps line sum equal to the charge", async () => {
    const { roundKrw, calcLines } = await import("../src/lib/pricing.js");
    expect(roundKrw(-2.5)).toBe(-3);
    expect(roundKrw(2.5)).toBe(3);
    const items = [
      { sku: "a", quantity: 1, unitPrice: -1005 },
      { sku: "b", quantity: 1, unitPrice: -1005 },
      { sku: "c", quantity: 1, unitPrice: 500 },
    ];
    for (let d = 0; d <= 100; d++) {
      expect(calc2(items, d)).toBe(roundKrw(((-1510) * (100 - d)) / 100));
      expect(calcLines(items, d).reduce((a, b) => a + b, 0)).toBe(calc2(items, d));
    }
  });
});
