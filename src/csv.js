// Whether cancelled bookings appear in the CSV export. Decided by the requester; see the PR.
export const INCLUDE_CANCELLED = false;

const COLUMNS = ['id', 'room', 'title', 'start', 'end', 'status', 'createdAt'];

function escapeField(value) {
  let text = String(value);
  // Spreadsheet apps run cells starting with these characters as formulas.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function bookingsToCsv(bookings, { includeCancelled = INCLUDE_CANCELLED } = {}) {
  const rows = bookings
    .filter((booking) => includeCancelled || booking.status !== 'cancelled')
    .map((booking) => COLUMNS.map((column) => {
      const value = booking[column];
      return escapeField(['start', 'end', 'createdAt'].includes(column) ? new Date(value).toISOString() : value);
    }).join(','));
  return [COLUMNS.join(','), ...rows].join('\r\n') + '\r\n';
}
