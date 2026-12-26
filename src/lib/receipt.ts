import { calculateOrderTotal } from "./pricing.js";
import type { Order } from "./types.js";

export interface Receipt {
  lines: { sku: string; amount: number }[];
  total: number;
  charged: number;
}

export function buildReceipt(order: Order): Receipt {
  const lines = order.items.map((item) => ({
    sku: item.sku,
    amount: Math.floor(item.unitPrice * item.quantity * (1 - order.discountPercent / 100)),
  }));
  return {
    lines,
    total: lines.reduce((sum, line) => sum + line.amount, 0),
    charged: calculateOrderTotal(order.items, order.discountPercent),
  };
}
