import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { bookingsToCsv } from '../src/csv.js';
import { createApp } from '../src/server.js';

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

test('empty list gives only the header', () => {
  assert.equal(bookingsToCsv([]), `${HEADER}\r\n`);
});

test('writes one row per booking with ISO times', () => {
  assert.equal(
    bookingsToCsv([booking()]),
    `${HEADER}\r\nb1,A,Reading group,2027-03-24T10:00:00.000Z,2027-03-24T11:00:00.000Z,confirmed,2027-03-01T00:00:00.000Z\r\n`,
  );
});

test('escapes commas, quotes and newlines', () => {
  const csv = bookingsToCsv([booking({ title: 'a, "b"\nc' })]);
  assert.ok(csv.includes('"a, ""b""\nc"'));
});

test('neutralises spreadsheet formulas', () => {
  assert.ok(bookingsToCsv([booking({ title: '=SUM(A1)' })]).includes(",'=SUM(A1),"));
});

test('excludes cancelled bookings by default', () => {
  const csv = bookingsToCsv([booking(), booking({ id: 'b2', status: 'cancelled' })]);
  assert.ok(csv.includes('b1,'));
  assert.ok(!csv.includes('b2,'));
});

test('includeCancelled switch keeps cancelled bookings', () => {
  const csv = bookingsToCsv([booking({ id: 'b2', status: 'cancelled' })], { includeCancelled: true });
  assert.ok(csv.includes('b2,') && csv.includes(',cancelled,'));
});

test('GET /bookings.csv serves CSV without cancelled bookings', async () => {
  const app = createApp();
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    const make = async (room) => (await (await fetch(`${base}/bookings`, {
      method: 'POST',
      body: JSON.stringify({ room, title: 'T', start: '2027-03-24T14:00:00+09:00', end: '2027-03-24T15:00:00+09:00' }),
    })).json()).booking;
    await make('A');
    const gone = await make('B');
    await fetch(`${base}/bookings/${gone.id}`, { method: 'DELETE' });

    const response = await fetch(`${base}/bookings.csv`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/csv/);
    const lines = (await response.text()).trim().split('\r\n');
    assert.equal(lines[0], HEADER);
    assert.equal(lines.length, 2);
    assert.ok(!lines.join().includes(gone.id));
  } finally {
    app.close();
  }
});
