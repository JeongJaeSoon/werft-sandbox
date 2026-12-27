export function confirmationSubject(booking) {
  const date = new Date(booking.start).toISOString().slice(0, 10);
  return `[Study meetup] ${booking.title} on ${date} is confirmed`;
}

function formatSender(address, name) {
  const clean = name?.replace(/[\r\n"<>]/g, ' ').trim();
  return clean ? `"${clean}" <${address}>` : address;
}

export function confirmationMail(booking, { from, fromName, timeZone }) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  return {
    from: formatSender(from, fromName),
    subject: confirmationSubject(booking),
    text: `Room ${booking.room}, ${time.format(booking.start)}-${time.format(booking.end)} (${timeZone})`,
  };
}
