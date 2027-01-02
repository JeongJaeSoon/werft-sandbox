import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createApp } from '../src/server.js';
import { createFileStorage } from '../src/storage.js';
import { createStore } from '../src/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'series-update-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
const freshDir = () => {
  counter += 1;
  const dir = path.join(root, `case-${counter}`);
  fs.mkdirSync(dir);
  return dir;
};
const freshFile = () => path.join(freshDir(), 'bookings.json');

// Weekly on Wednesday, 19:00-21:00 in Seoul: 10:00-12:00 UTC on 03-24, 03-31, 04-07 and 04-14.
const series = (extra = {}) => ({
  room: 'A',
  title: 'Reading group',
  start: '2027-03-24T19:00:00+09:00',
  end: '2027-03-24T21:00:00+09:00',
  frequency: 'weekly',
  count: 4,
  ...extra,
});
const single = (extra = {}) => ({
  room: 'A',
  title: 'One off',
  start: '2027-05-05T19:00:00+09:00',
  end: '2027-05-05T20:00:00+09:00',
  ...extra,
});
const OCCURRENCES = [
  ['2027-03-24T10:00:00.000Z', '2027-03-24T12:00:00.000Z'],
  ['2027-03-31T10:00:00.000Z', '2027-03-31T12:00:00.000Z'],
  ['2027-04-07T10:00:00.000Z', '2027-04-07T12:00:00.000Z'],
  ['2027-04-14T10:00:00.000Z', '2027-04-14T12:00:00.000Z'],
];

async function startApp({ store = createStore() } = {}) {
  const app = createApp({ store });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  return { base, store, close: () => { app.closeAllConnections(); app.close(); } };
}

async function withApp(options, run) {
  const server = await startApp(options);
  try {
    return await run(server);
  } finally {
    server.close();
  }
}

const post = (base, route, body, key) => fetch(`${base}${route}`, {
  method: 'POST',
  headers: key === undefined ? {} : { 'Idempotency-Key': key },
  body: JSON.stringify(body),
});
const makeSeries = async (base, body = series(), key) => (await post(base, '/bookings/recurring', body, key)).json();
const makeSingle = async (base, body = single()) => (await post(base, '/bookings', body)).json();
const patchSeries = (base, seriesId, body, query = '', headers = {}) => fetch(`${base}/bookings/series/${seriesId}${query}`, {
  method: 'PATCH',
  headers,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const patchBooking = (base, id, body) => fetch(`${base}/bookings/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
const cancelBooking = (base, id) => fetch(`${base}/bookings/${id}`, { method: 'DELETE' });
const listAll = async (base) => (await fetch(`${base}/bookings?includeCancelled=true`)).json();
const rooms = async (base, query = '') => (await (await fetch(`${base}/rooms${query}`)).json()).rooms;

// ---- validation

test('only room and title are accepted; anything else, an empty object and a non-object are 400 and change nothing', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const before = await listAll(base);
    const cases = [
      [{ start: '2027-03-24T20:00:00+09:00' }, 'unknown field: start'],
      [{ end: '2027-03-24T22:00:00+09:00' }, 'unknown field: end'],
      [{ title: 'New', start: '2027-03-24T20:00:00+09:00' }, 'unknown field: start'],
      [{ title: 'New', frequency: 'daily' }, 'unknown field: frequency'],
      [{ title: 'New', seriesId: 'other' }, 'unknown field: seriesId'],
      [{ title: 'New', status: 'cancelled' }, 'unknown field: status'],
      [{}, 'at least one of room, title is required'],
      [[], 'request body must be a JSON object'],
      [[{ title: 'New' }], 'request body must be a JSON object'],
      ['"text"', 'request body must be a JSON object'],
      ['null', 'request body must be a JSON object'],
      ['42', 'request body must be a JSON object'],
      [{ title: '' }, 'title is required'],
      [{ title: '   ' }, 'title is required'],
      [{ title: 7 }, 'title is required'],
      [{ title: null }, 'title is required'],
      [{ room: '' }, 'room is required'],
      [{ room: ['A'] }, 'room is required'],
      [{ title: 'Line\nbreak' }, 'title must not contain control characters'],
      [{ room: 'Tab\there' }, 'room must not contain control characters'],
      [{ title: 'Trailing\n' }, 'title must not contain control characters'],
      [{ title: 'x'.repeat(201) }, 'title must be at most 200 characters'],
      [{ room: 'y'.repeat(201) }, 'room must be at most 200 characters'],
    ];
    for (const [body, error] of cases) {
      const response = await patchSeries(base, created.seriesId, body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.deepEqual(await response.json(), { error }, JSON.stringify(body));
    }
    const invalidJson = await patchSeries(base, created.seriesId, '{"title":');
    assert.equal(invalidJson.status, 400);
    assert.deepEqual(await listAll(base), before);
    // 200 characters are fine.
    const longest = await patchSeries(base, created.seriesId, { title: 'z'.repeat(200) });
    assert.equal(longest.status, 200);
  }));

test('room and title are trimmed and stored as they were last written', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const response = await patchSeries(base, created.seriesId, { room: '  Lab B  ', title: '  Paper club ' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.bookings.every((booking) => booking.room === 'Lab B' && booking.title === 'Paper club'), true);
    const stored = await listAll(base);
    assert.equal(stored.every((booking) => booking.room === 'Lab B' && booking.title === 'Paper club'), true);
  }));

test('a body over the size limit is 413', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const response = await patchSeries(base, created.seriesId, { title: 'x'.repeat(10_001) });
    assert.equal(response.status, 413);
  }));

// ---- the answer

test('changes every confirmed occurrence and answers the counts, the changed bookings and one summary mail', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const other = await makeSeries(base, series({ room: 'B', title: 'Other series', start: '2027-06-02T19:00:00+09:00', end: '2027-06-02T20:00:00+09:00', count: 2 }));
    const one = (await makeSingle(base)).booking;
    const before = await listAll(base);

    const response = await patchSeries(base, created.seriesId, { room: 'Lab', title: 'Paper club' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.deepEqual(Object.keys(body), ['seriesId', 'total', 'updated', 'unchanged', 'alreadyCancelled', 'kept', 'bookings', 'mail']);
    assert.equal(body.seriesId, created.seriesId);
    assert.equal(body.total, 4);
    assert.equal(body.updated, 4);
    assert.equal(body.unchanged, 0);
    assert.equal(body.alreadyCancelled, 0);
    assert.equal(body.kept, 0);
    assert.equal(body.total, body.updated + body.unchanged + body.alreadyCancelled + body.kept);

    // The changed bookings are in list order; only room and title differ from before.
    assert.deepEqual(body.bookings.map((booking) => [booking.start, booking.end]), OCCURRENCES);
    assert.deepEqual(body.bookings.map((booking) => booking.id), created.bookings.map((booking) => booking.id));
    created.bookings.forEach((old, index) => {
      assert.deepEqual(body.bookings[index], { ...old, room: 'Lab', title: 'Paper club' });
      assert.equal(body.bookings[index].seriesId, created.seriesId);
      assert.equal(body.bookings[index].createdAt, old.createdAt);
      assert.equal(body.bookings[index].status, 'confirmed');
    });

    // One summary mail, built like the one of the recurring request.
    assert.equal(body.mail.from, 'meetups@example.com');
    assert.equal(body.mail.subject, '[Study meetup] Paper club: 4 sessions from 2027-03-24 to 2027-04-14 confirmed');
    assert.match(body.mail.text, /^Room Lab \(Asia\/Seoul\)\n1\. 2027-03-24 19:00-21:00\n/);
    assert.equal(body.mail.text.split('\n').length, 5);

    // The store agrees; other bookings and the other series are untouched.
    const after = await listAll(base);
    const changedIds = new Set(created.bookings.map((booking) => booking.id));
    assert.deepEqual(after.filter((booking) => !changedIds.has(booking.id)), before.filter((booking) => !changedIds.has(booking.id)));
    assert.deepEqual(after.filter((booking) => changedIds.has(booking.id)), body.bookings);
    assert.equal(after.find((booking) => booking.id === one.id).title, 'One off');
    assert.equal(after.filter((booking) => booking.seriesId === other.seriesId).every((booking) => booking.room === 'B'), true);
    const listed = await (await fetch(`${base}/bookings?seriesId=${created.seriesId}`)).json();
    assert.deepEqual(listed, body.bookings);
  }));

test('a title-only change leaves rooms and times alone and needs no conflict check', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    // A booking of another room that a room change would not touch; even a room clash elsewhere is no issue.
    const response = await patchSeries(base, created.seriesId, { title: 'Renamed' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.updated, 4);
    assert.deepEqual(body.bookings.map((booking) => booking.room), ['A', 'A', 'A', 'A']);
    assert.match(body.mail.subject, /^\[Study meetup\] Renamed: 4 sessions/);
    assert.deepEqual(await rooms(base), [{ room: 'A', confirmed: 4, cancelled: 0 }]);
  }));

// ---- which occurrences

test('from keeps occurrences that end at or before it; a running occurrence is changed', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    // The second occurrence runs from 10:00 to 12:00 UTC on 03-31: 11:00 is in the middle of it.
    const running = await patchSeries(base, created.seriesId, { title: 'From the middle' }, '?from=2027-03-31T11:00:00Z');
    assert.equal(running.status, 200);
    const body = await running.json();
    assert.equal(body.total, 4);
    assert.equal(body.updated, 3);
    assert.equal(body.kept, 1);
    assert.equal(body.total, body.updated + body.unchanged + body.alreadyCancelled + body.kept);
    assert.deepEqual(body.bookings.map((booking) => booking.id), created.bookings.slice(1).map((booking) => booking.id));
    assert.match(body.mail.subject, /^\[Study meetup\] From the middle: 3 sessions from 2027-03-31 to 2027-04-14 confirmed/);
    const first = await (await fetch(`${base}/bookings/${created.bookings[0].id}`)).json();
    assert.equal(first.title, 'Reading group');

    // end === from is kept (half-open, like the from filter of the list and DELETE); one millisecond earlier it is changed.
    const edge = await patchSeries(base, created.seriesId, { title: 'Edge' }, '?from=2027-04-07T12:00:00Z');
    const edgeBody = await edge.json();
    assert.equal(edgeBody.updated, 1);
    assert.equal(edgeBody.kept, 3);
    assert.deepEqual(edgeBody.bookings.map((booking) => booking.id), [created.bookings[3].id]);
    const before = await patchSeries(base, created.seriesId, { title: 'Edge 2' }, '?from=2027-04-07T11:59:59.999Z');
    assert.equal((await before.json()).updated, 2);

    // from also filters the same occurrences that GET /bookings?from=... shows.
    const listed = await (await fetch(`${base}/bookings?seriesId=${created.seriesId}&from=2027-04-07T11:59:59.999Z`)).json();
    assert.deepEqual(listed.map((booking) => booking.title), ['Edge 2', 'Edge 2']);
  }));

test('from after the whole series is 200 with nothing changed, saved or mailed', async () => {
  const file = freshFile();
  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    const created = await makeSeries(base);
    const fileBefore = fs.readFileSync(file, 'utf8');
    const response = await patchSeries(base, created.seriesId, { title: 'Too late' }, '?from=2030-01-01T00:00:00Z');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      seriesId: created.seriesId, total: 4, updated: 0, unchanged: 0, alreadyCancelled: 0, kept: 4, bookings: [], mail: null,
    });
    assert.equal(fs.readFileSync(file, 'utf8'), fileBefore);
  });
});

test('cancelled occurrences are skipped and counted, and keep their old values', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    await cancelBooking(base, created.bookings[1].id);
    const response = await patchSeries(base, created.seriesId, { room: 'Lab', title: 'New title' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.total, 4);
    assert.equal(body.updated, 3);
    assert.equal(body.alreadyCancelled, 1);
    assert.equal(body.kept, 0);
    assert.equal(body.total, body.updated + body.unchanged + body.alreadyCancelled + body.kept);
    assert.deepEqual(body.bookings.map((booking) => booking.id), [0, 2, 3].map((index) => created.bookings[index].id));
    const cancelled = await (await fetch(`${base}/bookings/${created.bookings[1].id}`)).json();
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.room, 'A');
    assert.equal(cancelled.title, 'Reading group');
    // The mail lists only the changed sessions.
    assert.match(body.mail.subject, /: 3 sessions from 2027-03-24 to 2027-04-14 confirmed$/);

    // Counts add up with every kind of occurrence at once.
    const mixed = await patchSeries(base, created.seriesId, { title: 'Again' }, '?from=2027-04-01T00:00:00Z');
    const mixedBody = await mixed.json();
    assert.deepEqual(
      [mixedBody.total, mixedBody.updated, mixedBody.unchanged, mixedBody.alreadyCancelled, mixedBody.kept],
      [4, 2, 0, 1, 1],
    );
    // A cancelled occurrence stays out of every later change too.
    assert.equal((await (await fetch(`${base}/bookings/${created.bookings[1].id}`)).json()).title, 'Reading group');
  }));

test('a series with only cancelled occurrences is 200 with nothing changed', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    await fetch(`${base}/bookings/series/${created.seriesId}`, { method: 'DELETE' });
    const response = await patchSeries(base, created.seriesId, { room: 'Lab' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      seriesId: created.seriesId, total: 4, updated: 0, unchanged: 0, alreadyCancelled: 4, kept: 0, bookings: [], mail: null,
    });
  }));

test('an occurrence that was moved or renamed on its own is changed like the others', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    await patchBooking(base, created.bookings[2].id, { title: 'Special night', start: '2027-04-07T13:00:00Z', end: '2027-04-07T14:00:00Z' });
    const response = await patchSeries(base, created.seriesId, { title: 'Everyone' });
    const body = await response.json();
    assert.equal(body.updated, 4);
    const moved = body.bookings.find((booking) => booking.id === created.bookings[2].id);
    assert.equal(moved.title, 'Everyone');
    assert.equal(moved.start, '2027-04-07T13:00:00.000Z');
    assert.equal(moved.end, '2027-04-07T14:00:00.000Z');
  }));

// ---- unknown series and the order of the checks

test('an unknown series and a series that lost every occurrence are 404, and a bad body or from is 400 first', async () => {
  const now = Date.parse('2027-06-01T00:00:00Z');
  await withApp({ store: createStore({ now: () => now }) }, async ({ base }) => {
    const created = await makeSeries(base);
    const unknown = await patchSeries(base, 'no-such-series', { title: 'x' });
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { error: 'series not found' });
    // Exact match: no trimming or case change.
    const wrongCase = await patchSeries(base, created.seriesId.toUpperCase(), { title: 'x' });
    assert.equal(wrongCase.status, 404);

    for (const [body, query] of [
      [{}, ''],
      [{ start: 'x' }, ''],
      [[], ''],
      [{ title: '' }, ''],
      [{ title: 'x' }, '?from=nonsense'],
      [{ title: 'x' }, '?from='],
      [{ title: 'x' }, '?from=2027-03-24T10:00:00Z&from=2027-03-25T10:00:00Z'],
      [{ title: 'x' }, '?from=2027-03-24T10:00:00+09:00'],
    ]) {
      const response = await patchSeries(base, 'no-such-series', body, query);
      assert.equal(response.status, 400, `${JSON.stringify(body)} ${query}`);
    }
    // The same bad input is a 400 for a known series, and changes nothing.
    assert.equal((await patchSeries(base, created.seriesId, { title: 'x' }, '?from=nonsense')).status, 400);
    assert.equal((await listAll(base)).every((booking) => booking.title === 'Reading group'), true);

    // Other query parameters are ignored.
    const ignored = await patchSeries(base, created.seriesId, { title: 'Ignored query' }, '?room=Z&to=garbage&includeCancelled=true&x=1');
    assert.equal(ignored.status, 200);
    assert.equal((await ignored.json()).updated, 4);

    // Everything pruned: the series is gone, so 404 (a key would protect it; there is none here).
    const pruned = await post(base, '/bookings/prune', { before: '2027-05-01T00:00:00Z', scope: 'all' });
    assert.equal((await pruned.json()).pruned, 4);
    const gone = await patchSeries(base, created.seriesId, { title: 'x' });
    assert.equal(gone.status, 404);
    assert.deepEqual(await gone.json(), { error: 'series not found' });
  });
});

test('a partly pruned series still counts and changes what is left', async () => {
  const now = Date.parse('2027-04-10T00:00:00Z');
  await withApp({ store: createStore({ now: () => now }) }, async ({ base }) => {
    const created = await makeSeries(base);
    await cancelBooking(base, created.bookings[0].id);
    const pruned = await (await post(base, '/bookings/prune', { before: '2027-03-25T00:00:00Z' })).json();
    assert.equal(pruned.pruned, 1);
    const response = await patchSeries(base, created.seriesId, { title: 'What is left' });
    const body = await response.json();
    assert.deepEqual([body.total, body.updated, body.alreadyCancelled], [3, 3, 0]);
    // The mail and the list order start with the first occurrence that is left.
    assert.match(body.mail.subject, /: 3 sessions from 2027-03-31 to 2027-04-14 confirmed$/);
  });
});

// ---- what counts as a change

test('the same values are unchanged: 200, updated 0, no mail, and nothing is saved', async () => {
  const saves = [];
  const storage = {
    load: () => ({ bookings: [], idempotencyKeys: [] }),
    save: (data) => { saves.push(structuredClone(data)); },
  };
  await withApp({ store: createStore({ storage }) }, async ({ base }) => {
    const created = await makeSeries(base, series(), 'keep-1');
    assert.equal(saves.length, 1);
    for (const body of [{ title: 'Reading group' }, { room: 'A' }, { room: ' A ', title: ' Reading group ' }]) {
      const response = await patchSeries(base, created.seriesId, body);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        seriesId: created.seriesId, total: 4, updated: 0, unchanged: 4, alreadyCancelled: 0, kept: 0, bookings: [], mail: null,
      });
    }
    assert.equal(saves.length, 1, 'no save for a request that changes nothing');
    assert.deepEqual((await listAll(base)).map((booking) => booking.id), created.bookings.map((booking) => booking.id));
  });
});

test('occurrences that already have the new value are unchanged, the others are updated', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    await patchBooking(base, created.bookings[0].id, { title: 'New title' });
    await patchBooking(base, created.bookings[3].id, { title: 'New title' });
    const response = await patchSeries(base, created.seriesId, { title: 'New title' });
    const body = await response.json();
    assert.deepEqual([body.total, body.updated, body.unchanged], [4, 2, 2]);
    assert.deepEqual(body.bookings.map((booking) => booking.id), [created.bookings[1].id, created.bookings[2].id]);
    assert.match(body.mail.subject, /: 2 sessions from 2027-03-31 to 2027-04-07 confirmed$/);
    assert.equal(body.total, body.updated + body.unchanged + body.alreadyCancelled + body.kept);
  }));

test('a change of letter case counts as a change, for room and for title', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const room = await (await patchSeries(base, created.seriesId, { room: 'a' })).json();
    assert.equal(room.updated, 4);
    assert.equal(room.unchanged, 0);
    assert.deepEqual(room.bookings.map((booking) => booking.room), ['a', 'a', 'a', 'a']);
    assert.notEqual(room.mail, null);
    assert.deepEqual(await rooms(base), [{ room: 'a', confirmed: 4, cancelled: 0 }]);

    const title = await (await patchSeries(base, created.seriesId, { title: 'READING GROUP' })).json();
    assert.equal(title.updated, 4);
    assert.notEqual(title.mail, null);
    // Now nothing is new.
    const again = await (await patchSeries(base, created.seriesId, { room: 'a', title: 'READING GROUP' })).json();
    assert.deepEqual([again.updated, again.unchanged, again.mail], [0, 4, null]);
  }));

// ---- conflicts

test('a room change that collides with other bookings is a 409 for the whole series and changes nothing', async () => {
  const file = freshFile();
  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    const created = await makeSeries(base);
    // Lab is booked during the second and the fourth occurrence, and at another time.
    const blockerTwo = (await makeSingle(base, { room: 'Lab', title: 'Taken 2', start: '2027-03-31T11:00:00Z', end: '2027-03-31T13:00:00Z' })).booking;
    const blockerFour = (await makeSingle(base, { room: ' lab ', title: 'Taken 4', start: '2027-04-14T09:00:00Z', end: '2027-04-14T10:00:01Z' })).booking;
    await makeSingle(base, { room: 'Lab', title: 'Elsewhere', start: '2027-04-08T10:00:00Z', end: '2027-04-08T12:00:00Z' });
    const before = await listAll(base);
    const fileBefore = fs.readFileSync(file, 'utf8');

    const response = await patchSeries(base, created.seriesId, { room: 'Lab', title: 'Should not stick' });
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.error, 'the room is already booked at that time');
    assert.deepEqual(body.conflicts, [
      { id: created.bookings[1].id, occurrence: 2, start: OCCURRENCES[1][0], end: OCCURRENCES[1][1] },
      { id: created.bookings[3].id, occurrence: 4, start: OCCURRENCES[3][0], end: OCCURRENCES[3][1] },
    ]);
    // The ids of the other bookings are never shown.
    const text = JSON.stringify(body);
    assert.equal(text.includes(blockerTwo.id) || text.includes(blockerFour.id), false);

    // All or nothing: not even the title changed, and the file was not written.
    assert.deepEqual(await listAll(base), before);
    assert.equal(fs.readFileSync(file, 'utf8'), fileBefore);

    // The same format as the recurring request: message and conflicts.
    const recurring = await post(base, '/bookings/recurring', series({ room: 'Lab', title: 'Compare' }));
    assert.equal(recurring.status, 409);
    const recurringBody = await recurring.json();
    assert.equal(recurringBody.error, body.error);
    assert.deepEqual(Object.keys(recurringBody.conflicts[0]), ['occurrence', 'start', 'end']);
    assert.deepEqual(Object.keys(body.conflicts[0]), ['id', 'occurrence', 'start', 'end']);

    // The title alone is fine: no room change, no conflict check.
    const titleOnly = await patchSeries(base, created.seriesId, { title: 'Stays possible' });
    assert.equal(titleOnly.status, 200);
  });
});

test('half-open intervals, cancelled bookings and other rooms do not block a room change', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    // Touches the first occurrence at its end and the second at its start.
    await makeSingle(base, { room: 'Lab', title: 'Touch', start: '2027-03-24T12:00:00Z', end: '2027-03-31T10:00:00Z' });
    // Overlaps the third occurrence but is cancelled.
    const cancelled = (await makeSingle(base, { room: 'Lab', title: 'Cancelled', start: '2027-04-07T10:00:00Z', end: '2027-04-07T12:00:00Z' })).booking;
    await cancelBooking(base, cancelled.id);
    // Overlaps the fourth occurrence in another room.
    await makeSingle(base, { room: 'Other', title: 'Elsewhere', start: '2027-04-14T10:00:00Z', end: '2027-04-14T12:00:00Z' });
    const response = await patchSeries(base, created.seriesId, { room: 'Lab' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).updated, 4);
  }));

test('a kept occurrence that is already in the new room blocks the change', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    // The first occurrence is moved to room B on its own, at a time that overlaps the second occurrence.
    const moved = await patchBooking(base, created.bookings[0].id, { room: 'B', start: '2027-03-31T10:00:00Z', end: '2027-03-31T11:00:00Z' });
    assert.equal(moved.status, 200);
    const before = await listAll(base);
    // With from = 11:00 UTC on 03-31 the moved occurrence (ends 11:00) is kept and the second one (running) is a target.
    const response = await patchSeries(base, created.seriesId, { room: 'B' }, '?from=2027-03-31T11:00:00Z');
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.deepEqual(body.conflicts, [
      { id: created.bookings[1].id, occurrence: 1, start: OCCURRENCES[1][0], end: OCCURRENCES[1][1] },
    ]);
    assert.deepEqual(await listAll(base), before);

    // A title change for the same targets is no problem.
    assert.equal((await patchSeries(base, created.seriesId, { title: 'Fine' }, '?from=2027-03-31T11:00:00Z')).status, 200);
  }));

test('targets that would overlap each other in the new room are a 409 that names each of them', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    // The second occurrence was moved to room B on its own, at the time of the first one.
    const moved = await patchBooking(base, created.bookings[1].id, { room: 'B', start: OCCURRENCES[0][0], end: OCCURRENCES[0][1] });
    assert.equal(moved.status, 200);
    const before = await listAll(base);

    const response = await patchSeries(base, created.seriesId, { room: 'C' });
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.error, 'the room is already booked at that time');
    assert.equal(body.conflicts.length, 2);
    assert.deepEqual(body.conflicts.map((item) => item.occurrence), [1, 2]);
    assert.deepEqual(
      new Set(body.conflicts.map((item) => item.id)),
      new Set([created.bookings[0].id, created.bookings[1].id]),
    );
    for (const item of body.conflicts) {
      assert.deepEqual([item.start, item.end], OCCURRENCES[0]);
    }
    assert.deepEqual(await listAll(base), before);

    // Different room spellings of the same room collide too; with another name for one of them only the title can change.
    assert.equal((await patchSeries(base, created.seriesId, { room: ' b ' })).status, 409);
    assert.equal((await patchSeries(base, created.seriesId, { title: 'Title only' })).status, 200);
    // Both clashing occurrences end at 12:00 UTC on 03-24, so with that from they are kept and nothing collides.
    const later = await patchSeries(base, created.seriesId, { room: 'C' }, '?from=2027-03-24T12:00:00Z');
    assert.equal(later.status, 200);
    const laterBody = await later.json();
    assert.deepEqual([laterBody.updated, laterBody.kept], [2, 2]);
  }));

test('an occurrence does not collide with its own old place: a series can move to a room written another way', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const response = await patchSeries(base, created.seriesId, { room: ' A ' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).updated, 0);
    const caseOnly = await patchSeries(base, created.seriesId, { room: 'a' });
    assert.equal(caseOnly.status, 200);
    assert.equal((await caseOnly.json()).updated, 4);
  }));

// ---- rooms, availability, exports

test('GET /rooms and GET /availability follow the new room', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    await makeSingle(base);
    assert.deepEqual(await rooms(base), [{ room: 'A', confirmed: 5, cancelled: 0 }]);

    await patchSeries(base, created.seriesId, { room: 'Lab' });
    assert.deepEqual(await rooms(base), [
      { room: 'A', confirmed: 1, cancelled: 0 },
      { room: 'Lab', confirmed: 4, cancelled: 0 },
    ]);
    const range = '&from=2027-03-24T00:00:00Z&to=2027-03-25T00:00:00Z';
    const free = await (await fetch(`${base}/availability?room=A${range}`)).json();
    assert.equal(free.slots.length, 1, 'room A is free on the day of the first occurrence');
    const busy = await (await fetch(`${base}/availability?room=lab${range}`)).json();
    assert.equal(busy.slots.length, 2, 'the new room is busy then');

    // A room with cancelled members only keeps its count in the cancelled column.
    await fetch(`${base}/bookings/series/${created.seriesId}`, { method: 'DELETE' });
    assert.deepEqual(await rooms(base, '?includeCancelled=true'), [
      { room: 'A', confirmed: 1, cancelled: 0 },
      { room: 'Lab', confirmed: 0, cancelled: 4 },
    ]);
  }));

test('the name GET /rooms shows is the one of the earliest-created booking of the room', () =>
  withApp({}, async ({ base }) => {
    await makeSingle(base, { room: 'Lab', title: 'First in Lab', start: '2027-01-05T10:00:00Z', end: '2027-01-05T11:00:00Z' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const created = await makeSeries(base);
    await patchSeries(base, created.seriesId, { room: 'LAB' });
    // The old booking is older, so its spelling stays; the series is counted in the same room.
    assert.deepEqual(await rooms(base), [{ room: 'Lab', confirmed: 5, cancelled: 0 }]);
  }));

test('CSV and calendar downloads show the new values', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base, series({ count: 2 }));
    await patchSeries(base, created.seriesId, { room: 'Lab', title: 'Paper club' });
    const csv = await (await fetch(`${base}/bookings.csv?seriesId=${created.seriesId}`)).text();
    assert.equal(csv.split('\r\n').filter((line) => line.includes(',Lab,Paper club,')).length, 2);
    const ics = await (await fetch(`${base}/bookings.ics?seriesId=${created.seriesId}`)).text();
    assert.equal(ics.includes('SUMMARY:Paper club'), true);
    assert.equal(ics.includes('LOCATION:Lab'), true);
    assert.equal(ics.includes('SEQUENCE'), false);
  }));

// ---- Idempotency-Key

test('the Idempotency-Key header is not read, and a repeated request is a safe no-op', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    // Not even a valid key is looked at.
    const first = await patchSeries(base, created.seriesId, { title: 'Once' }, '', { 'Idempotency-Key': ' '.repeat(3) + 'x'.repeat(300) });
    assert.equal(first.status, 200);
    assert.equal((await first.json()).updated, 4);
    const second = await patchSeries(base, created.seriesId, { title: 'Once' }, '', { 'Idempotency-Key': 'ignored' });
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.deepEqual([secondBody.updated, secondBody.unchanged, secondBody.mail], [0, 4, null]);
    // A key that was used on PATCH is not remembered: a POST with it is a normal first request.
    const post201 = await post(base, '/bookings', single(), 'ignored');
    assert.equal(post201.status, 201);
  }));

test('the stored 201 answer of the recurring request stays as it was, also after a restart', async () => {
  const file = freshFile();
  let created;
  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    created = await makeSeries(base, series(), 'series-key');
    const keysBefore = JSON.parse(fs.readFileSync(file, 'utf8')).idempotencyKeys;
    const response = await patchSeries(base, created.seriesId, { room: 'Lab', title: 'Changed' });
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).idempotencyKeys, keysBefore);

    const replay = await post(base, '/bookings/recurring', series(), 'series-key');
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), created);
    // The replay books nothing and changes nothing: the bookings still have the new values.
    const stored = await listAll(base);
    assert.equal(stored.length, 4);
    assert.equal(stored.every((booking) => booking.room === 'Lab' && booking.title === 'Changed'), true);
  });

  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    const replay = await post(base, '/bookings/recurring', series(), 'series-key');
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), created);
    const stored = await listAll(base);
    assert.equal(stored.length, 4);
    assert.equal(stored.every((booking) => booking.room === 'Lab' && booking.title === 'Changed'), true);
    assert.equal((await post(base, '/bookings/recurring', series({ count: 3 }), 'series-key')).status, 409);
  });
});

test('an occurrence of a live key record can be changed, and prune still protects it', async () => {
  const now = Date.parse('2027-06-01T00:00:00Z');
  await withApp({ store: createStore({ now: () => now }) }, async ({ base }) => {
    const keyed = await makeSeries(base, series(), 'keyed');
    await patchSeries(base, keyed.seriesId, { title: 'Renamed' });
    const plain = await makeSeries(base, series({ start: '2027-03-25T19:00:00+09:00', end: '2027-03-25T21:00:00+09:00', room: 'B' }));
    await patchSeries(base, plain.seriesId, { title: 'Renamed too' });
    const pruned = await (await post(base, '/bookings/prune', { before: '2027-05-01T00:00:00Z', scope: 'all' })).json();
    assert.deepEqual([pruned.matched, pruned.protected, pruned.pruned], [8, 4, 4]);
    assert.equal((await patchSeries(base, keyed.seriesId, { title: 'Still there' })).status, 200);
    assert.equal((await patchSeries(base, plain.seriesId, { title: 'Gone' })).status, 404);
  });
});

test('expired key records are dropped by a real change and left alone by one that changes nothing', async () => {
  const file = freshFile();
  const clock = { now: Date.parse('2027-03-01T00:00:00Z') };
  await withApp({ store: createStore({ dataFile: file, now: () => clock.now }) }, async ({ base }) => {
    const created = await makeSeries(base, series(), 'old-key');
    clock.now += 2 * 24 * 60 * 60 * 1000;
    const fileBefore = fs.readFileSync(file, 'utf8');
    const noop = await patchSeries(base, created.seriesId, { title: 'Reading group' });
    assert.equal((await noop.json()).updated, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), fileBefore);
    assert.equal(JSON.parse(fileBefore).idempotencyKeys.length, 1);

    const real = await patchSeries(base, created.seriesId, { title: 'Changed' });
    assert.equal((await real.json()).updated, 4);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).idempotencyKeys, []);
  });
});

// ---- saving

// A file system whose steps can be made to fail.
function failing(step) {
  return {
    ...fs,
    [step]: (...args) => {
      if (failing.armed) throw Object.assign(new Error(`disk trouble in ${step}`), { code: 'EIO' });
      return fs[step](...args);
    },
  };
}

test('a failed save answers 500 and undoes every occurrence and the keys, in memory and in the file', async (t) => {
  for (const step of ['openSync', 'writeFileSync', 'fsyncSync', 'renameSync']) {
    await t.test(step, async () => {
      const dir = freshDir();
      const file = path.join(dir, 'bookings.json');
      failing.armed = false;
      const store = createStore({ storage: createFileStorage(file, { fs: failing(step) }) });
      await withApp({ store }, async ({ base }) => {
        const created = await makeSeries(base, series(), 'key-1');
        await makeSingle(base);
        const before = store.list({ includeCancelled: true });
        const fileBefore = fs.readFileSync(file, 'utf8');
        const logged = [];
        const originalError = console.error;
        console.error = (...args) => logged.push(args);
        try {
          failing.armed = true;
          const response = await patchSeries(base, created.seriesId, { room: 'Lab', title: 'Lost' });
          failing.armed = false;
          assert.equal(response.status, 500);
          assert.deepEqual(await response.json(), { error: 'internal error' });
        } finally {
          failing.armed = false;
          console.error = originalError;
        }
        assert.equal(logged.length, 1);
        assert.deepEqual(store.list({ includeCancelled: true }), before);
        assert.equal(fs.readFileSync(file, 'utf8'), fileBefore);
        assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
        // The key still replays the first answer, and nothing is half changed: the same request now works.
        const replay = await post(base, '/bookings/recurring', series(), 'key-1');
        assert.deepEqual(await replay.json(), created);
        const retry = await patchSeries(base, created.seriesId, { room: 'Lab', title: 'Lost' });
        assert.equal(retry.status, 200);
        assert.equal((await retry.json()).updated, 4);
      });
    });
  }
});

test('the change is saved in one write and is found again after a restart', async () => {
  const file = freshFile();
  const writes = [];
  const realStorage = createFileStorage(file);
  const storage = { load: realStorage.load, save: (data) => { writes.push(data); realStorage.save(data); } };
  let body;
  await withApp({ store: createStore({ storage }) }, async ({ base }) => {
    const created = await makeSeries(base);
    await cancelBooking(base, created.bookings[3].id);
    const count = writes.length;
    body = await (await patchSeries(base, created.seriesId, { room: 'Lab', title: 'Saved' })).json();
    assert.equal(writes.length, count + 1, 'one save for the whole series');
    assert.equal(writes.at(-1).bookings.filter((booking) => booking.title === 'Saved').length, 3);
  });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.version, 1);
  assert.equal(saved.bookings.every((booking) => booking.seriesId === body.seriesId), true);

  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    const stored = await listAll(base);
    assert.deepEqual(stored.filter((booking) => booking.status === 'confirmed'), body.bookings);
    assert.deepEqual(stored.filter((booking) => booking.status === 'cancelled').map((booking) => [booking.room, booking.title]), [['A', 'Reading group']]);
    // Still one series that can be changed again.
    const again = await (await patchSeries(base, body.seriesId, { title: 'After restart' })).json();
    assert.deepEqual([again.total, again.updated, again.alreadyCancelled], [4, 3, 1]);
  });
});

test('without a DATA_FILE the change works on memory only', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    assert.equal((await patchSeries(base, created.seriesId, { title: 'Memory' })).status, 200);
  }));

// ---- HTTP details

test('the series id is percent-decoded once: %2F stays inside it, a bad escape is 400', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const slash = await patchSeries(base, 'a%2Fb', { title: 'x' });
    assert.equal(slash.status, 404);
    assert.deepEqual(await slash.json(), { error: 'series not found' });
    // An escaped id is the same series.
    const escaped = created.seriesId.replace(/^(.)/, (first) => `%${first.charCodeAt(0).toString(16)}`);
    const viaEscape = await patchSeries(base, escaped, { title: 'Escaped' });
    assert.equal(viaEscape.status, 200);
    assert.equal((await viaEscape.json()).updated, 4);
    for (const bad of ['%', '%E0%A4%A', '%zz']) {
      const response = await patchSeries(base, bad, { title: 'x' });
      assert.equal(response.status, 400, bad);
      assert.deepEqual(await response.json(), { error: 'invalid request URL' });
    }
  }));

test('the offset of from must be written %2B, like on the other endpoints', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const response = await patchSeries(base, created.seriesId, { title: 'Offset' }, '?from=2027-03-31T20:00:00%2B09:00');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).updated, 3);
  }));

test('a booking id is not a series id, and a series id is not a booking id', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const asSeries = await patchSeries(base, created.bookings[0].id, { title: 'x' });
    assert.equal(asSeries.status, 404);
    assert.deepEqual(await asSeries.json(), { error: 'series not found' });
    const asBooking = await patchBooking(base, created.seriesId, { title: 'x' });
    assert.equal(asBooking.status, 404);
    assert.deepEqual(await asBooking.json(), { error: 'booking not found' });
    // A booking without a series is never found by a series id.
    const one = (await makeSingle(base)).booking;
    assert.equal((await patchSeries(base, one.id, { title: 'x' })).status, 404);
  }));

test('the booking endpoints still work as before next to it', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    await patchSeries(base, created.seriesId, { title: 'Series change' });
    const single = await patchBooking(base, created.bookings[0].id, { title: 'Own change' });
    assert.equal(single.status, 200);
    const body = await single.json();
    assert.equal(body.booking.title, 'Own change');
    assert.equal(body.booking.seriesId, created.seriesId);
    assert.notEqual(body.mail, null);
    const cancelled = await fetch(`${base}/bookings/series/${created.seriesId}`, { method: 'DELETE' });
    assert.equal((await cancelled.json()).cancelled, 4);
  }));
