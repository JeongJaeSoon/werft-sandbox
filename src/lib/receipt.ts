import { calculateOrderTotal, calcLines } from "./pricing.js";
import type { Order } from "./types.js";

export interface Receipt {
  lines: { sku: string; amount: number }[];
  total: number;
  charged: number;
}

export function buildReceipt(order: Order): Receipt {
  const amounts = calcLines(order.items, order.discountPercent);
  const lines = order.items.map((item, i) => ({ sku: item.sku, amount: amounts[i] }));
  return {
    lines,
    total: lines.reduce((sum, line) => sum + line.amount, 0),
    charged: calculateOrderTotal(order.items, order.discountPercent),
  };
}
