import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seriesConfirmationMail } from '../src/mail.js';
import { expandRecurrence } from '../src/recurrence.js';

const HOUR = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();

// `start` and `end` are ISO strings with an offset; the result is the list of [start, end] in UTC.
function expand(start, end, frequency, count, timeZone) {
  return expandRecurrence({ start: Date.parse(start), end: Date.parse(end), frequency, count, timeZone })
    .map((occurrence) => [iso(occurrence.start), iso(occurrence.end)]);
}

test('daily and weekly steps keep the local time of day (no daylight saving time)', () => {
  assert.deepEqual(expand('2027-03-24T19:00:00+09:00', '2027-03-24T21:00:00+09:00', 'daily', 3, 'Asia/Seoul'), [
    ['2027-03-24T10:00:00.000Z', '2027-03-24T12:00:00.000Z'],
    ['2027-03-25T10:00:00.000Z', '2027-03-25T12:00:00.000Z'],
    ['2027-03-26T10:00:00.000Z', '2027-03-26T12:00:00.000Z'],
  ]);
  assert.deepEqual(expand('2027-03-24T19:00:00+09:00', '2027-03-24T21:00:00+09:00', 'weekly', 3, 'Asia/Seoul'), [
    ['2027-03-24T10:00:00.000Z', '2027-03-24T12:00:00.000Z'],
    ['2027-03-31T10:00:00.000Z', '2027-03-31T12:00:00.000Z'],
    ['2027-04-07T10:00:00.000Z', '2027-04-07T12:00:00.000Z'],
  ]);
});

test('the anchor is the local time in the time zone, not the offset of the request', () => {
  // 10:00Z is 19:00 in Seoul, so the next day is 19:00 in Seoul again.
  assert.deepEqual(expand('2027-03-24T10:00:00Z', '2027-03-24T12:00:00Z', 'daily', 2, 'Asia/Seoul'), [
    ['2027-03-24T10:00:00.000Z', '2027-03-24T12:00:00.000Z'],
    ['2027-03-25T10:00:00.000Z', '2027-03-25T12:00:00.000Z'],
  ]);
});

test('count 1 gives only the first occurrence, as given', () => {
  assert.deepEqual(expand('2027-03-24T19:00:00+09:00', '2027-03-24T21:00:00+09:00', 'weekly', 1, 'Asia/Seoul'), [
    ['2027-03-24T10:00:00.000Z', '2027-03-24T12:00:00.000Z'],
  ]);
});

test('the local time stays the same across the start of daylight saving time (Europe/Berlin)', () => {
  // Summer time starts on Sunday 2027-03-28 at 02:00 local time.
  assert.deepEqual(expand('2027-03-26T19:00:00+01:00', '2027-03-26T21:00:00+01:00', 'daily', 4, 'Europe/Berlin'), [
    ['2027-03-26T18:00:00.000Z', '2027-03-26T20:00:00.000Z'],
    ['2027-03-27T18:00:00.000Z', '2027-03-27T20:00:00.000Z'],
    ['2027-03-28T17:00:00.000Z', '2027-03-28T19:00:00.000Z'],
    ['2027-03-29T17:00:00.000Z', '2027-03-29T19:00:00.000Z'],
  ]);
});

test('the local time stays the same across the end of daylight saving time (Europe/Berlin, weekly)', () => {
  // Summer time ends on Sunday 2027-10-31 at 03:00 local time.
  assert.deepEqual(expand('2027-10-24T19:00:00+02:00', '2027-10-24T21:00:00+02:00', 'weekly', 2, 'Europe/Berlin'), [
    ['2027-10-24T17:00:00.000Z', '2027-10-24T19:00:00.000Z'],
    ['2027-10-31T18:00:00.000Z', '2027-10-31T20:00:00.000Z'],
  ]);
});

test('a start that does not exist on a later day is refused with the occurrence number', () => {
  // 02:30 does not exist in Berlin on 2027-03-28.
  assert.throws(
    () => expand('2027-03-27T02:30:00+01:00', '2027-03-27T03:30:00+01:00', 'daily', 3, 'Europe/Berlin'),
    (error) => error.status === 400 &&
      error.message === 'the start of occurrence 2 does not exist in Europe/Berlin (daylight saving time gap)',
  );
});

test('an end that does not exist on a later day is refused with the occurrence number', () => {
  // 01:30 exists on 2027-03-28 in Berlin but 02:30 does not.
  assert.throws(
    () => expand('2027-03-27T01:30:00+01:00', '2027-03-27T02:30:00+01:00', 'daily', 2, 'Europe/Berlin'),
    (error) => error.status === 400 &&
      error.message === 'the end of occurrence 2 does not exist in Europe/Berlin (daylight saving time gap)',
  );
});

test('a local time that happens twice uses the earlier one (America/New_York)', () => {
  // On 2027-11-07 the clocks go back at 02:00 EDT, so 01:30 is there twice. 02:30 exists once, in EST.
  assert.deepEqual(expand('2027-11-06T01:30:00-04:00', '2027-11-06T02:30:00-04:00', 'daily', 2, 'America/New_York'), [
    ['2027-11-06T05:30:00.000Z', '2027-11-06T06:30:00.000Z'],
    ['2027-11-07T05:30:00.000Z', '2027-11-07T07:30:00.000Z'],
  ]);
});

test('the first occurrence is kept as given even when its local time happens twice', () => {
  // 06:30Z is the second 01:30 on 2027-11-07 in New York (EST).
  const result = expandRecurrence({
    start: Date.parse('2027-11-07T01:30:00-05:00'),
    end: Date.parse('2027-11-07T02:30:00-05:00'),
    frequency: 'daily',
    count: 2,
    timeZone: 'America/New_York',
  });
  assert.equal(iso(result[0].start), '2027-11-07T06:30:00.000Z');
  assert.equal(iso(result[1].start), '2027-11-08T06:30:00.000Z');
});

test('the real length of an occurrence may change by the daylight saving shift', () => {
  const result = expandRecurrence({
    start: Date.parse('2027-03-27T01:00:00+01:00'),
    end: Date.parse('2027-03-27T04:00:00+01:00'),
    frequency: 'daily',
    count: 2,
    timeZone: 'Europe/Berlin',
  });
  assert.equal(result[0].end - result[0].start, 3 * HOUR);
  assert.equal(result[1].end - result[1].start, 2 * HOUR); // 01:00 to 04:00 on 2027-03-28 is two hours
});

test('a booking that crosses midnight moves its start date and its end date together', () => {
  assert.deepEqual(expand('2027-03-24T23:00:00+09:00', '2027-03-25T01:00:00+09:00', 'weekly', 3, 'Asia/Seoul'), [
    ['2027-03-24T14:00:00.000Z', '2027-03-24T16:00:00.000Z'],
    ['2027-03-31T14:00:00.000Z', '2027-03-31T16:00:00.000Z'],
    ['2027-04-07T14:00:00.000Z', '2027-04-07T16:00:00.000Z'],
  ]);
  // Across the start of summer time in Berlin: 23:00 to 01:00 stays 23:00 to 01:00 local time.
  assert.deepEqual(expand('2027-03-27T23:00:00+01:00', '2027-03-28T01:00:00+01:00', 'daily', 3, 'Europe/Berlin'), [
    ['2027-03-27T22:00:00.000Z', '2027-03-28T00:00:00.000Z'],
    ['2027-03-28T21:00:00.000Z', '2027-03-28T23:00:00.000Z'],
    ['2027-03-29T21:00:00.000Z', '2027-03-29T23:00:00.000Z'],
  ]);
});

test('occurrences that overlap each other are refused', () => {
  // 25 hours long, every day.
  assert.throws(
    () => expand('2027-03-24T10:00:00+09:00', '2027-03-25T11:00:00+09:00', 'daily', 2, 'Asia/Seoul'),
    (error) => error.status === 400 && error.message === 'occurrence 2 overlaps occurrence 1',
  );
  // Eight days long, every week.
  assert.throws(
    () => expand('2027-03-24T10:00:00+09:00', '2027-04-01T10:00:00+09:00', 'weekly', 2, 'Asia/Seoul'),
    (error) => error.status === 400 && error.message === 'occurrence 2 overlaps occurrence 1',
  );
  // With count 1 there is nothing to overlap.
  assert.equal(expand('2027-03-24T10:00:00+09:00', '2027-03-25T11:00:00+09:00', 'daily', 1, 'Asia/Seoul').length, 1);
});

test('occurrences that touch each other are fine (intervals are half-open)', () => {
  const result = expand('2027-03-24T19:00:00+09:00', '2027-03-25T19:00:00+09:00', 'daily', 3, 'Asia/Seoul');
  assert.equal(result.length, 3);
  assert.equal(result[0][1], result[1][0]);
});

test('a 24 hour booking every day stays valid across the start of summer time', () => {
  // 23:30 to 23:30 next day is 24 hours of local time. On the day summer time starts in Berlin that is
  // 23 real hours, so the occurrences still do not overlap; the check runs on the real instants.
  const result = expand('2027-03-26T23:30:00+01:00', '2027-03-27T23:30:00+01:00', 'daily', 3, 'Europe/Berlin');
  assert.equal(result.length, 3);
});

test('years before 1000 and after 9999 are refused for a recurring booking', () => {
  assert.throws(
    () => expandRecurrence({
      start: Date.parse('0999-01-01T00:00:00Z'),
      end: Date.parse('0999-01-01T01:00:00Z'),
      frequency: 'daily',
      count: 2,
      timeZone: 'UTC',
    }),
    (error) => error.status === 400 && /between the years 1000 and 9999/.test(error.message),
  );
  assert.throws(
    () => expand('9999-12-30T10:00:00Z', '9999-12-30T11:00:00Z', 'daily', 5, 'UTC'),
    (error) => error.status === 400 && /out of range|between the years/.test(error.message),
  );
});

const mailOptions = { from: 'meetups@example.com', timeZone: 'Asia/Seoul' };
const session = (startIso, endIso, extra = {}) => ({
  room: 'A',
  title: 'Reading group',
  start: Date.parse(startIso),
  end: Date.parse(endIso),
  ...extra,
});

test('the summary mail names the title, the count and the dates, and lists every session', () => {
  const mail = seriesConfirmationMail([
    session('2027-03-24T19:00:00+09:00', '2027-03-24T21:00:00+09:00'),
    session('2027-03-31T19:00:00+09:00', '2027-03-31T21:00:00+09:00'),
  ], mailOptions);
  assert.equal(mail.from, 'meetups@example.com');
  assert.equal(mail.subject, '[Study meetup] Reading group: 2 sessions from 2027-03-24 to 2027-03-31 confirmed');
  assert.equal(mail.text, 'Room A (Asia/Seoul)\n1. 2027-03-24 19:00-21:00\n2. 2027-03-31 19:00-21:00');
});

test('the summary mail says "1 session" for one session and shows the end date when it differs', () => {
  const mail = seriesConfirmationMail(
    [session('2027-03-24T23:00:00+09:00', '2027-03-25T01:00:00+09:00')],
    mailOptions,
  );
  assert.equal(mail.subject, '[Study meetup] Reading group: 1 session from 2027-03-24 to 2027-03-24 confirmed');
  assert.equal(mail.text, 'Room A (Asia/Seoul)\n1. 2027-03-24 23:00-2027-03-25 01:00');
});

test('the summary mail uses local dates in the given time zone and never holds a line break from a value', () => {
  const mail = seriesConfirmationMail(
    [session('2027-03-24T20:00:00Z', '2027-03-24T21:00:00Z', { title: 'Study\r\nBcc: x@example.com', room: 'R\n1' })],
    mailOptions,
  );
  assert.equal(mail.subject.includes('\n'), false);
  assert.equal(mail.subject.includes('\r'), false);
  assert.match(mail.subject, /^\[Study meetup\] Study Bcc: x@example\.com: 1 session from 2027-03-25 /);
  assert.equal(mail.text.split('\n')[0], 'Room R 1 (Asia/Seoul)');
  assert.equal(mail.text.split('\n')[1], '1. 2027-03-25 05:00-06:00');
});
