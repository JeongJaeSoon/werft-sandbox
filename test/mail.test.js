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
  assert.equal(confirmationSubject(booking, 'Asia/Seoul'), '[Study meetup] Reading group on 2027-03-24 is confirmed');
});

test('uses the time zone date, not UTC, for a morning meetup in Korea', () => {
  const morning = {
    ...booking,
    start: Date.parse('2027-03-24T08:00:00+09:00'),
    end: Date.parse('2027-03-24T09:00:00+09:00'),
  };
  assert.equal(confirmationSubject(morning, 'Asia/Seoul'), '[Study meetup] Reading group on 2027-03-24 is confirmed');
  const mail = confirmationMail(morning, { from: 'meetups@example.com', timeZone: 'Asia/Seoul' });
  assert.equal(mail.subject, '[Study meetup] Reading group on 2027-03-24 is confirmed');
});

test('shows local meetup times in the body', () => {
  const mail = confirmationMail(booking, { from: 'meetups@example.com', timeZone: 'Asia/Seoul' });
  assert.equal(mail.from, 'meetups@example.com');
  assert.equal(mail.text, 'Room A, 14:00-15:00 (Asia/Seoul)');
});
