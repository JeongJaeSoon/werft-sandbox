// Intervals are half-open [start, end), so back-to-back bookings do not overlap.
export function overlaps(a, b) {
  const aStartsInsideB = a.start >= b.start && a.start < b.end;
  const bStartsInsideA = b.start >= a.start && b.start < a.end;
  return aStartsInsideB || bStartsInsideA;
}
