import { randomUUID } from "node:crypto";
import type { Item, Order } from "../lib/types.js";

const orders = new Map<string, Order>();

export function insert(customerId: string, items: Item[], discountPercent: number, shippingNote: string | null = null, couponCode?: string): Order {
  const order: Order = {
    id: randomUUID(),
    customerId,
    items,
    discountPercent,
    couponCode,
    shippingNote,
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

export interface ListQuery {
  status?: Order["status"];
  from?: string; // ISO datetime, inclusive
  to?: string; // ISO datetime, inclusive
  page: number;
  pageSize: number;
}

export function list(q: ListQuery): { data: Order[]; total: number } {
  const from = q.from ? Date.parse(q.from) : -Infinity;
  const to = q.to ? Date.parse(q.to) : Infinity;
  const filtered = all()
    .filter((o) => !q.status || o.status === q.status)
    .filter((o) => {
      const t = Date.parse(o.createdAt);
      return t >= from && t <= to;
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const start = (q.page - 1) * q.pageSize;
  return { data: filtered.slice(start, start + q.pageSize), total: filtered.length };
}

export function setStatus(id: string, status: Order["status"]): Order | undefined {
  const order = orders.get(id);
  if (order) order.status = status;
  return order;
}

export function clear(): void {
  orders.clear();
}
