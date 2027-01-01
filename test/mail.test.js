import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmationMail, confirmationSubject } from '../src/mail.js';

const booking = {
  room: 'A',
  title: 'Reading group',
  start: Date.parse('2027-03-24T14:00:00+09:00'),
  end: Date.parse('2027-03-24T15:00:00+09:00'),
};

test('puts the meetup date in the subject', () => {
  assert.equal(confirmationSubject(booking), '[Study meetup] Reading group on 2027-03-24 is confirmed');
});

test('shows local meetup times in the body', () => {
  const mail = confirmationMail(booking, { from: 'meetups@example.com', timeZone: 'Asia/Seoul' });
  assert.equal(mail.from, 'meetups@example.com');
  assert.equal(mail.text, 'Room A, 14:00-15:00 (Asia/Seoul)');
});

const at = (iso, title = 'Reading group') => ({
  room: 'A',
  title,
  start: Date.parse(iso),
  end: Date.parse(iso) + 3600_000,
});
const subjectDate = (subject) => subject.match(/on (\d{4}-\d{2}-\d{2}) /)[1];
const mailFor = (iso, timeZone) =>
  confirmationMail(at(iso), { from: 'meetups@example.com', timeZone });

test('Seoul 00:00 uses the Seoul date, not the previous UTC date', () => {
  const mail = mailFor('2027-03-24T00:00:00+09:00', 'Asia/Seoul');
  assert.equal(subjectDate(mail.subject), '2027-03-24');
});

test('Seoul 08:59 and 09:00 are on the same Seoul date', () => {
  assert.equal(subjectDate(mailFor('2027-03-24T08:59:00+09:00', 'Asia/Seoul').subject), '2027-03-24');
  assert.equal(subjectDate(mailFor('2027-03-24T09:00:00+09:00', 'Asia/Seoul').subject), '2027-03-24');
});

test('Seoul 23:59 stays on the same date', () => {
  assert.equal(subjectDate(mailFor('2027-03-24T23:59:00+09:00', 'Asia/Seoul').subject), '2027-03-24');
});

test('year change: Seoul 2027-01-01 00:30 is 2027-01-01, not 2026-12-31', () => {
  assert.equal(subjectDate(mailFor('2027-01-01T00:30:00+09:00', 'Asia/Seoul').subject), '2027-01-01');
});

test('year change: Seoul 2026-12-31 23:30 stays 2026-12-31', () => {
  assert.equal(subjectDate(mailFor('2026-12-31T23:30:00+09:00', 'Asia/Seoul').subject), '2026-12-31');
});

test('US Pacific evening is still the local date although UTC is the next day', () => {
  // 2027-03-24T20:00 PDT(-07:00) = 2027-03-25T03:00Z
  assert.equal(subjectDate(mailFor('2027-03-24T20:00:00-07:00', 'America/Los_Angeles').subject), '2027-03-24');
});

test('US Eastern year change uses the local year', () => {
  // 2026-12-31T20:00 EST = 2027-01-01T01:00Z
  assert.equal(subjectDate(mailFor('2026-12-31T20:00:00-05:00', 'America/New_York').subject), '2026-12-31');
  // 2027-01-01T00:30 EST = 2027-01-01T05:30Z
  assert.equal(subjectDate(mailFor('2027-01-01T00:30:00-05:00', 'America/New_York').subject), '2027-01-01');
});

test('subject date matches the body time zone and keeps the YYYY-MM-DD format', () => {
  const mail = mailFor('2027-03-24T00:00:00+09:00', 'Asia/Seoul');
  assert.match(mail.subject, /on \d{4}-\d{2}-\d{2} is confirmed$/);
  assert.equal(mail.text, 'Room A, 00:00-01:00 (Asia/Seoul)');
});

test('strips control characters from the subject and the body', () => {
  const booking = { ...at('2027-03-24T14:00:00+09:00', 'Reading\r\nBcc: x@example.com'), room: 'A\nB\t\x00C' };
  const mail = confirmationMail(booking, { from: 'meetups@example.com', timeZone: 'UTC' });
  assert.doesNotMatch(mail.subject, /[\x00-\x1f\x7f]/);
  assert.doesNotMatch(mail.text, /[\x00-\x1f\x7f]/);
  assert.match(mail.subject, /^\[Study meetup\] Reading Bcc: x@example\.com on /);
  assert.match(mail.text, /^Room A B C, /);
});
