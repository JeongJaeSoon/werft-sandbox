import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore as createStoreAt } from '../src/store.js';

const FOLLOW_UPS = 14;
const NOW = Date.parse('2027-03-01T00:00:00+09:00');
const createStore = () => createStoreAt({ now: () => NOW });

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
  assert.equal(store.get(first.id).createdAt, NOW);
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

const at = (start, end, extra = {}) => ({ room: 'A', title: 'Reading group', start, end, ...extra });

test('trims titles and rejects empty or too long ones', () => {
  const store = createStore();
  assert.equal(store.create(slot('14:00', '15:00', { title: '  Hi  ' })).title, 'Hi');
  assert.throws(() => store.create(slot('16:00', '17:00', { title: '\t\n ' })), { status: 400 });
  assert.equal(store.create(slot('16:00', '17:00', { title: 'a'.repeat(100) })).status, 'confirmed');
  assert.throws(() => store.create(slot('18:00', '19:00', { title: 'a'.repeat(101) })), { status: 400 });
  assert.equal(store.create(slot('18:00', '19:00', { title: ` ${'a'.repeat(100)} ` })).status, 'confirmed');
});

test('limits a booking to 4 hours and requires start before end', () => {
  const store = createStore();
  assert.equal(store.create(slot('10:00', '14:00')).status, 'confirmed');
  assert.throws(() => store.create(slot('15:00', '19:01')), { status: 400 });
  assert.throws(() => store.create(slot('15:00', '15:00')), { status: 400 });
  assert.throws(() => store.create(slot('16:00', '15:00')), { status: 400 });
});

test('only allows bookings from now up to 4 weeks ahead', () => {
  const store = createStore();
  assert.equal(store.create(at('2027-03-01T00:00:00+09:00', '2027-03-01T01:00:00+09:00')).status, 'confirmed');
  assert.throws(() => store.create(at('2027-02-28T23:00:00+09:00', '2027-02-28T23:59:00+09:00', { room: 'B' })), { status: 400 });
  assert.equal(store.create(at('2027-03-28T23:00:00+09:00', '2027-03-29T00:00:00+09:00')).status, 'confirmed');
  assert.throws(() => store.create(at('2027-03-28T23:30:00+09:00', '2027-03-29T00:30:00+09:00', { room: 'C' })), { status: 400 });
  assert.throws(() => store.create(at('2027-04-10T10:00:00+09:00', '2027-04-10T11:00:00+09:00', { room: 'D' })), { status: 400 });
});
