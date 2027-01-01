import { stripControlChars } from './text.js';

function formatDate(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(ms);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function confirmationSubject(booking, timeZone = 'UTC') {
  const date = formatDate(booking.start, timeZone);
  return `[Study meetup] ${stripControlChars(booking.title)} on ${date} is confirmed`;
}

export function confirmationMail(booking, { from, timeZone }) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  return {
    from,
    subject: confirmationSubject(booking, timeZone),
    text: `Room ${stripControlChars(booking.room)}, ${time.format(booking.start)}-${time.format(booking.end)} (${timeZone})`,
  };
}

// One mail for a whole recurring request: the subject names the title, the number of sessions and the
// first and last date; the body lists every session with its local date and times. `bookings` must
// not be empty. A session that ends on another local date shows that date too.
export function seriesConfirmationMail(bookings, { from, timeZone }) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  const first = bookings[0];
  const last = bookings[bookings.length - 1];
  const sessions = `${bookings.length} ${bookings.length === 1 ? 'session' : 'sessions'}`;
  const lines = bookings.map((booking, index) => {
    const date = formatDate(booking.start, timeZone);
    const endDate = formatDate(booking.end, timeZone);
    const end = endDate === date ? time.format(booking.end) : `${endDate} ${time.format(booking.end)}`;
    return `${index + 1}. ${date} ${time.format(booking.start)}-${end}`;
  });
  return {
    from,
    subject: `[Study meetup] ${stripControlChars(first.title)}: ${sessions} from ${formatDate(first.start, timeZone)} to ${formatDate(last.start, timeZone)} confirmed`,
    text: [`Room ${stripControlChars(first.room)} (${timeZone})`, ...lines].join('\n'),
  };
}
