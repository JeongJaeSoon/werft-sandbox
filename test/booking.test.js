import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore, occurrencesOf } from '../src/store.js';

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
  const first = store.create(slot('14:00', '15:00'));
  for (let i = 0; i < FOLLOW_UPS; i += 1) {
    store.create(slot('14:00', '15:00', { room: `B${i}` }));
  }
  assert.equal(store.get(first.id).createdAt, Date.now());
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

const weekly = (from, to, count, extra = {}) => slot(from, to, { recurrence: { frequency: 'weekly', count }, ...extra });
const WEEK = 7 * 24 * 3_600_000;

test('expands a weekly booking into occurrences', () => {
  const booking = createStore().create(weekly('14:00', '15:00', 3));
  assert.equal(booking.recurrence.count, 3);
  assert.deepEqual(occurrencesOf(booking).map((o) => o.start - booking.start), [0, WEEK, 2 * WEEK]);
});

test('rejects invalid recurrence rules', () => {
  const store = createStore();
  for (const recurrence of [{ frequency: 'daily', count: 3 }, { frequency: 'weekly', count: 1 }, { frequency: 'weekly', count: 53 }, { frequency: 'weekly' }, 'weekly']) {
    assert.throws(() => store.create(slot('14:00', '15:00', { recurrence })), { status: 400 });
  }
});

test('cancelling one occurrence keeps the others and frees only that week', () => {
  const store = createStore();
  const series = store.create(weekly('14:00', '15:00', 3));
  store.cancelOccurrence(series.id, 1);
  assert.deepEqual(occurrencesOf(store.get(series.id)).map((o) => o.status), ['confirmed', 'cancelled', 'confirmed']);
  const nextWeek = (from) => slot(from, '15:00', { start: new Date(series.start + WEEK).toISOString(), end: new Date(series.end + WEEK).toISOString() });
  assert.equal(store.create(nextWeek('14:00')).status, 'confirmed');
  const thirdWeek = { ...nextWeek('14:00'), start: new Date(series.start + 2 * WEEK).toISOString(), end: new Date(series.end + 2 * WEEK).toISOString() };
  assert.throws(() => store.create(thirdWeek), { status: 409 });
});

test('a recurring booking conflicts with a later single booking and vice versa', () => {
  const store = createStore();
  store.create(weekly('14:00', '15:00', 4));
  assert.throws(() => store.create({ ...slot('14:30', '15:30'), start: '2027-03-24T14:30:00+09:00', end: '2027-03-24T15:30:00+09:00' }), { status: 409 });
  assert.throws(() => store.create(weekly('14:30', '15:30', 2, { start: '2027-03-17T14:30:00+09:00', end: '2027-03-17T15:30:00+09:00' })), { status: 409 });
  assert.equal(store.create(weekly('15:00', '16:00', 4)).status, 'confirmed');
});

test('cancelling an occurrence of a single booking or a bad index fails', () => {
  const store = createStore();
  const single = store.create(slot('14:00', '15:00'));
  const series = store.create(weekly('16:00', '17:00', 2));
  assert.throws(() => store.cancelOccurrence(single.id, 0), { status: 404 });
  assert.throws(() => store.cancelOccurrence(series.id, 2), { status: 404 });
  assert.throws(() => store.cancelOccurrence('missing', 0), { status: 404 });
});

test('persists bookings and exceptions to a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'booking-'));
  const file = join(dir, 'nested', 'bookings.json');
  const first = createStore({ file });
  const series = first.create(weekly('14:00', '15:00', 3));
  first.cancelOccurrence(series.id, 1);
  const second = createStore({ file });
  assert.deepEqual(occurrencesOf(second.get(series.id)).map((o) => o.status), ['confirmed', 'cancelled', 'confirmed']);
  assert.throws(() => second.create(weekly('14:00', '15:00', 2)), { status: 409 });
  rmSync(dir, { recursive: true });
});
