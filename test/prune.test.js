import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createApp } from '../src/server.js';
import { createFileStorage } from '../src/storage.js';
import { createStore, DEFAULT_PRUNE_MIN_AGE_MS, MAX_PRUNE_LISTED } from '../src/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
const freshDir = () => {
  counter += 1;
  const dir = path.join(root, `case-${counter}`);
  fs.mkdirSync(dir);
  return dir;
};
const freshFile = () => path.join(freshDir(), 'bookings.json');

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2027-03-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

// One hour in room A on a January day (UTC). Everything in January is far enough in the past for
// the default minimum age of 7 days when "now" is NOW.
const jan = (day, extra = {}) => ({
  room: 'A',
  title: `January ${day}`,
  start: `2027-01-${String(day).padStart(2, '0')}T10:00:00Z`,
  end: `2027-01-${String(day).padStart(2, '0')}T11:00:00Z`,
  ...extra,
});
// The end of the January booking of that day, a handy `before`.
const endOf = (day) => `2027-01-${String(day).padStart(2, '0')}T11:00:00Z`;

// A store whose clock the test moves.
function makeStore(options = {}) {
  const clock = { now: NOW };
  const store = createStore({ now: () => clock.now, ...options });
  return { store, clock };
}

async function startApp(store) {
  const app = createApp({ store });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  return { base, close: () => { app.closeAllConnections(); app.close(); } };
}

async function withApp(store, run) {
  const server = await startApp(store);
  try {
    return await run(server.base);
  } finally {
    server.close();
  }
}

const prune = (base, body, headers = {}) =>
  fetch(`${base}/bookings/prune`, { method: 'POST', headers, body: JSON.stringify(body) });
const pruneJson = async (base, body, expected = 200, headers) => {
  const response = await prune(base, body, headers);
  const json = await response.json();
  assert.equal(response.status, expected, JSON.stringify(json));
  return json;
};
const post = (base, route, body, key) => fetch(`${base}${route}`, {
  method: 'POST',
  headers: key === undefined ? {} : { 'Idempotency-Key': key },
  body: JSON.stringify(body),
});
const getJson = async (base, route) => (await fetch(`${base}${route}`)).json();
const ids = (list) => list.map((booking) => booking.id);

// A storage in memory that counts saves, remembers the last one and can be made to fail.
function memoryStorage() {
  const state = { saves: 0, data: undefined, fail: false };
  return {
    state,
    load: () => ({ bookings: [], idempotencyKeys: [] }),
    save(data) {
      if (state.fail) throw new Error('disk trouble');
      state.saves += 1;
      state.data = structuredClone(data);
    },
  };
}

// Runs `run` with console.error silenced and returns what was logged.
async function quietly(run) {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);
  try {
    await run();
  } finally {
    console.error = original;
  }
  return logged;
}

// ---- options

test('pruneMinAgeMs must be a non-negative integer', () => {
  for (const value of [-1, 1.5, Number.NaN, Infinity, '5', null]) {
    assert.throws(() => createStore({ pruneMinAgeMs: value }), /pruneMinAgeMs must be a non-negative integer/, String(value));
  }
  createStore({ pruneMinAgeMs: 0 });
  createStore({ pruneMinAgeMs: 1 });
  assert.equal(DEFAULT_PRUNE_MIN_AGE_MS, 7 * 24 * 60 * 60 * 1000);
});

// ---- validation

test('invalid requests are 400 with or without dryRun and change nothing', async () => {
  const storage = memoryStorage();
  const { store } = makeStore({ storage });
  const kept = store.create(jan(5));
  store.cancel(kept.id);
  const savesBefore = storage.state.saves;
  await withApp(store, async (base) => {
    const cases = [
      [{}, 'before is required'],
      [{ scope: 'all' }, 'before is required'],
      [{ before: null }, 'before must be an ISO 8601 time with an offset'],
      [{ before: 1798761600000 }, 'before must be an ISO 8601 time with an offset'],
      [{ before: '2027-01-15' }, 'before must be an ISO 8601 time with an offset'],
      [{ before: '2027-01-15T00:00:00' }, 'before must be an ISO 8601 time with an offset'],
      [{ before: '2027-02-30T00:00:00Z' }, 'before must be an ISO 8601 time with an offset'],
      [{ before: '2027-01-15T00:00:00Z', scope: 'ALL' }, 'scope must be one of: cancelled, all'],
      [{ before: '2027-01-15T00:00:00Z', scope: 'confirmed' }, 'scope must be one of: cancelled, all'],
      [{ before: '2027-01-15T00:00:00Z', scope: null }, 'scope must be one of: cancelled, all'],
      [{ before: '2027-01-15T00:00:00Z', scope: ['all'] }, 'scope must be one of: cancelled, all'],
      [{ before: '2027-01-15T00:00:00Z', dryRun: 'true' }, 'dryRun must be true or false'],
      [{ before: '2027-01-15T00:00:00Z', dryRun: 1 }, 'dryRun must be true or false'],
      [{ before: '2027-01-15T00:00:00Z', dryRun: null }, 'dryRun must be true or false'],
      [{ before: '2027-01-15T00:00:00Z', room: 'A' }, 'unknown field: room'],
      [{ before: '2027-01-15T00:00:00Z', includeCancelled: true }, 'unknown field: includeCancelled'],
      [[], 'request body must be a JSON object'],
      ['text', 'request body must be a JSON object'],
      [null, 'request body must be a JSON object'],
      [5, 'request body must be a JSON object'],
    ];
    for (const [body, message] of cases) {
      for (const dryRun of [undefined, true, false]) {
        const sent = dryRun === undefined || Array.isArray(body) || body === null || typeof body !== 'object'
          ? body
          : { ...body, ...('dryRun' in body ? {} : { dryRun }) };
        assert.deepEqual(await pruneJson(base, sent, 400), { error: message }, JSON.stringify(sent));
      }
    }
    const broken = await fetch(`${base}/bookings/prune`, { method: 'POST', body: '{"before":' });
    assert.equal(broken.status, 400);
    assert.deepEqual(await broken.json(), { error: 'request body must be JSON' });
    const large = await fetch(`${base}/bookings/prune`, { method: 'POST', body: JSON.stringify({ before: 'x'.repeat(20_000) }) });
    assert.equal(large.status, 413);
  });
  assert.equal(storage.state.saves, savesBefore);
  assert.deepEqual(ids(store.list({ includeCancelled: true })), [kept.id]);
});

test('before must be at least the minimum age in the past (7 days by default)', async () => {
  const { store } = makeStore();
  store.create(jan(5));
  await withApp(store, async (base) => {
    const limit = NOW - 7 * DAY;
    const refused = await pruneJson(base, { before: iso(limit + 1) }, 400);
    assert.deepEqual(refused, { error: 'before must be at least 7 days in the past' });
    assert.deepEqual(await pruneJson(base, { before: iso(NOW + DAY), dryRun: true }, 400), refused);
    assert.deepEqual(await pruneJson(base, { before: iso(NOW), scope: 'all' }, 400), refused);
    // Exactly the limit is allowed.
    const accepted = await pruneJson(base, { before: iso(limit), dryRun: true });
    assert.equal(accepted.before, iso(limit));
    // The offset does not matter, only the instant.
    assert.equal((await pruneJson(base, { before: '2027-02-22T09:00:00+09:00', dryRun: true })).before, iso(limit));
    await pruneJson(base, { before: '2027-02-22T09:00:01+09:00', dryRun: true }, 400);
  });
});

test('the refusal names the configured minimum age', async () => {
  const cases = [
    [DAY, 'before must be at least 1 day in the past'],
    [3 * DAY, 'before must be at least 3 days in the past'],
    [36 * HOUR, 'before must be at least 36 hours in the past'],
    [HOUR, 'before must be at least 1 hour in the past'],
    [90_000, 'before must be at least 90 seconds in the past'],
    [1500, 'before must be at least 1500 milliseconds in the past'],
    [0, 'before must not be in the future'],
  ];
  for (const [pruneMinAgeMs, message] of cases) {
    const { store } = makeStore({ pruneMinAgeMs });
    await withApp(store, async (base) => {
      assert.deepEqual(await pruneJson(base, { before: iso(NOW - pruneMinAgeMs + 1) }, 400), { error: message }, message);
      await pruneJson(base, { before: iso(NOW - pruneMinAgeMs) });
    });
  }
});

test('a small minimum age is honoured: a booking of yesterday can be pruned', async () => {
  const { store } = makeStore({ pruneMinAgeMs: 0 });
  const yesterday = store.create({ room: 'A', title: 'x', start: iso(NOW - DAY), end: iso(NOW - DAY + HOUR) });
  store.cancel(yesterday.id);
  const result = store.prune({ before: iso(NOW) });
  assert.equal(result.pruned, 1);
  assert.equal(store.get(yesterday.id), undefined);
});

// ---- what is pruned

test('the answer has the documented shape and only cancelled bookings by default', async () => {
  const { store } = makeStore();
  const cancelled = store.create(jan(5));
  store.cancel(cancelled.id);
  const confirmed = store.create(jan(6));
  await withApp(store, async (base) => {
    const body = await pruneJson(base, { before: '2027-01-31T00:00:00Z' });
    assert.deepEqual(Object.keys(body), ['before', 'scope', 'dryRun', 'matched', 'protected', 'pruned', 'bookings', 'bookingsTruncated']);
    assert.deepEqual(body, {
      before: '2027-01-31T00:00:00.000Z',
      scope: 'cancelled',
      dryRun: false,
      matched: 1,
      protected: 0,
      pruned: 1,
      bookings: [{
        id: cancelled.id,
        room: 'A',
        title: 'January 5',
        start: '2027-01-05T10:00:00.000Z',
        end: '2027-01-05T11:00:00.000Z',
        status: 'cancelled',
        createdAt: iso(NOW),
      }],
      bookingsTruncated: false,
    });
    assert.deepEqual(ids(await getJson(base, '/bookings?includeCancelled=true')), [confirmed.id]);
  });
});

test('scope "all" also prunes ended confirmed bookings, but never a running or future one', async () => {
  const { store } = makeStore();
  const oldConfirmed = store.create(jan(5));
  const oldCancelled = store.create(jan(6));
  store.cancel(oldCancelled.id);
  const running = store.create({ room: 'B', title: 'running', start: iso(NOW - HOUR), end: iso(NOW + HOUR) });
  const future = store.create({ room: 'B', title: 'future', start: iso(NOW + DAY), end: iso(NOW + DAY + HOUR) });
  const futureCancelled = store.create({ room: 'B', title: 'later', start: iso(NOW + 2 * DAY), end: iso(NOW + 2 * DAY + HOUR) });
  store.cancel(futureCancelled.id);
  await withApp(store, async (base) => {
    const body = await pruneJson(base, { before: iso(NOW - 7 * DAY), scope: 'all' });
    assert.equal(body.scope, 'all');
    assert.equal(body.matched, 2);
    assert.equal(body.pruned, 2);
    assert.deepEqual(ids(body.bookings), [oldConfirmed.id, oldCancelled.id]);
    assert.deepEqual(
      ids(await getJson(base, '/bookings?includeCancelled=true')),
      [running.id, future.id, futureCancelled.id],
    );
    // The explicit default behaves like no scope.
    assert.equal((await pruneJson(base, { before: iso(NOW - 7 * DAY), scope: 'cancelled' })).pruned, 0);
  });
});

test('a booking is pruned when end <= before: end === before goes, one millisecond later stays', () => {
  const { store } = makeStore();
  const edge = store.create(jan(5));
  const after = store.create(jan(6));
  store.cancel(edge.id);
  store.cancel(after.id);
  const earlier = store.prune({ before: iso(Date.parse(endOf(5)) - 1), dryRun: true });
  assert.equal(earlier.matched, 0);
  const exact = store.prune({ before: endOf(5) });
  assert.deepEqual(ids(exact.bookings), [edge.id]);
  assert.equal(store.get(edge.id), undefined);
  assert.ok(store.get(after.id));
  // The same rule as the list: what `from=<before>` hides is what `before` prunes.
  assert.deepEqual(ids(store.list({ includeCancelled: true, from: Date.parse(endOf(6)) })), []);
  assert.equal(store.prune({ before: endOf(6) }).pruned, 1);
});

test('the listed bookings are in list order and a start of the range is not needed', () => {
  const { store } = makeStore();
  const late = store.create(jan(9));
  const early = store.create(jan(3));
  const other = store.create({ ...jan(3), room: 'B' });
  for (const booking of [late, early, other]) store.cancel(booking.id);
  const result = store.prune({ before: '2027-02-01T00:00:00Z', dryRun: true });
  assert.deepEqual(ids(result.bookings), ids(store.list({ includeCancelled: true })));
  assert.equal(ids(result.bookings).at(-1), late.id);
});

// ---- dryRun and nothing to do

test('dryRun counts but changes and saves nothing', async () => {
  const storage = memoryStorage();
  const { store, clock } = makeStore({ storage });
  const first = store.create(jan(5));
  store.cancel(first.id);
  store.createOnce(jan(6), { idempotencyKey: 'old-key', respond: (booking) => ({ booking }) });
  store.cancel(store.list()[0].id);
  clock.now += 2 * DAY; // the key record is expired, but nothing has removed it yet
  const savesBefore = storage.state.saves;
  const fileBefore = structuredClone(storage.state.data);
  const listBefore = store.list({ includeCancelled: true });
  await withApp(store, async (base) => {
    const body = await pruneJson(base, { before: '2027-02-01T00:00:00Z', dryRun: true });
    assert.equal(body.dryRun, true);
    assert.equal(body.matched, 2);
    assert.equal(body.pruned, 2);
    assert.equal(body.bookings.length, 2);
    const all = await pruneJson(base, { before: '2027-02-01T00:00:00Z', dryRun: true, scope: 'all' });
    assert.equal(all.pruned, 2);
  });
  assert.equal(storage.state.saves, savesBefore);
  assert.deepEqual(storage.state.data, fileBefore);
  assert.deepEqual(store.list({ includeCancelled: true }), listBefore);
  // The real call then prunes exactly what the preview said.
  const real = store.prune({ before: '2027-02-01T00:00:00Z' });
  assert.equal(real.pruned, 2);
  assert.equal(storage.state.saves, savesBefore + 1);
});

test('nothing to prune is 200 with zeros, saves nothing and leaves the key records alone', async () => {
  const storage = memoryStorage();
  const { store, clock } = makeStore({ storage });
  store.createOnce(jan(5), { idempotencyKey: 'expired-key', respond: (booking) => ({ booking }) });
  clock.now += 2 * DAY; // expired, and still stored until the next saved change
  const savesBefore = storage.state.saves;
  const fileBefore = structuredClone(storage.state.data);
  await withApp(store, async (base) => {
    for (const body of [
      { before: '2027-01-01T00:00:00Z' }, // nothing that old
      { before: '2027-02-01T00:00:00Z' }, // old enough, but confirmed and the scope is cancelled
    ]) {
      assert.deepEqual(await pruneJson(base, body), {
        before: iso(Date.parse(body.before)),
        scope: 'cancelled',
        dryRun: false,
        matched: 0,
        protected: 0,
        pruned: 0,
        bookings: [],
        bookingsTruncated: false,
      });
    }
  });
  assert.equal(storage.state.saves, savesBefore);
  assert.deepEqual(storage.state.data, fileBefore);
  assert.equal(fileBefore.idempotencyKeys.length, 1, 'the expired record is still in the last saved file');
  assert.equal(store.list().length, 1);
});

test('without a DATA_FILE prune works on memory and creates no file', async () => {
  const { store } = makeStore();
  const booking = store.create(jan(5));
  store.cancel(booking.id);
  assert.equal(store.prune({ before: '2027-02-01T00:00:00Z' }).pruned, 1);
  assert.deepEqual(store.list({ includeCancelled: true }), []);
});

// ---- Idempotency-Key

test('a booking that a live key record points at is kept and counted as protected', async () => {
  const storage = memoryStorage();
  const { store, clock } = makeStore({ storage });
  await withApp(store, async (base) => {
    const keyed = await (await post(base, '/bookings', jan(5), 'key-1')).json();
    const plain = store.create(jan(6));
    store.cancel(keyed.booking.id);
    store.cancel(plain.id);
    const savesBefore = storage.state.saves;

    const preview = await pruneJson(base, { before: '2027-02-01T00:00:00Z', dryRun: true });
    assert.deepEqual([preview.matched, preview.protected, preview.pruned], [2, 1, 1]);
    const body = await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    assert.deepEqual([body.matched, body.protected, body.pruned], [2, 1, 1]);
    assert.deepEqual(ids(body.bookings), [plain.id]);
    assert.equal(storage.state.saves, savesBefore + 1);
    assert.equal(storage.state.data.idempotencyKeys.length, 1);

    // The retry still gets the first 201 answer, snapshot and all, and books nothing.
    const retry = await post(base, '/bookings', jan(5), 'key-1');
    assert.equal(retry.status, 201);
    assert.deepEqual(await retry.json(), keyed);
    assert.equal((await getJson(base, `/bookings/${keyed.booking.id}`)).status, 'cancelled');

    // Only protected bookings are left: a real call has nothing to do and saves nothing.
    const again = await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    assert.deepEqual([again.matched, again.protected, again.pruned], [1, 1, 0]);
    assert.equal(storage.state.saves, savesBefore + 1);

    // A day later the record has expired; the booking can go, and so does the record.
    clock.now += DAY;
    const later = await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    assert.deepEqual([later.matched, later.protected, later.pruned], [1, 0, 1]);
    assert.equal(storage.state.data.idempotencyKeys.length, 0);
    assert.equal(storage.state.data.bookings.length, 0);
    // The key is free again: the same request is a new booking.
    const fresh = await post(base, '/bookings', jan(5), 'key-1');
    assert.equal(fresh.status, 201);
    assert.notEqual((await fresh.json()).booking.id, keyed.booking.id);
  });
});

test('a recurring series with a live key is kept whole; without the key it is pruned', async () => {
  const storage = memoryStorage();
  const { store, clock } = makeStore({ storage });
  const weekly = (extra = {}) => ({
    room: 'A', title: 'Series', start: '2027-01-06T19:00:00+09:00', end: '2027-01-06T21:00:00+09:00',
    frequency: 'weekly', count: 4, ...extra,
  });
  await withApp(store, async (base) => {
    const keyed = await (await post(base, '/bookings/recurring', weekly(), 'series-key')).json();
    const unkeyed = await (await post(base, '/bookings/recurring', weekly({ room: 'B' }))).json();
    for (const created of [keyed, unkeyed]) {
      const cancelled = await fetch(`${base}/bookings/series/${created.seriesId}`, { method: 'DELETE' });
      assert.equal(cancelled.status, 200);
    }
    const body = await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    assert.deepEqual([body.matched, body.protected, body.pruned], [8, 4, 4]);
    assert.deepEqual(new Set(ids(body.bookings)), new Set(ids(unkeyed.bookings)));
    assert.equal((await getJson(base, `/bookings?seriesId=${keyed.seriesId}&includeCancelled=true`)).length, 4);
    // The retry of the original request returns the whole first answer.
    const retry = await post(base, '/bookings/recurring', weekly(), 'series-key');
    assert.equal(retry.status, 201);
    assert.deepEqual(await retry.json(), keyed);

    clock.now += DAY;
    const later = await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    assert.deepEqual([later.matched, later.protected, later.pruned], [4, 0, 4]);
    assert.deepEqual(storage.state.data.bookings, []);
    assert.deepEqual(storage.state.data.idempotencyKeys, []);
  });
});

test('a pruned file loads again after a restart, also when it had expired key records', async () => {
  const file = freshFile();
  const { store, clock } = makeStore({ dataFile: file });
  await withApp(store, async (base) => {
    const keyed = await (await post(base, '/bookings', jan(5), 'single-key')).json();
    const series = await (await post(base, '/bookings/recurring', {
      room: 'B', title: 'Series', start: '2027-01-06T10:00:00Z', end: '2027-01-06T11:00:00Z', frequency: 'daily', count: 3,
    }, 'series-key')).json();
    const kept = store.create({ ...jan(20), room: 'C' });
    store.cancel(keyed.booking.id);
    await fetch(`${base}/bookings/series/${series.seriesId}`, { method: 'DELETE' });
    clock.now += 2 * DAY; // both key records are expired, but still in memory and in the file
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).idempotencyKeys.length, 2);

    const body = await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    assert.equal(body.pruned, 4);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).idempotencyKeys, []);

    // Nothing in the file points at a deleted booking: a new store reads it without complaint.
    const restarted = createStore({ dataFile: file, now: () => clock.now });
    assert.deepEqual(restarted.list({ includeCancelled: true }), [{ ...kept }]);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['bookings.json']);
  });
});

test('a live key record keeps the file loadable: its bookings are still there after a restart', async () => {
  const file = freshFile();
  const { store, clock } = makeStore({ dataFile: file });
  await withApp(store, async (base) => {
    const keyed = await (await post(base, '/bookings', jan(5), 'live-key')).json();
    store.cancel(keyed.booking.id);
    assert.equal((await pruneJson(base, { before: '2027-02-01T00:00:00Z', scope: 'all' })).protected, 1);
    const restarted = createStore({ dataFile: file, now: () => clock.now });
    assert.deepEqual(ids(restarted.list({ includeCancelled: true })), [keyed.booking.id]);
    const replay = restarted.createOnce(jan(5), { idempotencyKey: 'live-key', respond: () => assert.fail('not a new booking') });
    assert.equal(replay.replayed, true);
  });
});

test('the Idempotency-Key header is not read by prune', async () => {
  const storage = memoryStorage();
  const { store } = makeStore({ storage });
  const old = store.create(jan(5));
  store.cancel(old.id);
  const other = store.create(jan(6));
  store.cancel(other.id);
  await withApp(store, async (base) => {
    const first = await pruneJson(base, { before: endOf(5) }, 200, { 'Idempotency-Key': 'same' });
    assert.equal(first.pruned, 1);
    // The same key with another request is not a 409 and is not a replay either.
    const second = await pruneJson(base, { before: endOf(6) }, 200, { 'Idempotency-Key': 'same' });
    assert.equal(second.pruned, 1);
    // A value that would be refused on the booking endpoints is ignored as well.
    const third = await pruneJson(base, { before: endOf(6) }, 200, { 'Idempotency-Key': 'x'.repeat(300) });
    assert.equal(third.pruned, 0);
    assert.deepEqual(storage.state.data.idempotencyKeys, []);
  });
});

// ---- saving

test('a failed save answers 500 and puts bookings, their order and the key records back', async () => {
  const storage = memoryStorage();
  const { store, clock } = makeStore({ storage });
  await withApp(store, async (base) => {
    // Creation order is not start order, so the insertion order of the map can be checked.
    const made = [jan(9), jan(3), jan(7), jan(5)].map((input) => store.create(input));
    const keyed = await (await post(base, '/bookings', { ...jan(12), room: 'K' }, 'live-key')).json();
    const expiredBefore = store.createOnce({ ...jan(13), room: 'E' }, { idempotencyKey: 'expired-key', respond: (booking) => ({ booking }) });
    assert.equal(expiredBefore.replayed, false);
    clock.now += 2 * DAY - 1; // the first two key records are expired now, fresh-key is made next
    store.createOnce({ ...jan(14), room: 'F' }, { idempotencyKey: 'fresh-key', respond: (booking) => ({ booking }) });
    for (const booking of [made[1], made[3]]) store.cancel(booking.id);
    const listBefore = store.list({ includeCancelled: true });
    const fileBefore = structuredClone(storage.state.data);
    const fileIds = fileBefore.bookings.map((booking) => booking.id);

    storage.state.fail = true;
    const logged = await quietly(async () => {
      const response = await prune(base, { before: '2027-02-01T00:00:00Z' });
      assert.equal(response.status, 500);
      assert.deepEqual(await response.json(), { error: 'internal error' });
    });
    storage.state.fail = false;
    assert.equal(logged.length, 1);
    assert.deepEqual(store.list({ includeCancelled: true }), listBefore);
    assert.deepEqual(storage.state.data, fileBefore);

    // The next save shows the same order as before, with the key records that were there.
    store.create({ ...jan(20), room: 'Z' });
    const saved = storage.state.data;
    assert.deepEqual(saved.bookings.slice(0, fileIds.length).map((booking) => booking.id), fileIds);
    assert.deepEqual(
      saved.idempotencyKeys.map((record) => record.key),
      fileBefore.idempotencyKeys.map((record) => record.key),
    );
    // The fresh key is still replayed, the booking it points at is still there, and the retry works.
    assert.equal(store.get(keyed.booking.id).title, 'January 12');
    const ok = await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    assert.equal(ok.pruned, 2);
  });
});

test('a failed save in every step leaves the data file as it was', async (t) => {
  const failing = { armed: false };
  const fsWith = (step) => ({
    ...fs,
    [step]: (...args) => {
      if (failing.armed) throw Object.assign(new Error(`disk trouble in ${step}`), { code: 'EIO' });
      return fs[step](...args);
    },
  });
  for (const step of ['openSync', 'writeFileSync', 'fsyncSync', 'renameSync']) {
    await t.test(step, async () => {
      const dir = freshDir();
      const file = path.join(dir, 'bookings.json');
      failing.armed = false;
      const { store } = makeStore({ storage: createFileStorage(file, { fs: fsWith(step) }) });
      const old = store.create(jan(5));
      store.cancel(old.id);
      const fileBefore = fs.readFileSync(file, 'utf8');
      await withApp(store, async (base) => {
        await quietly(async () => {
          failing.armed = true;
          const response = await prune(base, { before: '2027-02-01T00:00:00Z' });
          failing.armed = false;
          assert.equal(response.status, 500);
        });
        assert.equal(fs.readFileSync(file, 'utf8'), fileBefore);
        assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
        assert.ok(store.get(old.id));
        assert.equal((await pruneJson(base, { before: '2027-02-01T00:00:00Z' })).pruned, 1);
      });
    });
  }
});

test('a normal prune writes nothing to the log', async () => {
  const { store } = makeStore();
  const old = store.create(jan(5));
  store.cancel(old.id);
  const logged = [];
  const originals = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...args) => logged.push(args);
  console.warn = (...args) => logged.push(args);
  console.error = (...args) => logged.push(args);
  try {
    await withApp(store, async (base) => {
      await pruneJson(base, { before: '2027-02-01T00:00:00Z', dryRun: true });
      await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
      await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    });
  } finally {
    Object.assign(console, originals);
  }
  assert.deepEqual(logged, []);
});

// ---- the list of pruned bookings is capped

test('at most 100 bookings are listed, and bookingsTruncated says when there are more', async () => {
  assert.equal(MAX_PRUNE_LISTED, 100);
  const storage = memoryStorage();
  const { store } = makeStore({ storage });
  const made = [];
  for (let index = 0; index < 101; index += 1) {
    // One booking per hour in January, created in reverse order so that list order is not creation order.
    const start = Date.parse('2027-01-01T00:00:00Z') + (100 - index) * 2 * HOUR;
    const booking = store.create({ room: 'Big', title: `n${index}`, start: iso(start), end: iso(start + HOUR) });
    store.cancel(booking.id);
    made.push(booking);
  }
  const expected = ids(store.list({ includeCancelled: true }));
  await withApp(store, async (base) => {
    const preview = await pruneJson(base, { before: '2027-02-01T00:00:00Z', dryRun: true });
    assert.deepEqual([preview.matched, preview.pruned, preview.bookings.length, preview.bookingsTruncated], [101, 101, 100, true]);
    assert.deepEqual(ids(preview.bookings), expected.slice(0, 100));

    const real = await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    assert.deepEqual([real.matched, real.pruned, real.bookings.length, real.bookingsTruncated], [101, 101, 100, true]);
    assert.deepEqual(ids(real.bookings), expected.slice(0, 100));
    assert.deepEqual(storage.state.data.bookings, []);
  });

  // Exactly 100 is not truncated.
  const { store: exact } = makeStore();
  for (let index = 0; index < 100; index += 1) {
    const start = Date.parse('2027-01-01T00:00:00Z') + index * 2 * HOUR;
    exact.cancel(exact.create({ room: 'Big', title: `n${index}`, start: iso(start), end: iso(start + HOUR) }).id);
  }
  const result = exact.prune({ before: '2027-02-01T00:00:00Z' });
  assert.deepEqual([result.pruned, result.bookings.length, result.bookingsTruncated], [100, 100, false]);
});

// ---- series, rooms, availability and single reads after pruning

test('a series that lost some occurrences still lists, cancels and counts consistently; a lost series is 404', async () => {
  const { store } = makeStore();
  await withApp(store, async (base) => {
    const created = await (await post(base, '/bookings/recurring', {
      room: 'A', title: 'Series', start: '2027-01-06T19:00:00+09:00', end: '2027-01-06T21:00:00+09:00',
      frequency: 'weekly', count: 4,
    })).json();
    const [first, second, third, fourth] = created.bookings;
    await fetch(`${base}/bookings/${first.id}`, { method: 'DELETE' });
    await fetch(`${base}/bookings/${second.id}`, { method: 'DELETE' });

    // Jan 6 and 13 are cancelled, Jan 20 and 27 are confirmed; only the cancelled ones that ended go.
    const partial = await pruneJson(base, { before: '2027-02-01T00:00:00Z' });
    assert.deepEqual(ids(partial.bookings), [first.id, second.id]);
    assert.deepEqual(
      ids(await getJson(base, `/bookings?seriesId=${created.seriesId}&includeCancelled=true`)),
      [third.id, fourth.id],
    );
    const cancelled = await (await fetch(`${base}/bookings/series/${created.seriesId}?from=2027-01-25T00:00:00Z`, { method: 'DELETE' })).json();
    assert.deepEqual(
      [cancelled.total, cancelled.cancelled, cancelled.alreadyCancelled, cancelled.kept],
      [2, 1, 0, 1],
    );
    assert.equal(cancelled.total, cancelled.cancelled + cancelled.alreadyCancelled + cancelled.kept);
    const rest = await (await fetch(`${base}/bookings/series/${created.seriesId}`, { method: 'DELETE' })).json();
    assert.deepEqual([rest.total, rest.cancelled, rest.alreadyCancelled, rest.kept], [2, 1, 1, 0]);

    // Now everything of the series is cancelled and old: the whole series goes.
    assert.equal((await pruneJson(base, { before: '2027-02-01T00:00:00Z' })).pruned, 2);
    assert.deepEqual(await getJson(base, `/bookings?seriesId=${created.seriesId}&includeCancelled=true`), []);
    const gone = await fetch(`${base}/bookings/series/${created.seriesId}`, { method: 'DELETE' });
    assert.equal(gone.status, 404);
    assert.deepEqual(await gone.json(), { error: 'series not found' });
  });
});

test('GET /rooms forgets a room with nothing left and takes its name from the oldest booking that is left', async () => {
  const { store, clock } = makeStore();
  const lower = store.create({ ...jan(5), room: 'lab' });
  clock.now += 1000;
  const upper = store.create({ ...jan(6), room: 'LAB' });
  clock.now += 1000;
  const only = store.create({ ...jan(7), room: 'Gone' });
  store.cancel(lower.id);
  store.cancel(only.id);
  await withApp(store, async (base) => {
    assert.deepEqual(await getJson(base, '/rooms?includeCancelled=true'), {
      rooms: [
        { room: 'Gone', confirmed: 0, cancelled: 1 },
        { room: 'lab', confirmed: 1, cancelled: 1 },
      ],
    });
    assert.equal((await pruneJson(base, { before: '2027-02-01T00:00:00Z' })).pruned, 2);
    assert.deepEqual(await getJson(base, '/rooms?includeCancelled=true'), {
      rooms: [{ room: 'LAB', confirmed: 1, cancelled: 0 }],
    });
    assert.deepEqual(await getJson(base, '/rooms'), { rooms: [{ room: 'LAB', confirmed: 1, cancelled: 0 }] });
    assert.ok(store.get(upper.id));
  });
});

test('a pruned booking is 404 for GET /bookings/:id, its .ics, PATCH and DELETE, and leaves lists and availability', async () => {
  const { store } = makeStore();
  const old = store.create(jan(5));
  const stays = store.create(jan(6));
  store.cancel(stays.id);
  const future = store.create({ room: 'A', title: 'future', start: iso(NOW + DAY), end: iso(NOW + DAY + HOUR) });
  await withApp(store, async (base) => {
    assert.equal((await pruneJson(base, { before: endOf(5), scope: 'all' })).pruned, 1);
    for (const [method, route, body] of [
      ['GET', `/bookings/${old.id}`],
      ['GET', `/bookings/${old.id}.ics`],
      ['PATCH', `/bookings/${old.id}`, '{"title":"x"}'],
      ['DELETE', `/bookings/${old.id}`],
    ]) {
      const response = await fetch(`${base}${route}`, { method, body });
      assert.equal(response.status, 404, `${method} ${route}`);
      assert.deepEqual(await response.json(), { error: 'booking not found' });
    }
    assert.equal((await fetch(`${base}/bookings/${stays.id}`)).status, 200);
    assert.deepEqual(ids(await getJson(base, '/bookings?includeCancelled=true')), [stays.id, future.id]);
    const csv = await (await fetch(`${base}/bookings.csv?includeCancelled=true`)).text();
    assert.ok(!csv.includes(old.id));
    // The hour of the pruned confirmed booking is free in the past, and the future booking still blocks.
    const slots = await getJson(base, '/availability?room=A&from=2027-01-05T00:00:00Z&to=2027-01-06T00:00:00Z');
    assert.deepEqual(slots.slots, [{ start: '2027-01-05T00:00:00.000Z', end: '2027-01-06T00:00:00.000Z' }]);
    const blocked = await getJson(base, `/availability?room=A&from=${iso(NOW)}&to=${iso(NOW + 2 * DAY)}`);
    assert.equal(blocked.slots.length, 2);
    // The freed time can be booked again; the conflict check no longer sees the pruned booking.
    assert.equal((await post(base, '/bookings', jan(5))).status, 201);
    assert.equal((await post(base, '/bookings', { ...jan(5), start: iso(NOW + DAY + 1), end: iso(NOW + DAY + HOUR - 1) })).status, 409);
  });
});

// ---- the route

test('only POST /bookings/prune is the endpoint: other methods are 404 JSON and change nothing', async () => {
  const { store } = makeStore();
  const old = store.create(jan(5));
  store.cancel(old.id);
  await withApp(store, async (base) => {
    for (const method of ['GET', 'DELETE', 'PUT', 'HEAD', 'OPTIONS']) {
      const response = await fetch(`${base}/bookings/prune`, { method });
      assert.equal(response.status, 404, method);
    }
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const response = await fetch(`${base}/bookings/prune`, { method, body: method === 'GET' ? undefined : '{"before":"2027-02-01T00:00:00Z"}' });
      assert.equal(response.status, 404, method);
      assert.equal(typeof (await response.json()).error, 'string');
    }
    const patch = await fetch(`${base}/bookings/prune`, { method: 'PATCH', body: '{"title":"x"}' });
    assert.equal(patch.status, 404);
    assert.equal(typeof (await patch.json()).error, 'string');
    for (const route of ['/bookings/prune/', '/bookings/prune/x', '/prune']) {
      assert.equal((await fetch(`${base}${route}`, { method: 'POST', body: '{"before":"2027-02-01T00:00:00Z"}' })).status, 404, route);
    }
    assert.ok(store.get(old.id));
    const ok = await prune(base, { before: '2027-02-01T00:00:00Z' });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'application/json');
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  });
});

test('the booking endpoints still work as before next to prune', async () => {
  const { store } = makeStore();
  await withApp(store, async (base) => {
    const created = await post(base, '/bookings', jan(5));
    assert.equal(created.status, 201);
    const { booking } = await created.json();
    const patched = await fetch(`${base}/bookings/${booking.id}`, { method: 'PATCH', body: '{"title":"new"}' });
    assert.equal(patched.status, 200);
    assert.equal((await fetch(`${base}/bookings/${booking.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await pruneJson(base, { before: '2027-02-01T00:00:00Z' })).pruned, 1);
    assert.equal((await fetch(`${base}/bookings/${booking.id}`)).status, 404);
  });
});
