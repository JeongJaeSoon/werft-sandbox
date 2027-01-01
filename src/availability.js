// Free intervals of one room inside the half-open range [from, to), in epoch milliseconds.
// `bookings` are the confirmed bookings of that room that overlap the range, sorted by start,
// as `store.list` returns them. Touching bookings leave no gap, and no empty slot is returned.
export function freeSlots(bookings, from, to) {
  const slots = [];
  let cursor = from;
  for (const booking of bookings) {
    const busyStart = Math.min(booking.start, to);
    if (busyStart > cursor) slots.push({ start: cursor, end: busyStart });
    cursor = Math.max(cursor, Math.min(booking.end, to));
  }
  if (cursor < to) slots.push({ start: cursor, end: to });
  return slots;
}
