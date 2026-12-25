export function confirmationSubject(booking) {
  const date = new Date(booking.start).toISOString().slice(0, 10);
  return `[Study meetup] ${booking.title} on ${date} is confirmed`;
}

export function confirmationMail(booking, { from, timeZone }) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  return {
    from,
    subject: confirmationSubject(booking),
    text: `Room ${booking.room}, ${time.format(booking.start)}-${time.format(booking.end)} (${timeZone})`,
  };
}
