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

test('rejects a one-minute overlap with a single 10-11 booking', () => {
  const store = createStore();
  store.create(slot('10:00', '11:00'));
  assert.throws(() => store.create(slot('10:59', '11:30')), { status: 409 });
  assert.equal(store.list().length, 1);
});
