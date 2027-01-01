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

const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);

test('update changes only the title and keeps everything else', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00'));
  const { booking, changed } = store.update(created.id, { title: '  Renamed  ' });
  assert.equal(changed, true);
  assert.equal(booking.title, 'Renamed');
  assert.equal(booking.room, 'A');
  assert.equal(booking.start, created.start);
  assert.equal(booking.end, created.end);
  assert.equal(booking.id, created.id);
  assert.equal(booking.status, 'confirmed');
  assert.equal(booking.createdAt, created.createdAt);
  assert.equal(store.get(created.id).title, 'Renamed');
});

test('update with the same values changes nothing', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00'));
  const result = store.update(created.id, { title: ' Reading group ', room: ' A ', start: new Date(created.start).toISOString(), end: new Date(created.end).toISOString() });
  assert.equal(result.changed, false);
  assert.deepEqual(result.booking, created);
});

test('update changes the time and the room', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00'));
  const moved = store.update(created.id, { start: '2027-03-10T13:00:00+09:00', end: '2027-03-10T14:00:00+09:00' });
  assert.equal(moved.changed, true);
  assert.equal(hhmm(moved.booking.start), '04:00');
  const other = store.update(created.id, { room: 'B' });
  assert.equal(other.booking.room, 'B');
});

test('update may overlap the booking own previous time', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00'));
  assert.equal(store.update(created.id, { end: '2027-03-10T12:00:00+09:00' }).booking.end, Date.parse('2027-03-10T12:00:00+09:00'));
  assert.equal(store.update(created.id, { start: '2027-03-10T10:30:00+09:00', end: '2027-03-10T11:30:00+09:00' }).changed, true);
});

test('update can pull start earlier or push end later on its own', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00'));
  const earlier = store.update(created.id, { start: '2027-03-10T09:00:00+09:00' });
  assert.equal(earlier.booking.start, Date.parse('2027-03-10T09:00:00+09:00'));
  assert.equal(earlier.booking.end, created.end);
  const later = store.update(created.id, { end: '2027-03-10T12:00:00+09:00' });
  assert.equal(later.booking.end, Date.parse('2027-03-10T12:00:00+09:00'));
});

test('update rejects a single-field change that makes end not after start', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00'));
  for (const patch of [
    { start: '2027-03-10T11:00:00+09:00' },
    { start: '2027-03-10T12:00:00+09:00' },
    { end: '2027-03-10T10:00:00+09:00' },
    { end: '2027-03-10T09:00:00+09:00' },
  ]) {
    assert.throws(() => store.update(created.id, patch), { status: 400, message: 'end must be after start' });
  }
  assert.deepEqual(store.get(created.id), created);
});

test('update rejects overlaps with other confirmed bookings and leaves the booking unchanged', () => {
  const store = createStore();
  store.create(slot('12:00', '13:00'));
  const created = store.create(slot('10:00', '11:00'));
  assert.throws(() => store.update(created.id, { end: '2027-03-10T12:01:00+09:00' }), { status: 409 });
  assert.throws(
    () => store.update(created.id, { title: 'New', start: '2027-03-10T12:30:00+09:00', end: '2027-03-10T13:30:00+09:00' }),
    { status: 409 },
  );
  assert.deepEqual(store.get(created.id), created);
});

test('update allows back-to-back, cancelled slots and other rooms', () => {
  const store = createStore();
  const next = store.create(slot('12:00', '13:00'));
  const created = store.create(slot('10:00', '11:00'));
  assert.equal(store.update(created.id, { end: '2027-03-10T12:00:00+09:00' }).changed, true);
  store.cancel(next.id);
  assert.equal(store.update(created.id, { end: '2027-03-10T13:00:00+09:00' }).changed, true);
  store.create({ ...slot('14:00', '15:00'), room: 'B' });
  assert.equal(store.update(created.id, { start: '2027-03-10T14:00:00+09:00', end: '2027-03-10T15:00:00+09:00' }).changed, true);
});

test('update checks the target room when the room changes', () => {
  const store = createStore();
  store.create({ ...slot('10:00', '11:00'), room: 'B' });
  const created = store.create(slot('10:30', '11:30'));
  assert.throws(() => store.update(created.id, { room: ' b ' }), { status: 409 });
  assert.equal(store.get(created.id).room, 'A');
});

test('update treats a room that differs only in case as a change and stores the new spelling', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00'));
  const result = store.update(created.id, { room: ' a ' });
  assert.equal(result.changed, true);
  assert.equal(result.booking.room, 'a');
});

test('update refuses cancelled and unknown bookings', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00'));
  store.cancel(created.id);
  assert.throws(() => store.update(created.id, { title: 'X' }), { status: 409, message: 'a cancelled booking cannot be modified' });
  assert.equal(store.get(created.id).status, 'cancelled');
  assert.throws(() => store.update('missing', { title: 'X' }), { status: 404 });
});

test('update rejects bad bodies, unknown fields and invalid values', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00'));
  for (const body of [null, [], 'x', 1, undefined]) {
    assert.throws(() => store.update(created.id, body), { status: 400, message: 'request body must be a JSON object' });
  }
  assert.throws(() => store.update(created.id, {}), { status: 400 });
  for (const field of ['status', 'id', 'createdAt', 'titel']) {
    assert.throws(() => store.update(created.id, { title: 'X', [field]: 'cancelled' }), { status: 400, message: `unknown field: ${field}` });
  }
  for (const patch of [{ title: '' }, { title: '   ' }, { title: null }, { room: ' ' }, { room: 1 }]) {
    assert.throws(() => store.update(created.id, patch), { status: 400 });
  }
  for (const value of ['2027-03-10T10:00:00', '2027-03-10T24:00:00+09:00', '2027-02-30T10:00:00+09:00', '2027-03-10T10:00:00+24:00', 5]) {
    assert.throws(() => store.update(created.id, { start: value }), { status: 400, message: /start must be an ISO 8601/ });
  }
  assert.deepEqual(store.get(created.id), created);
});

test('update accepts a leap day', () => {
  const store = createStore();
  const created = store.create({ room: 'A', title: 'T', start: '2028-02-28T10:00:00Z', end: '2028-02-28T11:00:00Z' });
  const result = store.update(created.id, { start: '2028-02-29T10:00:00Z', end: '2028-02-29T11:00:00Z' });
  assert.equal(result.booking.start, Date.parse('2028-02-29T10:00:00Z'));
});

test('update with title, room and time together keeps every value when it conflicts', () => {
  const store = createStore();
  const created = store.create(slot('10:00', '11:00', { room: 'A', title: 'Original title' }));
  const blocker = store.create(slot('13:00', '14:00', { room: 'B', title: 'Blocker' }));
  const createdBefore = structuredClone(store.get(created.id));
  const blockerBefore = structuredClone(store.get(blocker.id));

  assert.throws(
    () => store.update(created.id, {
      title: 'New title',
      room: ' b ',
      start: '2027-03-10T13:30:00+09:00',
      end: '2027-03-10T14:30:00+09:00',
    }),
    { status: 409 },
  );

  assert.deepEqual(store.get(created.id), createdBefore);
  assert.deepEqual(store.get(blocker.id), blockerBefore);
  assert.deepEqual(store.list().map((item) => item.id).sort(), [created.id, blocker.id].sort());
  // The rejected change must not have taken the new time slot in room A or B either.
  assert.equal(store.list({ room: 'A' }).length, 1);
  assert.equal(store.list({ room: 'B' }).length, 1);
});

// Range filter and ordering of list().
const at = (hhmm) => Date.parse(`2027-03-10T${hhmm}:00+09:00`);

function rangeStore() {
  const store = createStore();
  const ids = {};
  for (const [name, room, from, to] of [
    ['before', 'A', '08:00', '09:00'],
    ['touchesFrom', 'A', '09:00', '10:00'],
    ['overlapsFrom', 'A', '10:00', '11:30'],
    ['inside', 'A', '12:00', '13:00'],
    ['overlapsTo', 'A', '13:30', '15:00'],
    ['touchesTo', 'A', '15:00', '16:00'],
    ['after', 'A', '17:00', '18:00'],
    ['other', 'B', '12:00', '13:00'],
  ]) {
    ids[name] = store.create(slot(from, to, { room })).id;
  }
  return { store, ids };
}

test('list() with from and to keeps bookings that overlap [from, to), edges excluded', () => {
  const { store, ids } = rangeStore();
  const got = store.list({ room: 'A', from: at('11:00'), to: at('14:00') }).map((item) => item.id);
  assert.deepEqual(got, [ids.overlapsFrom, ids.inside, ids.overlapsTo]);
  // A booking that spans the whole range is included too.
  const wide = store.list({ room: 'A', from: at('12:15'), to: at('12:45') }).map((item) => item.id);
  assert.deepEqual(wide, [ids.inside]);
});

test('list() accepts from alone and to alone', () => {
  const { store, ids } = rangeStore();
  assert.deepEqual(
    store.list({ room: 'A', from: at('15:00') }).map((item) => item.id),
    [ids.touchesTo, ids.after],
  );
  assert.deepEqual(
    store.list({ room: 'A', to: at('10:00') }).map((item) => item.id),
    [ids.before, ids.touchesFrom],
  );
});

test('list() combines the range with room and includeCancelled', () => {
  const { store, ids } = rangeStore();
  store.cancel(ids.inside);
  const range = { from: at('11:00'), to: at('14:00') };
  assert.deepEqual(store.list({ ...range, room: 'a' }).map((item) => item.id), [ids.overlapsFrom, ids.overlapsTo]);
  assert.deepEqual(
    store.list({ ...range, room: 'A', includeCancelled: true }).map((item) => item.id),
    [ids.overlapsFrom, ids.inside, ids.overlapsTo],
  );
  assert.deepEqual(store.list({ ...range, room: 'B' }).map((item) => item.id), [ids.other]);
});

// createdAt comes from Date.now(), so bookings made back to back can share a millisecond.
// These tests fix the clock instead of relying on timing.
function withClock(times, run) {
  const realNow = Date.now;
  let index = 0;
  Date.now = () => times[Math.min(index++, times.length - 1)];
  try {
    return run();
  } finally {
    Date.now = realNow;
  }
}

test('list() orders by start, then end, whatever the creation order', () => {
  const store = createStore();
  const late = store.create(slot('16:00', '17:00'));
  const longer = store.create(slot('09:00', '11:00', { room: 'B' }));
  const shorter = store.create(slot('09:00', '10:00', { room: 'C' }));
  const other = store.create(slot('12:00', '13:00', { room: 'D' }));
  assert.deepEqual(
    store.list().map((item) => item.id),
    [shorter.id, longer.id, other.id, late.id],
  );
});

test('list() orders bookings with the same start and end by creation time', () => {
  const store = createStore();
  // The second booking is created first and the clock is set so that createdAt differs.
  const [newer, older] = withClock([2_000, 1_000], () => [
    store.create(slot('12:00', '13:00', { room: 'B' })),
    store.create(slot('12:00', '13:00', { room: 'C' })),
  ]);
  assert.equal(older.createdAt < newer.createdAt, true);
  assert.deepEqual(store.list().map((item) => item.id), [older.id, newer.id]);
});

test('list() falls back to id when start, end and createdAt are all equal', () => {
  const store = createStore();
  const twins = withClock([5_000], () => [
    store.create(slot('12:00', '13:00', { room: 'B' })),
    store.create(slot('12:00', '13:00', { room: 'C' })),
    store.create(slot('12:00', '13:00', { room: 'D' })),
  ]);
  assert.equal(new Set(twins.map((item) => item.createdAt)).size, 1);
  const expected = twins.map((item) => item.id).sort();
  assert.deepEqual(store.list().map((item) => item.id), expected);
  assert.deepEqual(store.list({ includeCancelled: true }).map((item) => item.id), expected);
});

test('list() keeps the order after an update moves a booking', () => {
  const store = createStore();
  const first = store.create(slot('09:00', '10:00'));
  const second = store.create(slot('11:00', '12:00'));
  store.update(first.id, { start: '2027-03-10T13:00:00+09:00', end: '2027-03-10T14:00:00+09:00' });
  assert.deepEqual(store.list().map((item) => item.id), [second.id, first.id]);
});

// Bookings restored from a storage object keep the given id and createdAt, so the room-name
// rule can be tested without depending on the clock or on random ids.
const atHour = (hour) => Date.parse(`2027-03-10T${String(hour).padStart(2, '0')}:00:00+09:00`);
const stored = (id, room, status, createdAt, hour) => ({
  id,
  room,
  title: 'Stored',
  start: atHour(hour),
  end: atHour(hour + 1),
  status,
  createdAt,
});
const storeWith = (records) => createStore({ storage: { load: () => ({ bookings: records, idempotencyKeys: [] }), save() {} } });

test('rooms() counts confirmed and cancelled bookings per room and sorts by room key', () => {
  const store = storeWith([
    stored('c1', 'Seminar', 'confirmed', 300, 9),
    stored('c2', 'seminar', 'confirmed', 200, 10),
    stored('c3', 'SEMINAR', 'cancelled', 100, 11),
    stored('c4', 'B', 'confirmed', 400, 9),
    stored('c5', 'Cancelled Only', 'cancelled', 500, 9),
  ]);
  assert.deepEqual(store.rooms(), [
    { room: 'B', confirmed: 1, cancelled: 0 },
    { room: 'SEMINAR', confirmed: 2, cancelled: 1 },
  ]);
  assert.deepEqual(store.rooms({ includeCancelled: true }), [
    { room: 'B', confirmed: 1, cancelled: 0 },
    { room: 'Cancelled Only', confirmed: 0, cancelled: 1 },
    { room: 'SEMINAR', confirmed: 2, cancelled: 1 },
  ]);
});

test('rooms() names a room after its earliest-created booking, cancelled ones included, ties by id', () => {
  const store = storeWith([
    stored('z1', 'K', 'confirmed', 700, 9),
    stored('a1', 'k', 'cancelled', 700, 11), // same createdAt: the smaller id decides
    stored('m1', 'k', 'confirmed', 800, 13),
  ]);
  assert.deepEqual(store.rooms(), [{ room: 'k', confirmed: 2, cancelled: 1 }]);
  assert.deepEqual(store.rooms({ includeCancelled: true }), [{ room: 'k', confirmed: 2, cancelled: 1 }]);
});

test('rooms() keeps the name when includeCancelled is switched on for a mixed room', () => {
  const store = storeWith([
    stored('first', 'Lab', 'cancelled', 100, 9),
    stored('second', 'lab', 'confirmed', 200, 10),
  ]);
  const shown = store.rooms().map((room) => room.room);
  const all = store.rooms({ includeCancelled: true }).map((room) => room.room);
  assert.deepEqual(shown, ['Lab']);
  assert.deepEqual(all, ['Lab']);
});

test('rooms() changes the name when the earliest booking of a room is PATCHed to another case', () => {
  const store = storeWith([
    stored('early', 'Alpha', 'confirmed', 1, 9),
    stored('late', 'alpha', 'confirmed', 2, 10),
  ]);
  assert.deepEqual(store.rooms(), [{ room: 'Alpha', confirmed: 2, cancelled: 0 }]);
  store.update('early', { room: 'alpha' });
  assert.deepEqual(store.rooms(), [{ room: 'alpha', confirmed: 2, cancelled: 0 }]);
  assert.deepEqual(store.rooms({ includeCancelled: true }), [{ room: 'alpha', confirmed: 2, cancelled: 0 }]);
});

test('rooms() is an empty list when nothing is booked', () => {
  assert.deepEqual(createStore().rooms(), []);
  assert.deepEqual(createStore().rooms({ includeCancelled: true }), []);
});
