import { describe, expect, it } from "vitest";
import { calculateOrderTotal } from "../src/lib/pricing.js";

describe("calculateOrderTotal", () => {
  it("sums lines", () => {
    expect(calculateOrderTotal([{ sku: "a", quantity: 2, unitPrice: 1000 }], 0)).toBe(2000);
  });
  it("applies a discount", () => {
    expect(calculateOrderTotal([{ sku: "a", quantity: 1, unitPrice: 10000 }], 10)).toBe(9000);
  });
});
