import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookingsToCsv, escapeField } from '../src/csv.js';

const HEADER = 'id,room,title,start,end,status,createdAt';
const booking = (overrides = {}) => ({
  id: 'b1',
  room: 'A',
  title: 'Reading group',
  start: Date.parse('2027-03-24T10:00:00Z'),
  end: Date.parse('2027-03-24T11:00:00Z'),
  status: 'confirmed',
  createdAt: Date.parse('2027-03-01T00:00:00Z'),
  ...overrides,
});

test('an empty list gives only the header line', () => {
  assert.equal(bookingsToCsv([]), `${HEADER}\r\n`);
});

test('writes one CRLF-terminated row per booking with ISO times in UTC', () => {
  assert.equal(
    bookingsToCsv([booking(), booking({ id: 'b2', status: 'cancelled' })]),
    `${HEADER}\r\n` +
      'b1,A,Reading group,2027-03-24T10:00:00.000Z,2027-03-24T11:00:00.000Z,confirmed,2027-03-01T00:00:00.000Z\r\n' +
      'b2,A,Reading group,2027-03-24T10:00:00.000Z,2027-03-24T11:00:00.000Z,cancelled,2027-03-01T00:00:00.000Z\r\n',
  );
});

test('quotes commas, quotes and line breaks', () => {
  assert.equal(escapeField('a,b'), '"a,b"');
  assert.equal(escapeField('say "hi"'), '"say ""hi"""');
  assert.equal(escapeField('one\ntwo'), '"one\ntwo"');
  assert.equal(escapeField('one\r\ntwo'), '"one\r\ntwo"');
  assert.equal(escapeField('plain'), 'plain');
  assert.ok(bookingsToCsv([booking({ title: 'a, "b"\nc' })]).includes(',"a, ""b""\nc",'));
});

test('keeps Korean text and emoji as they are', () => {
  assert.equal(escapeField('스터디 모임 🎉'), '스터디 모임 🎉');
});

test('neutralises spreadsheet formulas', () => {
  for (const start of ['=', '+', '-', '@', '\t', '\r']) {
    assert.equal(escapeField(`${start}1`).replace(/^"|"$/g, ''), `'${start}1`);
  }
  assert.ok(bookingsToCsv([booking({ title: '=SUM(A1)' })]).includes(",'=SUM(A1),"));
});

test('neutralises a formula before quoting it', () => {
  assert.equal(escapeField('=HYPERLINK("x","y")'), '"\'=HYPERLINK(""x"",""y"")"');
});

test('does not touch a value that only contains a formula character', () => {
  assert.equal(escapeField('a=b'), 'a=b');
});
