import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookingsToIcs, escapeText, foldLine } from '../src/ics.js';

const CRLF = '\r\n';
const booking = (overrides = {}) => ({
  id: 'b1',
  room: 'A',
  title: 'Reading group',
  start: Date.parse('2027-03-24T10:00:00Z'),
  end: Date.parse('2027-03-24T11:00:00Z'),
  status: 'confirmed',
  createdAt: Date.parse('2027-03-01T00:00:00.123Z'),
  ...overrides,
});

// RFC 5545 unfolding: a CRLF followed by one space or tab is removed.
const unfold = (text) => text.replace(/\r\n[ \t]/g, '');

test('an empty list gives a calendar without events', () => {
  assert.equal(bookingsToIcs([]), `BEGIN:VCALENDAR${CRLF}VERSION:2.0${CRLF}PRODID:-//study-meetup-booking//EN${CRLF}END:VCALENDAR${CRLF}`);
});

test('writes one VEVENT per booking with UTC times and no milliseconds', () => {
  assert.equal(
    bookingsToIcs([booking()]),
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//study-meetup-booking//EN',
      'BEGIN:VEVENT',
      'UID:b1@study-meetup-booking.invalid',
      'DTSTAMP:20270301T000000Z',
      'DTSTART:20270324T100000Z',
      'DTEND:20270324T110000Z',
      'SUMMARY:Reading group',
      'LOCATION:A',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join(CRLF),
  );
});

test('a cancelled booking is marked STATUS:CANCELLED', () => {
  assert.ok(bookingsToIcs([booking({ status: 'cancelled' })]).includes(`STATUS:CANCELLED${CRLF}`));
});

test('every line ends with CRLF and there is no bare LF', () => {
  const text = bookingsToIcs([booking({ title: 'x'.repeat(200) })]);
  assert.ok(text.endsWith(CRLF));
  assert.equal(text.replaceAll(CRLF, '').includes('\n'), false);
  assert.equal(text.replaceAll(CRLF, '').includes('\r'), false);
});

test('escapes backslash, semicolon and comma in TEXT values', () => {
  assert.equal(escapeText('Maths, Unit; A\\B'), 'Maths\\, Unit\\; A\\\\B');
  assert.equal(escapeText('=SUM(A1)'), '=SUM(A1)', 'formulas are not a concern in iCalendar');
  assert.equal(escapeText('Korean 한글 and 😀'), 'Korean 한글 and 😀');
});

test('control characters become one space, so a TEXT value never breaks a line', () => {
  assert.equal(escapeText('one\r\ntwo\tthree'), 'one two three');
  assert.equal(escapeText('\u0000x\u007f'), 'x');
});

test('a title with special characters is written escaped on one SUMMARY line', () => {
  const text = bookingsToIcs([booking({ title: 'Maths, Unit; A\\B' })]);
  assert.ok(text.includes(`SUMMARY:Maths\\, Unit\\; A\\\\B${CRLF}`));
});

test('folds lines longer than 75 octets and unfolding gives back the original', () => {
  const line = `SUMMARY:${'a'.repeat(100)}`;
  const folded = foldLine(line);
  const physical = folded.split(CRLF);
  assert.equal(physical[0].length, 75);
  assert.ok(physical.slice(1).every((part) => part.startsWith(' ') && Buffer.byteLength(part) <= 75));
  assert.equal(unfold(folded), line);
});

test('a short line is not folded', () => {
  assert.equal(foldLine('SUMMARY:Short'), 'SUMMARY:Short');
});

test('Korean text is folded at character boundaries, never inside a 3-byte character', () => {
  const line = `SUMMARY:${'가'.repeat(120)}`;
  const folded = foldLine(line);
  const physical = folded.split(CRLF);
  assert.ok(physical.length > 2);
  for (const part of physical) {
    assert.ok(Buffer.byteLength(part) <= 75, `line too long: ${Buffer.byteLength(part)} octets`);
    assert.equal(part.includes('�'), false);
    assert.equal(Buffer.from(part, 'utf8').toString('utf8'), part);
  }
  assert.equal(unfold(folded), line);
});

test('emoji (4 bytes) are never split across lines', () => {
  const line = `SUMMARY:${'😀'.repeat(40)}`;
  const folded = foldLine(line);
  for (const part of folded.split(CRLF)) {
    assert.ok(Buffer.byteLength(part) <= 75);
    assert.equal(part.includes('�'), false);
  }
  assert.equal(unfold(folded), line);
});

test('a folded SUMMARY of a long Korean title unfolds to the escaped title in the calendar', () => {
  const title = `${'한글 제목, '.repeat(20)}끝`;
  const text = bookingsToIcs([booking({ title })]);
  for (const part of text.split(CRLF)) assert.ok(Buffer.byteLength(part) <= 75);
  const summary = unfold(text).split(CRLF).find((line) => line.startsWith('SUMMARY:'));
  assert.equal(summary, `SUMMARY:${escapeText(title)}`);
});

test('UID is the booking id on the fixed domain, not the sender address', () => {
  assert.ok(bookingsToIcs([booking()]).includes(`UID:b1@study-meetup-booking.invalid${CRLF}`));
});

test('events keep the order they are given in', () => {
  const text = bookingsToIcs([booking({ id: 'first' }), booking({ id: 'second' })]);
  const uids = unfold(text).split(CRLF).filter((line) => line.startsWith('UID:'));
  assert.deepEqual(uids, ['UID:first@study-meetup-booking.invalid', 'UID:second@study-meetup-booking.invalid']);
});
