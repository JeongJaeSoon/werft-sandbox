import { beforeEach, describe, expect, it } from "vitest";
import * as store from "../src/store/orders.js";

describe("order store", () => {
  beforeEach(() => store.clear());
  it("cancels an order", () => {
    const order = store.insert("c1", [{ sku: "a", quantity: 1, unitPrice: 500 }], 0);
    expect(store.setStatus(order.id, "cancelled")?.status).toBe("cancelled");
  });
});
