import { beforeEach, describe, expect, it } from "vitest";
import * as store from "../src/store/orders.js";

describe("order store", () => {
  beforeEach(() => store.clear());
  it("cancels an order", () => {
    const order = store.insert("c1", [{ sku: "a", quantity: 1, unitPrice: 500 }], 0);
    expect(store.setStatus(order.id, "cancelled")?.status).toBe("cancelled");
  });
  it("stores a shipping note, defaulting to null", () => {
    const item = [{ sku: "a", quantity: 1, unitPrice: 500 }];
    expect(store.insert("c1", item, 0).shippingNote).toBeNull();
    expect(store.insert("c1", item, 0, "문 앞에 놓아주세요").shippingNote).toBe("문 앞에 놓아주세요");
  });
});
