import { stripControlChars } from './text.js';

// iCalendar (RFC 5545) export for GET /bookings.ics and GET /bookings/:id.ics.
// Times are always UTC, DTSTAMP is the creation time (the store keeps no update time),
// and SEQUENCE is left out. Lines end with CRLF.

const CRLF = '\r\n';
const LINE_OCTETS = 75;
const PRODID = '-//study-meetup-booking//EN';
// Fixed domain for UIDs. It does not come from MAIL_FROM, so changing the sender does not change UIDs.
const UID_DOMAIN = 'study-meetup-booking.invalid';

// RFC 5545 TEXT: a backslash, comma and semicolon are escaped with a backslash. Line breaks
// are already removed by stripControlChars, which runs first as a second line of defence.
export function escapeText(value) {
  return stripControlChars(value)
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,');
}

// Folds a content line so that no physical line is longer than 75 octets (excluding CRLF).
// A continuation line starts with one space, which counts toward its 75 octets. A character
// is never split, so each physical line is valid UTF-8 on its own.
export function foldLine(line) {
  const physical = [];
  let current = '';
  let octets = 0;
  let limit = LINE_OCTETS;
  for (const character of line) {
    const size = Buffer.byteLength(character, 'utf8');
    if (octets + size > limit) {
      physical.push(current);
      current = '';
      octets = 0;
      limit = LINE_OCTETS - 1;
    }
    current += character;
    octets += size;
  }
  physical.push(current);
  return physical.join(CRLF + ' ');
}

// UTC in basic form, for example 20270324T100000Z (no milliseconds).
function utcStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function eventLines(booking) {
  return [
    'BEGIN:VEVENT',
    `UID:${booking.id}@${UID_DOMAIN}`,
    `DTSTAMP:${utcStamp(booking.createdAt)}`,
    `DTSTART:${utcStamp(booking.start)}`,
    `DTEND:${utcStamp(booking.end)}`,
    `SUMMARY:${escapeText(booking.title)}`,
    `LOCATION:${escapeText(booking.room)}`,
    `STATUS:${booking.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`,
    'END:VEVENT',
  ];
}

// One VCALENDAR with one VEVENT per booking, in the order given. No bookings gives a calendar
// without events, which is still a valid file.
export function bookingsToIcs(bookings) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`];
  for (const booking of bookings) lines.push(...eventLines(booking));
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join(CRLF) + CRLF;
}
