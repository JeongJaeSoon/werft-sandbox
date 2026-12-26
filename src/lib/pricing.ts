import type { Item } from "./types.js";

export function calculateOrderTotal(items: Item[], discountPercent: number): number {
  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  return Math.round(subtotal * (1 - discountPercent / 100));
}
