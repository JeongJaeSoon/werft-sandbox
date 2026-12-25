import { calculateOrderTotal } from "./pricing.js";
import type { Order } from "./types.js";

function escapeCsv(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(orders: Order[]): string {
  const rows = orders.map((order) =>
    [order.id, order.customerId, order.status, calculateOrderTotal(order.items, order.discountPercent)]
      .map(escapeCsv)
      .join(","),
  );
  return ["id,customer,status,total", ...rows].join("\n");
}
