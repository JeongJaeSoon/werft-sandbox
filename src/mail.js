export function confirmationSubject(booking, timeZone = 'Asia/Seoul') {
  // en-CA formats as YYYY-MM-DD; use the meetup's time zone, not UTC.
  const date = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(booking.start);
  return `[Study meetup] ${booking.title} on ${date} is confirmed`;
}

export function confirmationMail(booking, { from, timeZone }) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  return {
    from,
    subject: confirmationSubject(booking, timeZone),
    text: `Room ${booking.room}, ${time.format(booking.start)}-${time.format(booking.end)} (${timeZone})`,
  };
}
