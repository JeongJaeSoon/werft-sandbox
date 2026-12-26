import type { Item } from "./types.js";

function subtotalOf(items: Item[]): number {
  return items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
}

/**
 * 금액 반올림 규칙의 유일한 정의: 원 단위, 0.5 는 0 에서 먼 쪽으로(음수도 대칭).
 * 금액을 원 단위로 맞추는 모든 곳은 이 함수를 써야 한다.
 */
export function roundKrw(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

/** 청구 금액(KRW). 합계에 할인을 적용한 뒤 한 번만 반올림한다. */
export function calc2(items: Item[], discountPercent: number): number {
  return roundKrw((subtotalOf(items) * (100 - discountPercent)) / 100);
}

/**
 * 라인별 금액. 합계가 calc2 와 정확히 일치하도록
 * 내림한 뒤 남은 금액(원)을 소수부가 큰 라인부터 1원씩 배분한다.
 */
export function lineAmounts(items: Item[], discountPercent: number): number[] {
  const exact = items.map((i) => (i.unitPrice * i.quantity * (100 - discountPercent)) / 100);
  const amounts = exact.map((v) => Math.floor(v));
  let remainder = calc2(items, discountPercent) - amounts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, idx) => ({ idx, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.idx - b.idx);
  for (let k = 0; remainder > 0 && order.length > 0; k = (k + 1) % order.length, remainder--) {
    amounts[order[k].idx] += 1;
  }
  return amounts;
}
