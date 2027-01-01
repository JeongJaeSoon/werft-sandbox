const COLUMNS = ['id', 'room', 'title', 'start', 'end', 'status', 'createdAt'];
const TIME_COLUMNS = new Set(['start', 'end', 'createdAt']);

// Spreadsheet apps run cells that start with one of these characters as formulas.
// The value is prefixed with an apostrophe so that it stays text.
const FORMULA_START = /^[=+\-@\t\r]/;

export function escapeField(value) {
  let text = String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  // RFC 4180: quote fields with a comma, a quote or a line break and double inner quotes.
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// Rows end with CRLF (RFC 4180), the last one too. No rows gives the header line only.
export function bookingsToCsv(bookings) {
  const lines = [COLUMNS.join(',')];
  for (const booking of bookings) {
    lines.push(
      COLUMNS.map((column) => {
        const value = booking[column];
        return escapeField(TIME_COLUMNS.has(column) ? new Date(value).toISOString() : value);
      }).join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
