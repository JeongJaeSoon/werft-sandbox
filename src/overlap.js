// Intervals are half-open [start, end), so back-to-back bookings do not overlap.
export function overlaps(a, b) {
  return a.start < b.end && b.start < a.end;
}
