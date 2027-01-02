import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createApp } from '../src/server.js';
import { createFileStorage } from '../src/storage.js';
import { createStore } from '../src/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recurring-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
const freshDir = () => {
  counter += 1;
  const dir = path.join(root, `case-${counter}`);
  fs.mkdirSync(dir);
  return dir;
};
const freshFile = () => path.join(freshDir(), 'bookings.json');
const leftovers = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A weekly Wednesday series in room A, 19:00-21:00 in Seoul, starting 2027-03-24.
const series = (extra = {}) => ({
  room: 'A',
  title: 'Reading group',
  start: '2027-03-24T19:00:00+09:00',
  end: '2027-03-24T21:00:00+09:00',
  frequency: 'weekly',
  count: 3,
  ...extra,
});

const single = (start, end, extra = {}) => ({ room: 'A', title: 'Other', start, end, ...extra });

async function startApp({ store = createStore(), timeZone } = {}) {
  const app = createApp({ store, timeZone });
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

const postJson = (base, route, body, key) => fetch(`${base}${route}`, {
  method: 'POST',
  headers: key === undefined ? {} : { 'Idempotency-Key': key },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const recurring = (base, body, key) => postJson(base, '/bookings/recurring', body, key);
const listAll = async (base) => (await fetch(`${base}/bookings?includeCancelled=true`)).json();

test('creates all occurrences with one series id and answers 201 with one summary mail', () =>
  withApp({}, async ({ base }) => {
    const response = await recurring(base, series());
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('content-type'), 'application/json');
    const body = await response.json();
    assert.deepEqual(Object.keys(body), ['seriesId', 'bookings', 'mail']);
    assert.match(body.seriesId, UUID);
    assert.equal(body.bookings.length, 3);
    assert.deepEqual(body.bookings.map((booking) => booking.start), [
      '2027-03-24T10:00:00.000Z',
      '2027-03-31T10:00:00.000Z',
      '2027-04-07T10:00:00.000Z',
    ]);
    assert.deepEqual(body.bookings.map((booking) => booking.end), [
      '2027-03-24T12:00:00.000Z',
      '2027-03-31T12:00:00.000Z',
      '2027-04-07T12:00:00.000Z',
    ]);
    for (const booking of body.bookings) {
      assert.match(booking.id, UUID);
      assert.equal(booking.seriesId, body.seriesId);
      assert.equal(booking.status, 'confirmed');
      assert.equal(booking.room, 'A');
      assert.equal(booking.title, 'Reading group');
    }
    assert.equal(new Set(body.bookings.map((booking) => booking.id)).size, 3);
    assert.deepEqual(body.mail, {
      from: 'meetups@example.com',
      subject: '[Study meetup] Reading group: 3 sessions from 2027-03-24 to 2027-04-07 confirmed',
      text: 'Room A (Asia/Seoul)\n1. 2027-03-24 19:00-21:00\n2. 2027-03-31 19:00-21:00\n3. 2027-04-07 19:00-21:00',
    });

    const listed = await (await fetch(`${base}/bookings`)).json();
    assert.deepEqual(listed, body.bookings);
    const one = await (await fetch(`${base}/bookings/${body.bookings[1].id}`)).json();
    assert.deepEqual(one, body.bookings[1]);
  }));

test('a booking made with POST /bookings has no seriesId at all', () =>
  withApp({}, async ({ base }) => {
    const response = await postJson(base, '/bookings', single('2027-03-10T10:00:00+09:00', '2027-03-10T11:00:00+09:00'));
    const { booking } = await response.json();
    assert.equal('seriesId' in booking, false);
    const file = freshFile();
    const store = createStore({ dataFile: file });
    store.create(single('2027-03-10T10:00:00+09:00', '2027-03-10T11:00:00+09:00'));
    assert.equal('seriesId' in JSON.parse(fs.readFileSync(file, 'utf8')).bookings[0], false);
  }));

test('count is an integer from 1 to 52: 1 and 52 work, 0, 53 and non-integers are 400', () =>
  withApp({}, async ({ base }) => {
    for (const count of [0, 53, -1, 1.5, '3', null, true, [3], 1e9]) {
      const response = await recurring(base, series({ count }));
      assert.equal(response.status, 400, `count ${JSON.stringify(count)}`);
      assert.deepEqual(await response.json(), { error: 'count must be an integer from 1 to 52' });
    }
    let response = await recurring(base, series({ count: 1 }));
    assert.equal(response.status, 201);
    assert.equal((await response.json()).bookings.length, 1);
    response = await recurring(base, series({ room: 'B', count: 52 }));
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.bookings.length, 52);
    assert.equal(body.bookings[51].start, '2028-03-15T10:00:00.000Z');
    assert.equal((await listAll(base)).length, 53);
  }));

test('count and frequency are required', () =>
  withApp({}, async ({ base }) => {
    const { count, ...withoutCount } = series();
    const { frequency, ...withoutFrequency } = series();
    for (const [body, message] of [
      [withoutCount, 'count must be an integer from 1 to 52'],
      [withoutFrequency, 'frequency must be one of: daily, weekly, monthly'],
      [series({ frequency: 'yearly' }), 'frequency must be one of: daily, weekly, monthly'],
      [series({ frequency: 'Weekly' }), 'frequency must be one of: daily, weekly, monthly'],
      [series({ frequency: 7 }), 'frequency must be one of: daily, weekly, monthly'],
    ]) {
      const response = await recurring(base, body);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: message });
    }
    assert.deepEqual(await listAll(base), []);
  }));

test('daily works like weekly with a one day step', () =>
  withApp({}, async ({ base }) => {
    const body = await (await recurring(base, series({ frequency: 'daily', count: 3 }))).json();
    assert.deepEqual(body.bookings.map((booking) => booking.start), [
      '2027-03-24T10:00:00.000Z',
      '2027-03-25T10:00:00.000Z',
      '2027-03-26T10:00:00.000Z',
    ]);
  }));

test('monthly keeps the day of the month and uses the last day of a shorter month', () =>
  withApp({}, async ({ base }) => {
    const response = await recurring(base, series({
      frequency: 'monthly',
      start: '2027-01-31T19:00:00+09:00',
      end: '2027-01-31T21:00:00+09:00',
      count: 4,
    }));
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(body.bookings.map((booking) => [booking.start, booking.end]), [
      ['2027-01-31T10:00:00.000Z', '2027-01-31T12:00:00.000Z'],
      ['2027-02-28T10:00:00.000Z', '2027-02-28T12:00:00.000Z'],
      ['2027-03-31T10:00:00.000Z', '2027-03-31T12:00:00.000Z'],
      ['2027-04-30T10:00:00.000Z', '2027-04-30T12:00:00.000Z'],
    ]);
    assert.deepEqual(body.mail, {
      from: 'meetups@example.com',
      subject: '[Study meetup] Reading group: 4 sessions from 2027-01-31 to 2027-04-30 confirmed',
      text: 'Room A (Asia/Seoul)\n1. 2027-01-31 19:00-21:00\n2. 2027-02-28 19:00-21:00\n' +
        '3. 2027-03-31 19:00-21:00\n4. 2027-04-30 19:00-21:00',
    });
  }));

test('monthly from 29 February: 28 February in 2029 and back to the 29th in March', () =>
  withApp({}, async ({ base }) => {
    const body = await (await recurring(base, series({
      frequency: 'monthly',
      start: '2028-02-29T19:00:00+09:00',
      end: '2028-02-29T21:00:00+09:00',
      count: 14,
    }))).json();
    assert.equal(body.bookings.length, 14);
    assert.equal(body.bookings[0].start, '2028-02-29T10:00:00.000Z');
    assert.equal(body.bookings[12].start, '2029-02-28T10:00:00.000Z');
    assert.equal(body.bookings[13].start, '2029-03-29T10:00:00.000Z');
  }));

test('monthly across a month boundary: 23:00 to 01:00 keeps crossing midnight on the clamped day', () =>
  withApp({}, async ({ base }) => {
    const body = await (await recurring(base, series({
      frequency: 'monthly',
      start: '2027-01-31T23:00:00+09:00',
      end: '2027-02-01T01:00:00+09:00',
      count: 2,
    }))).json();
    assert.deepEqual(body.bookings.map((booking) => [booking.start, booking.end]), [
      ['2027-01-31T14:00:00.000Z', '2027-01-31T16:00:00.000Z'],
      ['2027-02-28T14:00:00.000Z', '2027-02-28T16:00:00.000Z'],
    ]);
    assert.equal(body.mail.text.split('\n')[2], '2. 2027-02-28 23:00-2027-03-01 01:00');
  }));

test('monthly with a clamped day in a daylight saving gap is a 400 that names the occurrence, and stores nothing', () =>
  withApp({ timeZone: 'Africa/Cairo' }, async ({ base }) => {
    // Cairo skips 00:00 to 00:59 on 2027-04-30, the clamped day of the fourth occurrence.
    const response = await recurring(base, series({
      frequency: 'monthly',
      start: '2027-01-31T00:30:00+02:00',
      end: '2027-01-31T01:30:00+02:00',
      count: 4,
    }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: 'the start of occurrence 4 does not exist in Africa/Cairo (daylight saving time gap)',
    });
    assert.deepEqual(await listAll(base), []);
  }));

test('monthly with a clamped day that happens twice uses the earlier instant (Europe/Berlin, 31 October)', () =>
  withApp({ timeZone: 'Europe/Berlin' }, async ({ base }) => {
    const body = await (await recurring(base, series({
      frequency: 'monthly',
      start: '2027-08-31T02:30:00+02:00',
      end: '2027-08-31T03:30:00+02:00',
      count: 3,
    }))).json();
    assert.deepEqual(body.bookings.map((booking) => [booking.start, booking.end]), [
      ['2027-08-31T00:30:00.000Z', '2027-08-31T01:30:00.000Z'],
      ['2027-09-30T00:30:00.000Z', '2027-09-30T01:30:00.000Z'],
      ['2027-10-31T00:30:00.000Z', '2027-10-31T02:30:00.000Z'],
    ]);
  }));

test('monthly occurrences that overlap after clamping are a 400 and nothing is stored', () =>
  withApp({}, async ({ base }) => {
    // 29 days long: the second occurrence starts on 28 February, before the first one ends on 1 March.
    const response = await recurring(base, series({
      frequency: 'monthly',
      start: '2027-01-31T10:00:00+09:00',
      end: '2027-03-01T10:00:00+09:00',
      count: 2,
    }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'occurrence 2 overlaps occurrence 1' });
    assert.deepEqual(await listAll(base), []);
  }));

test('a monthly series is one Idempotency-Key request: replay is the first answer, other frequencies are a 409', () =>
  withApp({}, async ({ base }) => {
    const monthly = series({
      frequency: 'monthly',
      start: '2027-01-31T19:00:00+09:00',
      end: '2027-01-31T21:00:00+09:00',
      count: 3,
    });
    const first = await (await recurring(base, monthly, 'monthly-key')).json();
    const replay = await recurring(base, monthly, 'monthly-key');
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), first);
    assert.equal((await listAll(base)).length, 3);

    for (const body of [
      { ...monthly, frequency: 'weekly' },
      { ...monthly, frequency: 'daily' },
      { ...monthly, count: 4 },
    ]) {
      const response = await recurring(base, body, 'monthly-key');
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { error: 'Idempotency-Key was already used with a different request.' });
    }
    // The same key cannot be used on POST /bookings either.
    const single = await postJson(base, '/bookings', { room: 'A', title: 'Reading group', start: monthly.start, end: monthly.end }, 'monthly-key');
    assert.equal(single.status, 409);
    assert.equal((await listAll(base)).length, 3);
  }));

test('a monthly series and its key survive a restart, and the replay is the same answer', async () => {
  const file = freshFile();
  const monthly = series({
    frequency: 'monthly',
    start: '2027-01-31T19:00:00+09:00',
    end: '2027-01-31T21:00:00+09:00',
    count: 3,
  });
  let created;
  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    created = await (await recurring(base, monthly, 'monthly-restart')).json();
  });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.version, 1);
  assert.equal(data.idempotencyKeys[0].fingerprint.frequency, 'monthly');
  assert.deepEqual(data.bookings.map((booking) => booking.start), [
    Date.parse('2027-01-31T10:00:00Z'),
    Date.parse('2027-02-28T10:00:00Z'),
    Date.parse('2027-03-31T10:00:00Z'),
  ]);

  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    const replay = await recurring(base, monthly, 'monthly-restart');
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), created);
    assert.equal((await listAll(base)).length, 3);
  });
});

test('refuses unknown fields, bodies that are not objects and invalid values, and stores nothing', () =>
  withApp({}, async ({ base }) => {
    const cases = [
      [series({ interval: 2 }), 'unknown field: interval'],
      [series({ until: '2027-06-01T00:00:00Z' }), 'unknown field: until'],
      [series({ id: 'x' }), 'unknown field: id'],
      [series({ seriesId: 'x' }), 'unknown field: seriesId'],
      [[], 'request body must be a JSON object'],
      [null, 'request body must be a JSON object'],
      ['"text"', 'request body must be a JSON object'],
      [series({ room: ' ' }), 'room is required'],
      [series({ title: 'a\nb' }), 'title must not contain control characters'],
      [series({ start: '2027-03-24T19:00:00' }), 'start must be an ISO 8601 time with an offset'],
      [series({ end: '2027-02-30T21:00:00+09:00' }), 'end must be an ISO 8601 time with an offset'],
      [series({ end: '2027-03-24T19:00:00+09:00' }), 'end must be after start'],
      [series({ end: '2027-03-24T18:00:00+09:00' }), 'end must be after start'],
    ];
    for (const [body, message] of cases) {
      const response = await recurring(base, typeof body === 'string' ? body : JSON.stringify(body));
      assert.equal(response.status, 400, message);
      assert.deepEqual(await response.json(), { error: message });
    }
    const notJson = await recurring(base, '{nope');
    assert.equal(notJson.status, 400);
    assert.deepEqual(await notJson.json(), { error: 'request body must be JSON' });
    assert.deepEqual(await listAll(base), []);
  }));

test('a request body over the size limit is 413', () =>
  withApp({}, async ({ base }) => {
    const response = await recurring(base, series({ title: 'x'.repeat(20_000) }));
    assert.equal(response.status, 413);
  }));

test('a 25 hour booking every day overlaps itself and is a 400, not a 409', () =>
  withApp({}, async ({ base }) => {
    const response = await recurring(base, series({
      frequency: 'daily',
      end: '2027-03-25T20:00:00+09:00', // 25 hours
    }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'occurrence 2 overlaps occurrence 1' });
    // 24 hours exactly touches and is fine; a 25 hour booking every week is fine too.
    assert.equal((await recurring(base, series({ frequency: 'daily', end: '2027-03-25T19:00:00+09:00' }))).status, 201);
    assert.equal((await recurring(base, series({ room: 'B', end: '2027-03-25T20:00:00+09:00' }))).status, 201);
    assert.equal((await listAll(base)).length, 6);
  }));

test('a booking that crosses midnight moves its start date and its end date together', () =>
  withApp({}, async ({ base }) => {
    const body = await (await recurring(base, series({
      start: '2027-03-24T23:00:00+09:00',
      end: '2027-03-25T01:00:00+09:00',
    }))).json();
    assert.deepEqual(body.bookings.map((booking) => [booking.start, booking.end]), [
      ['2027-03-24T14:00:00.000Z', '2027-03-24T16:00:00.000Z'],
      ['2027-03-31T14:00:00.000Z', '2027-03-31T16:00:00.000Z'],
      ['2027-04-07T14:00:00.000Z', '2027-04-07T16:00:00.000Z'],
    ]);
    assert.equal(body.mail.text.split('\n')[1], '1. 2027-03-24 23:00-2027-03-25 01:00');
  }));

test('TIMEZONE decides the wall clock: Europe/Berlin keeps 19:00 across the start of summer time', () =>
  withApp({ timeZone: 'Europe/Berlin' }, async ({ base }) => {
    const response = await recurring(base, series({
      start: '2027-03-26T19:00:00+01:00',
      end: '2027-03-26T21:00:00+01:00',
      frequency: 'daily',
      count: 4,
    }));
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(body.bookings.map((booking) => booking.start), [
      '2027-03-26T18:00:00.000Z',
      '2027-03-27T18:00:00.000Z',
      '2027-03-28T17:00:00.000Z',
      '2027-03-29T17:00:00.000Z',
    ]);
    assert.equal(
      body.mail.text,
      'Room A (Europe/Berlin)\n1. 2027-03-26 19:00-21:00\n2. 2027-03-27 19:00-21:00\n' +
      '3. 2027-03-28 19:00-21:00\n4. 2027-03-29 19:00-21:00',
    );
  }));

test('TIMEZONE America/New_York: a local time that happens twice uses the earlier one', () =>
  withApp({ timeZone: 'America/New_York' }, async ({ base }) => {
    const body = await (await recurring(base, series({
      start: '2027-11-06T01:30:00-04:00',
      end: '2027-11-06T02:30:00-04:00',
      frequency: 'daily',
      count: 2,
    }))).json();
    assert.deepEqual(body.bookings.map((booking) => [booking.start, booking.end]), [
      ['2027-11-06T05:30:00.000Z', '2027-11-06T06:30:00.000Z'],
      ['2027-11-07T05:30:00.000Z', '2027-11-07T07:30:00.000Z'],
    ]);
  }));

test('a local time that does not exist is a 400 that names the occurrence, and nothing is stored', () =>
  withApp({ timeZone: 'America/New_York' }, async ({ base }) => {
    // 02:30 does not exist in New York on 2027-03-14.
    const response = await recurring(base, series({
      start: '2027-03-13T02:30:00-05:00',
      end: '2027-03-13T03:30:00-05:00',
      frequency: 'daily',
      count: 3,
    }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: 'the start of occurrence 2 does not exist in America/New_York (daylight saving time gap)',
    });
    assert.deepEqual(await listAll(base), []);
  }));

test('409 lists every occurrence that collides, without the ids of the other bookings, and stores nothing', () =>
  withApp({}, async ({ base }) => {
    // Occurrences: 2027-03-24, 03-31, 04-07, 04-14 (19:00-21:00 in Seoul).
    const blockers = [];
    for (const [start, end] of [
      ['2027-03-31T20:00:00+09:00', '2027-03-31T22:00:00+09:00'], // overlaps occurrence 2
      ['2027-04-14T18:00:00+09:00', '2027-04-14T19:30:00+09:00'], // overlaps occurrence 4
      ['2027-04-07T21:00:00+09:00', '2027-04-07T22:00:00+09:00'], // only touches occurrence 3
    ]) {
      const response = await postJson(base, '/bookings', single(start, end, { room: ' a ' }));
      assert.equal(response.status, 201);
      blockers.push((await response.json()).booking);
    }
    const before = await listAll(base);
    const response = await recurring(base, series({ count: 4 }));
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.deepEqual(body, {
      error: 'the room is already booked at that time',
      conflicts: [
        { occurrence: 2, start: '2027-03-31T10:00:00.000Z', end: '2027-03-31T12:00:00.000Z' },
        { occurrence: 4, start: '2027-04-14T10:00:00.000Z', end: '2027-04-14T12:00:00.000Z' },
      ],
    });
    for (const blocker of blockers) assert.equal(JSON.stringify(body).includes(blocker.id), false);
    assert.deepEqual(await listAll(base), before);
  }));

test('cancelled bookings and other rooms do not conflict; a cancelled series member frees its slot', () =>
  withApp({}, async ({ base }) => {
    const other = await (await postJson(base, '/bookings', single('2027-03-31T19:00:00+09:00', '2027-03-31T21:00:00+09:00', { room: 'B' }))).json();
    const cancelled = await (await postJson(base, '/bookings', single('2027-04-07T19:00:00+09:00', '2027-04-07T21:00:00+09:00'))).json();
    await fetch(`${base}/bookings/${cancelled.booking.id}`, { method: 'DELETE' });
    assert.equal(other.booking.room, 'B');
    const first = await recurring(base, series());
    assert.equal(first.status, 201);
    const created = await first.json();
    assert.equal((await recurring(base, series())).status, 409);
    assert.equal((await fetch(`${base}/bookings/${created.bookings[1].id}`, { method: 'DELETE' })).status, 200);
    const conflicts = (await (await recurring(base, series())).json()).conflicts;
    assert.deepEqual(conflicts.map((conflict) => conflict.occurrence), [1, 3]);
  }));

test('409 for a conflict keeps the same message as POST /bookings', () =>
  withApp({}, async ({ base }) => {
    await postJson(base, '/bookings', single('2027-03-24T19:00:00+09:00', '2027-03-24T21:00:00+09:00'));
    const single409 = await postJson(base, '/bookings', single('2027-03-24T19:00:00+09:00', '2027-03-24T21:00:00+09:00'));
    const series409 = await recurring(base, series({ count: 1 }));
    assert.equal(single409.status, 409);
    assert.equal(series409.status, 409);
    assert.equal((await series409.json()).error, (await single409.json()).error);
  }));

test('one occurrence can be changed or cancelled on its own and keeps its seriesId', () =>
  withApp({}, async ({ base }) => {
    const body = await (await recurring(base, series())).json();
    const [first, second, third] = body.bookings;
    const patched = await fetch(`${base}/bookings/${first.id}`, { method: 'PATCH', body: JSON.stringify({ title: 'Moved' }) });
    assert.equal(patched.status, 200);
    assert.equal((await patched.json()).booking.seriesId, body.seriesId);
    const cancelled = await fetch(`${base}/bookings/${second.id}`, { method: 'DELETE' });
    assert.equal((await cancelled.json()).seriesId, body.seriesId);
    const listed = await (await fetch(`${base}/bookings`)).json();
    assert.deepEqual(listed.map((booking) => booking.id), [first.id, third.id]);
    assert.equal(listed[0].title, 'Moved');
    assert.equal(listed[1].title, 'Reading group');
  }));

test('the other exports are unchanged: CSV columns stay the same', () =>
  withApp({}, async ({ base }) => {
    await recurring(base, series({ count: 1 }));
    const csv = await (await fetch(`${base}/bookings.csv`)).text();
    assert.equal(csv.split(/\r?\n/)[0], 'id,room,title,start,end,status,createdAt');
    assert.equal(csv.includes('seriesId'), false);
    const ics = await (await fetch(`${base}/bookings.ics`)).text();
    assert.equal(ics.includes('seriesId'), false);
  }));

test('only POST is routed on /bookings/recurring; it is not read as a booking id', () =>
  withApp({}, async ({ base }) => {
    for (const method of ['GET', 'PATCH', 'DELETE']) {
      const response = await fetch(`${base}/bookings/recurring`, { method, body: method === 'GET' ? undefined : '{}' });
      assert.equal(response.status, 404, method);
      assert.deepEqual(await response.json(), { error: 'booking not found' });
    }
    const put = await fetch(`${base}/bookings/recurring`, { method: 'PUT', body: '{}' });
    assert.equal(put.status, 404);
    assert.deepEqual(await put.json(), { error: 'not found' });
    const ics = await fetch(`${base}/bookings/recurring.ics`);
    assert.equal(ics.status, 404);
  }));

// ---- atomicity and saving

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

test('a failed save answers 500, keeps no occurrence and no key, and leaves the file as it was', async (t) => {
  for (const step of ['openSync', 'writeFileSync', 'fsyncSync', 'renameSync']) {
    await t.test(step, async () => {
      const dir = freshDir();
      const file = path.join(dir, 'bookings.json');
      failing.armed = false;
      const store = createStore({ storage: createFileStorage(file, { fs: failing(step) }) });
      store.create(single('2027-03-10T10:00:00+09:00', '2027-03-10T11:00:00+09:00'));
      const before = store.list({ includeCancelled: true });
      const fileBefore = fs.readFileSync(file, 'utf8');
      await withApp({ store }, async ({ base }) => {
        const logged = [];
        const originalError = console.error;
        console.error = (...args) => logged.push(args);
        try {
          failing.armed = true;
          const response = await recurring(base, series({ count: 5 }), 'key-1');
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
        assert.deepEqual(leftovers(dir), []);
        // The key was not remembered, so the same request now works and books all five.
        const retry = await recurring(base, series({ count: 5 }), 'key-1');
        assert.equal(retry.status, 201);
        assert.equal((await retry.json()).bookings.length, 5);
        assert.equal(store.list().length, 6);
      });
    });
  }
});

test('a request that fails after some occurrences could fit leaves no partial series in the file', () =>
  withApp({ store: createStore({ dataFile: freshFile() }) }, async ({ base, store }) => {
    await postJson(base, '/bookings', single('2027-04-14T19:00:00+09:00', '2027-04-14T20:00:00+09:00'));
    const before = store.list({ includeCancelled: true });
    const response = await recurring(base, series({ count: 5 }));
    assert.equal(response.status, 409);
    assert.deepEqual(store.list({ includeCancelled: true }), before);
  }));

test('the occurrences and the key are saved in one file write, and are found again after a restart', async () => {
  const file = freshFile();
  let saves = 0;
  const storage = createFileStorage(file);
  const counting = { load: storage.load, save: (data) => { saves += 1; storage.save(data); } };
  let created;
  await withApp({ store: createStore({ storage: counting }) }, async ({ base }) => {
    const response = await recurring(base, series({ count: 4 }), 'restart-key');
    created = await response.json();
    assert.equal(saves, 1);
  });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.version, 1);
  assert.equal(data.bookings.length, 4);
  assert.deepEqual(new Set(data.bookings.map((booking) => booking.seriesId)), new Set([created.seriesId]));
  assert.equal(data.idempotencyKeys.length, 1);
  assert.equal(data.idempotencyKeys[0].bookingId, created.bookings[0].id);
  assert.deepEqual(data.idempotencyKeys[0].fingerprint, {
    room: 'A',
    title: 'Reading group',
    start: Date.parse('2027-03-24T19:00:00+09:00'),
    end: Date.parse('2027-03-24T21:00:00+09:00'),
    frequency: 'weekly',
    count: 4,
  });

  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    const listed = await (await fetch(`${base}/bookings`)).json();
    assert.deepEqual(listed, created.bookings);
    const replay = await recurring(base, series({ count: 4 }), 'restart-key');
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), created);
    assert.equal((await listAll(base)).length, 4);
  });
});

// ---- data files

const record = (extra = {}) => ({
  id: 'one',
  room: 'A',
  title: 'Reading group',
  start: 1000,
  end: 2000,
  status: 'confirmed',
  createdAt: 500,
  ...extra,
});

const writeData = (bookings, idempotencyKeys) => {
  const file = freshFile();
  fs.writeFileSync(file, JSON.stringify({ version: 1, bookings, ...(idempotencyKeys && { idempotencyKeys }) }));
  return file;
};

test('a version 1 file loads with or without seriesId, and the field is kept as it was', () => {
  const file = writeData([
    record(),
    record({ id: 'two', start: 3000, end: 4000, seriesId: 'series-1' }),
    record({ id: 'three', start: 5000, end: 6000, seriesId: 'series-1' }),
  ]);
  const store = createStore({ dataFile: file });
  const listed = store.list();
  assert.equal('seriesId' in listed[0], false);
  assert.deepEqual(listed.slice(1).map((booking) => booking.seriesId), ['series-1', 'series-1']);
  store.cancel('one'); // any change saves the file again
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.version, 1);
  assert.equal('seriesId' in saved.bookings[0], false);
  assert.equal(saved.bookings[1].seriesId, 'series-1');
});

test('a file without the idempotencyKeys field and without seriesId still loads (files from before)', () => {
  const store = createStore({ dataFile: writeData([record()]) });
  assert.equal(store.list().length, 1);
});

test('an invalid seriesId, or any other unknown field, stops the server at startup', () => {
  for (const [extra, message] of [
    [{ seriesId: '' }, /booking #1: invalid seriesId/],
    [{ seriesId: 5 }, /booking #1: invalid seriesId/],
    [{ seriesId: null }, /booking #1: invalid seriesId/],
    [{ seriesId: 'a\nb' }, /booking #1: invalid seriesId/],
    [{ series: 'x' }, /booking #1: unknown field: series/],
  ]) {
    const file = writeData([record(extra)]);
    const text = fs.readFileSync(file, 'utf8');
    assert.throws(() => createStore({ dataFile: file }), message);
    assert.equal(fs.readFileSync(file, 'utf8'), text, 'the file is left untouched');
  }
});

const seriesKeyRecord = (overrides = {}) => ({
  key: 'k',
  fingerprint: { room: 'A', title: 'Reading group', start: 1000, end: 2000, frequency: 'weekly', count: 2 },
  bookingId: 'one',
  response: { seriesId: 's', bookings: [{ id: 'one' }, { id: 'two' }], mail: {} },
  createdAt: 500,
  ...overrides,
});
const seriesBookings = () => [
  record({ seriesId: 's' }),
  record({ id: 'two', start: 3000, end: 4000, seriesId: 's' }),
];

test('a key record of a recurring request is restored, and anything that does not fit is refused', () => {
  assert.equal(createStore({ dataFile: writeData(seriesBookings(), [seriesKeyRecord()]) }).list().length, 2);
  const bad = [
    [{ bookingId: 'two' }, /invalid response/], // bookingId is the first occurrence
    [{ bookingId: 'missing' }, /bookingId does not match a booking/],
    [{ response: { seriesId: 's', bookings: [{ id: 'one' }], mail: {} } }, /invalid response/], // count 2
    [{ response: { seriesId: 's', bookings: [{ id: 'one' }, { id: 'nope' }], mail: {} } }, /invalid response/],
    [{ response: { seriesId: 's', bookings: 'one', mail: {} } }, /invalid response/],
    [{ response: { booking: { id: 'one' } } }, /invalid response/], // a single answer with a recurring fingerprint
    [{ fingerprint: { room: 'A', title: 'Reading group', start: 1000, end: 2000, frequency: 'yearly', count: 2 } }, /invalid fingerprint/],
    [{ fingerprint: { room: 'A', title: 'Reading group', start: 1000, end: 2000, frequency: 'weekly', count: 53 } }, /invalid fingerprint/],
    [{ fingerprint: { room: 'A', title: 'Reading group', start: 1000, end: 2000, frequency: 'weekly', count: 1.5 } }, /invalid fingerprint/],
    [{ fingerprint: { room: 'A', title: 'Reading group', start: 1000, end: 2000, frequency: 'weekly' } }, /invalid fingerprint/],
    [{ fingerprint: { room: 'A', title: 'Reading group', start: 1000, end: 2000, frequency: 'weekly', count: 2, more: 1 } }, /invalid fingerprint/],
  ];
  for (const [overrides, message] of bad) {
    const file = writeData(seriesBookings(), [seriesKeyRecord(overrides)]);
    assert.throws(() => createStore({ dataFile: file }), message, JSON.stringify(overrides));
  }
  // A single-booking fingerprint with a recurring answer is refused too.
  const file = writeData(seriesBookings(), [seriesKeyRecord({
    fingerprint: { room: 'A', title: 'Reading group', start: 1000, end: 2000 },
  })]);
  assert.throws(() => createStore({ dataFile: file }), /invalid response/);
});

// ---- Idempotency-Key

test('the same key and the same request gets the first answer back, with no new bookings and the same mail', () =>
  withApp({}, async ({ base }) => {
    const first = await recurring(base, series(), 'retry-1');
    assert.equal(first.status, 201);
    const created = await first.json();
    const again = await recurring(base, series(), 'retry-1');
    assert.equal(again.status, 201);
    assert.deepEqual(await again.json(), created);
    assert.equal((await listAll(base)).length, 3);
  }));

test('the same instants written with other offsets are the same request', () =>
  withApp({}, async ({ base }) => {
    const created = await (await recurring(base, series(), 'retry-2')).json();
    const again = await recurring(base, series({
      start: '2027-03-24T10:00:00Z',
      end: '2027-03-24T12:00:00Z',
    }), 'retry-2');
    assert.equal(again.status, 201);
    assert.deepEqual(await again.json(), created);
  }));

test('the same key with another frequency, count, room, title or time is a 409 and books nothing', () =>
  withApp({}, async ({ base }) => {
    await recurring(base, series(), 'retry-3');
    for (const change of [
      { frequency: 'daily' },
      { count: 4 },
      { room: 'B' },
      { title: 'Another' },
      { start: '2027-03-24T18:00:00+09:00' },
      { end: '2027-03-24T22:00:00+09:00' },
    ]) {
      const response = await recurring(base, series(change), 'retry-3');
      assert.equal(response.status, 409, JSON.stringify(change));
      assert.deepEqual(await response.json(), { error: 'Idempotency-Key was already used with a different request.' });
    }
    assert.equal((await listAll(base)).length, 3);
  }));

test('a key used on POST /bookings is a 409 on POST /bookings/recurring, and the other way round', () =>
  withApp({}, async ({ base }) => {
    const oneStart = '2027-03-24T19:00:00+09:00';
    const oneEnd = '2027-03-24T21:00:00+09:00';
    const made = await postJson(base, '/bookings', single(oneStart, oneEnd), 'cross-1');
    assert.equal(made.status, 201);
    const asSeries = await recurring(base, series({ title: 'Other', count: 1 }), 'cross-1');
    assert.equal(asSeries.status, 409);
    assert.deepEqual(await asSeries.json(), { error: 'Idempotency-Key was already used with a different request.' });

    const created = await (await recurring(base, series({ room: 'C', count: 2 }), 'cross-2')).json();
    // The same room, title and times as the first occurrence, sent to POST /bookings with the same key.
    const asSingle = await postJson(base, '/bookings', {
      room: 'C', title: 'Reading group', start: oneStart, end: oneEnd,
    }, 'cross-2');
    assert.equal(asSingle.status, 409);
    assert.deepEqual(await asSingle.json(), { error: 'Idempotency-Key was already used with a different request.' });
    assert.equal(created.bookings.length, 2);
    assert.equal((await listAll(base)).length, 3);
  }));

test('a failed first call is not remembered: 400, 409 and 500 leave the key free', () =>
  withApp({}, async ({ base }) => {
    assert.equal((await recurring(base, series({ count: 0 }), 'free-1')).status, 400);
    const blocker = await postJson(base, '/bookings', single('2027-03-31T19:00:00+09:00', '2027-03-31T21:00:00+09:00'));
    assert.equal(blocker.status, 201);
    assert.equal((await recurring(base, series(), 'free-1')).status, 409);
    await fetch(`${base}/bookings/${(await blocker.json()).booking.id}`, { method: 'DELETE' });
    const ok = await recurring(base, series(), 'free-1');
    assert.equal(ok.status, 201);
    assert.equal((await ok.json()).bookings.length, 3);
  }));

test('a retry gets the first answer even after the bookings were changed or cancelled', () =>
  withApp({}, async ({ base }) => {
    const created = await (await recurring(base, series(), 'later-1')).json();
    await fetch(`${base}/bookings/${created.bookings[0].id}`, { method: 'DELETE' });
    await fetch(`${base}/bookings/${created.bookings[1].id}`, { method: 'PATCH', body: JSON.stringify({ title: 'Changed' }) });
    const again = await recurring(base, series(), 'later-1');
    assert.equal(again.status, 201);
    assert.deepEqual(await again.json(), created);
    assert.equal((await listAll(base)).length, 3);
  }));

test('a retry is answered from the stored answer, also when TIMEZONE is different now', async () => {
  const store = createStore();
  let created;
  await withApp({ store, timeZone: 'Asia/Seoul' }, async ({ base }) => {
    created = await (await recurring(base, series(), 'zone-1')).json();
  });
  await withApp({ store, timeZone: 'Europe/Berlin' }, async ({ base }) => {
    const again = await recurring(base, series(), 'zone-1');
    assert.equal(again.status, 201);
    assert.deepEqual(await again.json(), created);
  });
});

test('Idempotency-Key is checked like on POST /bookings', () =>
  withApp({}, async ({ base }) => {
    for (const key of ['', ' ', 'a'.repeat(256), 'with space']) {
      const response = await recurring(base, series(), key);
      assert.equal(response.status, 400, JSON.stringify(key));
      assert.deepEqual(await response.json(), { error: 'Idempotency-Key must be 1 to 255 visible ASCII characters' });
    }
    assert.equal((await recurring(base, series({ count: 1 }), 'a'.repeat(255))).status, 201);
    assert.equal((await listAll(base)).length, 1);
  }));

test('without the header the same request sent twice is a 409', () =>
  withApp({}, async ({ base }) => {
    assert.equal((await recurring(base, series())).status, 201);
    const second = await recurring(base, series());
    assert.equal(second.status, 409);
    assert.equal((await second.json()).conflicts.length, 3);
  }));

test('the key limit and the expiry also apply to the answers of recurring requests', async () => {
  let time = 1_000_000;
  const store = createStore({ now: () => time, idempotencyTtlMs: 1000, maxIdempotencyKeys: 2 });
  await withApp({ store }, async ({ base }) => {
    await recurring(base, series({ room: 'A', count: 1 }), 'k1');
    time += 1;
    await recurring(base, series({ room: 'B', count: 1 }), 'k2');
    time += 1;
    const originalWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => warnings.push(args);
    try {
      await recurring(base, series({ room: 'C', count: 1 }), 'k3');
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(warnings.length, 1);
    // k1 was dropped, so the same request is a new one and now conflicts with its own first booking.
    assert.equal((await recurring(base, series({ room: 'A', count: 1 }), 'k1')).status, 409);
    // k3 is still remembered.
    assert.equal((await recurring(base, series({ room: 'C', count: 1 }), 'k3')).status, 201);
    time += 5000;
    assert.equal((await recurring(base, series({ room: 'C', count: 1 }), 'k3')).status, 409);
  });
});
