import type { Item } from "./types.js";

/** 원 단위 반올림 규칙의 유일한 정의: 0.5는 0에서 먼 쪽으로(음수 금액도 대칭). */
export function roundKrw(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

// (100 - d) 곱을 먼저 하고 100으로 나눠, 1 - d/100 의 부동소수점 오차를 피한다.
function exactAmount(amount: number, discountPercent: number): number {
  return (amount * (100 - discountPercent)) / 100;
}

export function calculateOrderTotal(items: Item[], discountPercent: number): number {
  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  return roundKrw(exactAmount(subtotal, discountPercent));
}

/**
 * 줄별 금액. 합이 항상 calculateOrderTotal 결과(실제 청구액)와 같도록, 내림한 값에서 남거나
 * 모자란 원을 소수부 기준으로 1원씩 배분한다. 반올림은 roundKrw 하나만 쓴다.
 */
export function calcLines(items: Item[], discountPercent: number): number[] {
  const exact = items.map((item) => exactAmount(item.unitPrice * item.quantity, discountPercent));
  const amounts = exact.map((v) => Math.floor(v));
  let remainder = calculateOrderTotal(items, discountPercent) - amounts.reduce((a, b) => a + b, 0);
  if (exact.length === 0) return amounts;
  const byFrac = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  const step = remainder > 0 ? 1 : -1;
  if (step < 0) byFrac.reverse();
  for (let k = 0; remainder !== 0; k = (k + 1) % byFrac.length, remainder -= step) {
    amounts[byFrac[k].i] += step;
  }
  return amounts;
}
