import { beforeEach, describe, expect, it } from "vitest";
import * as store from "../src/store/orders.js";

describe("order store", () => {
  beforeEach(() => store.clear());
  it("cancels an order", () => {
    const order = store.insert("c1", [{ sku: "a", quantity: 1, unitPrice: 500 }], 0);
    expect(store.setStatus(order.id, "cancelled")?.status).toBe("cancelled");
  });
});

describe("delivery note", () => {
  beforeEach(() => store.clear());
  it("defaults to null and stores a given note", () => {
    const item = [{ sku: "a", quantity: 1, unitPrice: 500 }];
    expect(store.insert("c1", item, 0).deliveryNote).toBeNull();
    expect(store.insert("c1", item, 0, "문 앞에 두세요").deliveryNote).toBe("문 앞에 두세요");
  });
  it("trims leading and trailing whitespace", () => {
    const item = [{ sku: "a", quantity: 1, unitPrice: 500 }];
    expect(store.insert("c1", item, 0, "  문 앞에 두세요 \n").deliveryNote).toBe("문 앞에 두세요");
  });
});
