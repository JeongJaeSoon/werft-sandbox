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
