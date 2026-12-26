import { calculateOrderTotal } from "./pricing.js";
import type { Order } from "./types.js";

export interface Receipt {
  lines: { sku: string; amount: number }[];
  total: number;
  charged: number;
}

export function buildReceipt(order: Order): Receipt {
  // The charged amount (rounded once on the whole order) is the source of truth.
  const charged = calculateOrderTotal(order.items, order.discountPercent);
  const lines = order.items.map((item) => ({
    sku: item.sku,
    amount: Math.round(item.unitPrice * item.quantity * (1 - order.discountPercent / 100)),
  }));
  // Per-line rounding can drift by a few won; absorb the residual in the last line
  // so the receipt total always equals the charged amount.
  const residual = charged - lines.reduce((sum, line) => sum + line.amount, 0);
  if (lines.length > 0) lines[lines.length - 1].amount += residual;
  return { lines, total: charged, charged };
}
