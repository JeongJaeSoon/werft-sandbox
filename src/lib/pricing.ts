import type { Item } from "./types.js";

// (100 - d) 곱을 먼저 하고 100으로 나눠, 1 - d/100 의 부동소수점 오차를 피한다.
function exactAmount(amount: number, discountPercent: number): number {
  return (amount * (100 - discountPercent)) / 100;
}

export function calc2(items: Item[], discountPercent: number): number {
  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  return Math.round(exactAmount(subtotal, discountPercent));
}

/**
 * 줄별 금액을 원 단위로 나누되, 합이 항상 calc2 결과(실제 청구액)와 같도록
 * 내림 후 남는 원을 소수부가 큰 줄부터 1원씩 배분한다.
 */
export function calcLines(items: Item[], discountPercent: number): number[] {
  const exact = items.map((item) => exactAmount(item.unitPrice * item.quantity, discountPercent));
  const amounts = exact.map((v) => Math.floor(v));
  let remainder = calc2(items, discountPercent) - amounts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; remainder > 0 && order.length > 0; k = (k + 1) % order.length, remainder--) {
    amounts[order[k].i] += 1;
  }
  return amounts;
}
