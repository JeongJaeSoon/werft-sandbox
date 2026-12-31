import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overlaps } from '../src/overlap.js';
import { createStore } from '../src/store.js';

const FOLLOW_UPS = 14;

const slot = (from, to, extra = {}) => ({
  room: 'A',
  title: 'Reading group',
  start: `2027-03-10T${from}:00+09:00`,
  end: `2027-03-10T${to}:00+09:00`,
  ...extra,
});

test('creates a confirmed booking', () => {
  const booking = createStore().create(slot('14:00', '15:00'));
  assert.equal(booking.status, 'confirmed');
  assert.equal(booking.start, Date.parse('2027-03-10T05:00:00Z'));
});

test('rejects overlapping times in the same room', () => {
  const store = createStore();
  store.create(slot('14:00', '15:00'));
  for (const [from, to] of [['14:00', '15:00'], ['14:30', '15:30'], ['13:30', '14:30'], ['13:00', '16:00'], ['14:15', '14:45']]) {
    assert.throws(() => store.create(slot(from, to)), { status: 409 });
  }
});

test('allows back-to-back bookings', () => {
  const store = createStore();
  store.create(slot('14:00', '15:00'));
  store.create(slot('15:00', '16:00'));
  store.create(slot('13:00', '14:00'));
  assert.equal(store.list().length, 3);
});

test('allows the same time in another room', () => {
  const store = createStore();
  store.create(slot('14:00', '15:00'));
  assert.equal(store.create(slot('14:00', '15:00', { room: 'B' })).status, 'confirmed');
});

test('frees the time slot after cancelling', () => {
  const store = createStore();
  const first = store.create(slot('14:00', '15:00'));
  assert.equal(store.cancel(first.id).status, 'cancelled');
  assert.equal(store.create(slot('14:00', '15:00')).status, 'confirmed');
});

test('keeps the creation time of a booking', () => {
  const store = createStore();
  const before = Date.now();
  const first = store.create(slot('14:00', '15:00'));
  const after = Date.now();
  // Keep the original value as a plain number, so later changes to any object cannot affect it.
  const originalCreatedAt = Number(first.createdAt);
  assert.ok(originalCreatedAt >= before && originalCreatedAt <= after);
  for (let i = 0; i < FOLLOW_UPS; i += 1) {
    store.create(slot('14:00', '15:00', { room: `B${i}` }));
  }
  assert.equal(store.get(first.id).createdAt, originalCreatedAt);
});

test('rejects invalid input', () => {
  const store = createStore();
  assert.throws(() => store.create(slot('15:00', '14:00')), { status: 400 });
  assert.throws(() => store.create(slot('14:00', '15:00', { title: ' ' })), { status: 400 });
  assert.throws(() => store.create({ ...slot('14:00', '15:00'), start: '2027-03-10T14:00' }), { status: 400 });
});

test('cancelling an unknown booking fails', () => {
  assert.throws(() => createStore().cancel('missing'), { status: 404 });
});

test('overlaps() treats adjacent intervals as not overlapping, in both argument orders', () => {
  const first = { start: Date.parse('2027-03-10T14:00:00+09:00'), end: Date.parse('2027-03-10T15:00:00+09:00') };
  const second = { start: Date.parse('2027-03-10T15:00:00+09:00'), end: Date.parse('2027-03-10T16:00:00+09:00') };
  assert.equal(overlaps(first, second), false);
  assert.equal(overlaps(second, first), false);
});

test('overlaps() detects a one-minute overlap, in both argument orders', () => {
  const first = { start: Date.parse('2027-03-10T14:00:00+09:00'), end: Date.parse('2027-03-10T15:00:00+09:00') };
  const second = { start: Date.parse('2027-03-10T14:59:00+09:00'), end: Date.parse('2027-03-10T16:00:00+09:00') };
  assert.equal(overlaps(first, second), true);
  assert.equal(overlaps(second, first), true);
});

test('list hides cancelled bookings unless asked', () => {
  const store = createStore();
  const kept = store.create(slot('14:00', '15:00'));
  const dropped = store.create(slot('16:00', '17:00'));
  store.cancel(dropped.id);
  assert.deepEqual(store.list().map((item) => item.id), [kept.id]);
  assert.deepEqual(store.list({ includeCancelled: false }).map((item) => item.id), [kept.id]);
  assert.deepEqual(store.list({ includeCancelled: true }).map((item) => item.id), [kept.id, dropped.id]);
});

test('treats room names that differ only in case or spaces as the same room, in both directions', () => {
  const store = createStore();
  store.create(slot('14:00', '15:00', { room: 'a' }));
  assert.throws(() => store.create(slot('14:30', '15:30', { room: 'A' })), { status: 409 });
  assert.throws(() => store.create(slot('14:30', '15:30', { room: ' a ' })), { status: 409 });
  assert.equal(store.create(slot('15:00', '16:00', { room: 'A' })).status, 'confirmed');

  const reverse = createStore();
  reverse.create(slot('14:00', '15:00', { room: 'A' }));
  assert.throws(() => reverse.create(slot('14:30', '15:30', { room: 'a' })), { status: 409 });
});

test('keeps the original case of the room name', () => {
  const store = createStore();
  assert.equal(store.create(slot('14:00', '15:00', { room: 'Big Room' })).room, 'Big Room');
  assert.equal(store.list({ room: 'big room' })[0].room, 'Big Room');
});

test('allows rebooking a cancelled slot under a room name with different case', () => {
  const store = createStore();
  const first = store.create(slot('14:00', '15:00', { room: 'A' }));
  store.cancel(first.id);
  assert.equal(store.create(slot('14:00', '15:00', { room: 'a' })).status, 'confirmed');
});

test('list filters by room, ignoring case and surrounding spaces', () => {
  const store = createStore();
  const a = store.create(slot('14:00', '15:00', { room: 'A' }));
  store.create(slot('14:00', '15:00', { room: 'B' }));
  for (const room of ['A', 'a', ' a ']) {
    assert.deepEqual(store.list({ room }).map((item) => item.id), [a.id]);
  }
});

test('list for an unknown room is empty', () => {
  const store = createStore();
  store.create(slot('14:00', '15:00'));
  assert.deepEqual(store.list({ room: 'Nope' }), []);
});

test('list combines the room filter with includeCancelled', () => {
  const store = createStore();
  const kept = store.create(slot('14:00', '15:00', { room: 'A' }));
  const dropped = store.create(slot('16:00', '17:00', { room: 'A' }));
  const other = store.create(slot('14:00', '15:00', { room: 'B' }));
  store.cancel(dropped.id);
  store.cancel(other.id);
  assert.deepEqual(store.list({ room: 'a' }).map((item) => item.id), [kept.id]);
  assert.deepEqual(store.list({ room: 'a', includeCancelled: true }).map((item) => item.id), [kept.id, dropped.id]);
});

test('list with a room filter returns copies', () => {
  const store = createStore();
  const created = store.create(slot('14:00', '15:00'));
  store.list({ room: 'A' })[0].status = 'cancelled';
  assert.equal(store.get(created.id).status, 'confirmed');
});

test('rejects a one-minute overlap with a single 10-11 booking', () => {
  const store = createStore();
  store.create(slot('10:00', '11:00'));
  assert.throws(() => store.create(slot('10:59', '11:30')), { status: 409 });
  assert.equal(store.list().length, 1);
});

test('rejects dates and times that do not exist', () => {
  const store = createStore();
  const bad = [
    '2027-00-10T14:00:00+09:00', // month 0
    '2027-13-10T14:00:00+09:00', // month 13
    '2027-01-00T14:00:00+09:00', // day 0
    '2027-01-32T14:00:00+09:00',
    '2027-04-31T14:00:00+09:00', // April has 30 days
    '2027-02-29T14:00:00+09:00', // 2027 is not a leap year
    '2027-02-30T14:00:00+09:00',
    '2100-02-29T14:00:00+09:00', // divisible by 100, not by 400
    '2027-03-10T24:00:00+09:00',
    '2027-03-10T24:00+09:00',
    '2027-03-10T25:00:00+09:00',
    '2027-03-10T14:60:00+09:00',
    '2027-03-10T14:00:60+09:00',
    '2027-03-10T14:00:00+24:00',
    '2027-03-10T14:00:00+09:60',
    '2027-03-10T14:00:00-99:00',
  ];
  for (const start of bad) {
    assert.throws(() => store.create({ ...slot('14:00', '15:00'), start, end: '2030-01-01T00:00:00Z' }), { status: 400 }, start);
    assert.throws(() => store.create({ ...slot('14:00', '15:00'), start: '2026-01-01T00:00:00Z', end: start }), { status: 400 }, start);
  }
  assert.equal(store.list().length, 0);
});

test('accepts valid edge dates, times and offsets', () => {
  const cases = [
    ['2028-02-29T10:00:00+09:00', '2028-02-29T11:00:00+09:00'], // leap year
    ['2000-02-29T10:00:00Z', '2000-02-29T11:00:00Z'], // divisible by 400
    ['2027-12-31T23:00:00Z', '2027-12-31T23:59:59Z'],
    ['2027-03-10T00:00:00Z', '2027-03-10T23:59:59Z'],
    ['2027-03-10T23:59:58.5Z', '2027-03-10T23:59:59.999Z'], // fractional seconds
    ['2027-03-10T10:00+09:00', '2027-03-10T11:00+09:00'], // no seconds
    ['2027-04-30T10:00:00+23:59', '2027-04-30T11:00:00+23:59'], // widest offset the check allows
    ['2027-03-10T10:00:00-05:30', '2027-03-10T11:00:00-05:30'],
  ];
  for (const [start, end] of cases) {
    const store = createStore();
    const booking = store.create({ ...slot('14:00', '15:00'), start, end });
    assert.equal(booking.start, Date.parse(start), start);
    assert.equal(booking.end, Date.parse(end), end);
  }
});
