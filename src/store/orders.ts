import { randomUUID } from "node:crypto";
import type { Item, Order } from "../lib/types.js";

const orders = new Map<string, Order>();

export function insert(customerId: string, items: Item[], discountPercent: number, deliveryNote: string | null = null): Order {
  const order: Order = {
    id: randomUUID(),
    customerId,
    items,
    discountPercent,
    status: "open",
    deliveryNote,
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

export interface ListFilter {
  status?: Order["status"];
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}

export interface ListResult {
  items: Order[];
  total: number;
}

export function list(filter: ListFilter): ListResult {
  const from = filter.from ? Date.parse(filter.from) : undefined;
  const to = filter.to ? Date.parse(filter.to) : undefined;
  const matched = all()
    .filter((o) => !filter.status || o.status === filter.status)
    .filter((o) => {
      const t = Date.parse(o.createdAt);
      return (from === undefined || t >= from) && (to === undefined || t <= to);
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const start = (filter.page - 1) * filter.pageSize;
  return { items: matched.slice(start, start + filter.pageSize), total: matched.length };
}

export function setStatus(id: string, status: Order["status"]): Order | undefined {
  const order = orders.get(id);
  if (order) order.status = status;
  return order;
}

export function setDeliveryNote(id: string, deliveryNote: string | null): Order | undefined {
  const order = orders.get(id);
  if (order) order.deliveryNote = deliveryNote;
  return order;
}

export function clear(): void {
  orders.clear();
}
