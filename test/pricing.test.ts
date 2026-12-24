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
