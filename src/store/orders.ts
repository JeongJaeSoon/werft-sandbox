import { randomUUID } from "node:crypto";
import type { Item, Order } from "../lib/types.js";

const orders = new Map<string, Order>();

export function insert(customerId: string, items: Item[], discountPercent: number): Order {
  const order: Order = {
    id: randomUUID(),
    customerId,
    items,
    discountPercent,
    status: "open",
    createdAt: new Date().toISOString(),
  };
  orders.set(order.id, order);
  return order;
}

export function find(id: string): Order | undefined {
  return orders.get(id);
}

export function all(): Order[] {
  return [...orders.values()];
}

export function setStatus(id: string, status: Order["status"]): Order | undefined {
  const order = orders.get(id);
  if (order) order.status = status;
  return order;
}

export function clear(): void {
  orders.clear();
}
