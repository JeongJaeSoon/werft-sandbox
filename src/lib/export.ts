import { calc2 } from "./pricing.js";
import type { Order } from "./types.js";

export function toCsv(orders: Order[]): string {
  const rows = orders.map((order) =>
    [order.id, order.customerId, order.status, calc2(order.items, order.discountPercent)].join(","),
  );
  return ["id,customer,status,total", ...rows].join("\n");
}
