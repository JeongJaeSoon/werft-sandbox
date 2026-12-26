import { calc2, lineAmounts } from "./pricing.js";
import type { Order } from "./types.js";

export interface Receipt {
  lines: { sku: string; amount: number }[];
  total: number;
  charged: number;
}

export function buildReceipt(order: Order): Receipt {
  const amounts = lineAmounts(order.items, order.discountPercent);
  const lines = order.items.map((item, i) => ({ sku: item.sku, amount: amounts[i] }));
  const charged = calc2(order.items, order.discountPercent);
  return { lines, total: charged, charged };
}
