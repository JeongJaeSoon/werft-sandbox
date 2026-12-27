import assert from 'node:assert/strict';
import { test } from 'node:test';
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

test('persisted bookings survive a new store', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createStore } = await import('../src/store.js');
  const file = join(mkdtempSync(join(tmpdir(), 'bk-')), 'sub', 'bookings.json');
  const first = createStore({ file });
  const made = first.create({ room: 'A', title: 't', start: '2027-03-24T14:00:00+09:00', end: '2027-03-24T15:00:00+09:00' });
  const gone = first.create({ room: 'B', title: 'u', start: '2027-03-24T14:00:00+09:00', end: '2027-03-24T15:00:00+09:00' });
  first.cancel(gone.id);
  const second = createStore({ file });
  assert.deepEqual(second.list(), first.list());
  assert.equal(second.get(made.id).status, 'confirmed');
  assert.equal(second.get(gone.id).status, 'cancelled');
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 2);
});

test('ignores a torn last line and keeps the conflict check after reload', async () => {
  const { mkdtempSync, appendFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'bk-')), 'bookings.json');
  const first = createStore({ file });
  first.create(slot('10:00', '11:00'));
  appendFileSync(file, '{"id":"x","ro');
  const second = createStore({ file });
  assert.equal(second.list().length, 1);
  assert.throws(() => second.create(slot('10:30', '11:30')), { status: 409 });
});
