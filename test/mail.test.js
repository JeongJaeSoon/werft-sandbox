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

test('adds the sender name to the from header when given', () => {
  const mail = confirmationMail(booking, { from: 'meetups@example.com', fromName: 'Study Meetup', timeZone: 'Asia/Seoul' });
  assert.equal(mail.from, '"Study Meetup" <meetups@example.com>');
});
