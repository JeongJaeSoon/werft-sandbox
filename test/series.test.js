import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createApp } from '../src/server.js';
import { createFileStorage } from '../src/storage.js';
import { createStore } from '../src/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'series-'));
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
const cancelSeries = (base, seriesId, query = '') =>
  fetch(`${base}/bookings/series/${seriesId}${query}`, { method: 'DELETE' });
const listAll = async (base) => (await fetch(`${base}/bookings?includeCancelled=true`)).json();

// ---- seriesId filter

test('seriesId filters GET /bookings and combines with room, from, to and includeCancelled', () =>
  withApp({}, async ({ base }) => {
    const first = await makeSeries(base);
    const second = await makeSeries(base, series({ room: 'B', count: 2 }));
    await post(base, '/bookings', single());
    await fetch(`${base}/bookings/${first.bookings[0].id}`, { method: 'DELETE' });

    const ids = async (query) => (await (await fetch(`${base}/bookings?${query}`)).json()).map((booking) => booking.id);
    assert.deepEqual(await ids(`seriesId=${first.seriesId}`), first.bookings.slice(1).map((booking) => booking.id));
    assert.deepEqual(await ids(`seriesId=${first.seriesId}&includeCancelled=true`), first.bookings.map((booking) => booking.id));
    assert.deepEqual(await ids(`seriesId=${second.seriesId}`), second.bookings.map((booking) => booking.id));
    assert.deepEqual(await ids(`seriesId=${first.seriesId}&room=b`), []);
    assert.deepEqual(await ids(`seriesId=${second.seriesId}&room=%20b%20`), second.bookings.map((booking) => booking.id));
    assert.deepEqual(
      await ids(`seriesId=${first.seriesId}&includeCancelled=true&from=2027-03-31T12:00:00Z&to=2027-04-07T10:00:01Z`),
      [first.bookings[2].id],
    );
    // Bookings made with POST /bookings are in no series.
    assert.equal((await ids('')).length, 6);
  }));

test('an unknown or differently written seriesId is 200 with an empty list, not 404', () =>
  withApp({}, async ({ base }) => {
    const { seriesId } = await makeSeries(base);
    for (const value of ['nope', seriesId.toUpperCase(), `%20${seriesId}`, `${seriesId}%20`]) {
      const response = await fetch(`${base}/bookings?seriesId=${value}`);
      assert.equal(response.status, 200, value);
      assert.deepEqual(await response.json(), [], value);
    }
  }));

test('an empty, blank or repeated seriesId is 400 on the list, CSV and calendar endpoints', () =>
  withApp({}, async ({ base }) => {
    for (const route of ['/bookings', '/bookings.csv', '/bookings.ics']) {
      for (const [query, message] of [
        ['seriesId=', 'seriesId must not be empty'],
        ['seriesId=%20%20', 'seriesId must not be empty'],
        ['seriesId=a&seriesId=b', 'seriesId may be given only once'],
      ]) {
        const response = await fetch(`${base}${route}?${query}`);
        assert.equal(response.status, 400, `${route}?${query}`);
        assert.equal(response.headers.get('content-type'), 'application/json');
        assert.deepEqual(await response.json(), { error: message });
      }
    }
  }));

test('CSV and calendar downloads take the same seriesId filter; columns and UIDs stay as they were', () =>
  withApp({}, async ({ base }) => {
    const first = await makeSeries(base, series({ count: 2 }));
    await makeSeries(base, series({ room: 'B', count: 3 }));

    const csv = await (await fetch(`${base}/bookings.csv?seriesId=${first.seriesId}`)).text();
    const lines = csv.split('\r\n');
    assert.equal(lines[0], 'id,room,title,start,end,status,createdAt');
    assert.equal(lines.length, 4); // header, two rows and the empty piece after the last CRLF
    assert.deepEqual(lines.slice(1, 3).map((line) => line.split(',')[0]), first.bookings.map((booking) => booking.id));

    const ics = await (await fetch(`${base}/bookings.ics?seriesId=${first.seriesId}`)).text();
    assert.deepEqual(
      ics.split('\r\n').filter((line) => line.startsWith('UID:')),
      first.bookings.map((booking) => `UID:${booking.id}@study-meetup-booking.invalid`),
    );

    const none = await (await fetch(`${base}/bookings.csv?seriesId=nope`)).text();
    assert.equal(none, 'id,room,title,start,end,status,createdAt\r\n');
    const noneIcs = await (await fetch(`${base}/bookings.ics?seriesId=nope`)).text();
    assert.equal(noneIcs.includes('BEGIN:VEVENT'), false);
    assert.equal(noneIcs.includes('BEGIN:VCALENDAR'), true);
  }));

// ---- DELETE /bookings/series/:seriesId

test('cancels every confirmed occurrence and answers the counts and the cancelled bookings, with no mail', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const other = await makeSeries(base, series({ room: 'B', count: 2 }));
    const single1 = await (await post(base, '/bookings', single())).json();

    const response = await cancelSeries(base, created.seriesId);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.deepEqual(Object.keys(body), ['seriesId', 'total', 'cancelled', 'alreadyCancelled', 'kept', 'bookings']);
    assert.equal('mail' in body, false);
    assert.equal(body.seriesId, created.seriesId);
    assert.deepEqual(
      [body.total, body.cancelled, body.alreadyCancelled, body.kept],
      [4, 4, 0, 0],
    );
    assert.deepEqual(
      body.bookings,
      created.bookings.map((booking) => ({ ...booking, status: 'cancelled' })),
    );

    // Other series and single bookings are untouched.
    const all = await listAll(base);
    assert.equal(all.filter((booking) => booking.status === 'confirmed').length, 3);
    assert.deepEqual(
      all.filter((booking) => booking.status === 'confirmed').map((booking) => booking.id).sort(),
      [...other.bookings.map((booking) => booking.id), single1.booking.id].sort(),
    );
    // A cancelled occurrence keeps its seriesId and frees its slot.
    const one = await (await fetch(`${base}/bookings/${created.bookings[0].id}`)).json();
    assert.equal(one.status, 'cancelled');
    assert.equal(one.seriesId, created.seriesId);
    const rebook = await post(base, '/bookings', single({
      start: created.bookings[0].start,
      end: created.bookings[0].end,
    }));
    assert.equal(rebook.status, 201);
  }));

test('bookings are in the standard list order, whatever the order they were created or moved in', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base, series({ count: 3 }));
    // Move the first occurrence behind the last one: the list order follows the times, not creation.
    const moved = await fetch(`${base}/bookings/${created.bookings[0].id}`, {
      method: 'PATCH',
      body: JSON.stringify({ start: '2027-05-05T10:00:00Z', end: '2027-05-05T11:00:00Z' }),
    });
    assert.equal(moved.status, 200);
    const body = await (await cancelSeries(base, created.seriesId)).json();
    const expected = await (await fetch(`${base}/bookings?seriesId=${created.seriesId}&includeCancelled=true`)).json();
    assert.deepEqual(body.bookings.map((booking) => booking.id), expected.map((booking) => booking.id));
    assert.deepEqual(
      body.bookings.map((booking) => booking.id),
      [created.bookings[1].id, created.bookings[2].id, created.bookings[0].id],
    );
  }));

test('from keeps occurrences that end at or before it; a running occurrence is cancelled', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    // 03-24 ends at 12:00Z exactly: touching the edge is kept. 03-31 is running at 11:00Z.
    const preview = await (await fetch(
      `${base}/bookings?seriesId=${created.seriesId}&from=2027-03-31T11:00:00Z`,
    )).json();
    assert.equal(preview.length, 3);
    const body = await (await cancelSeries(base, created.seriesId, '?from=2027-03-31T11:00:00Z')).json();
    assert.deepEqual([body.total, body.cancelled, body.alreadyCancelled, body.kept], [4, 3, 0, 1]);
    // The preview and the cancelled bookings are the same bookings.
    assert.deepEqual(body.bookings.map((booking) => booking.id), preview.map((booking) => booking.id));
    assert.equal(body.bookings[0].start, '2027-03-31T10:00:00.000Z'); // start < from < end

    const edge = await makeSeries(base, series({ room: 'B' }));
    const atEdge = await (await cancelSeries(base, edge.seriesId, '?from=2027-03-24T12:00:00Z')).json();
    assert.deepEqual([atEdge.total, atEdge.cancelled, atEdge.kept], [4, 3, 1]);
    assert.equal(atEdge.bookings[0].id, edge.bookings[1].id);
    const justBefore = await makeSeries(base, series({ room: 'C' }));
    const early = await (await cancelSeries(base, justBefore.seriesId, '?from=2027-03-24T11:59:59Z')).json();
    assert.equal(early.cancelled, 4);
    assert.equal(early.kept, 0);
  }));

test('counts: already cancelled occurrences are never kept, and total is always the sum', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    // Cancel the first occurrence on its own, before `from`.
    await fetch(`${base}/bookings/${created.bookings[0].id}`, { method: 'DELETE' });
    // Occurrence 3 is running at 11:00Z on 04-07; occurrence 2 ended before that.
    const body = await (await cancelSeries(base, created.seriesId, '?from=2027-04-07T11:00:00Z')).json();
    assert.deepEqual([body.total, body.cancelled, body.alreadyCancelled, body.kept], [4, 2, 1, 1]);
    assert.equal(body.total, body.cancelled + body.alreadyCancelled + body.kept);
    assert.deepEqual(body.bookings.map((booking) => booking.id), [created.bookings[2].id, created.bookings[3].id]);
    const states = (await (await fetch(`${base}/bookings?seriesId=${created.seriesId}&includeCancelled=true`)).json())
      .map((booking) => booking.status);
    assert.deepEqual(states, ['cancelled', 'confirmed', 'cancelled', 'cancelled']);

    // Without from, the kept occurrence is cancelled too and the invariant still holds.
    const rest = await (await cancelSeries(base, created.seriesId)).json();
    assert.deepEqual([rest.total, rest.cancelled, rest.alreadyCancelled, rest.kept], [4, 1, 3, 0]);
    assert.deepEqual(rest.bookings.map((booking) => booking.id), [created.bookings[1].id]);
  }));

test('nothing left to cancel is 200 with cancelled 0 and saves nothing; cancelling twice is safe', async () => {
  const file = freshFile();
  let saves = 0;
  const storage = createFileStorage(file);
  const counting = { load: storage.load, save: (data) => { saves += 1; storage.save(data); } };
  await withApp({ store: createStore({ storage: counting }) }, async ({ base }) => {
    const created = await makeSeries(base);
    assert.equal(saves, 1);
    const first = await cancelSeries(base, created.seriesId);
    assert.equal(first.status, 200);
    assert.equal((await first.json()).cancelled, 4);
    assert.equal(saves, 2); // all four occurrences: one save

    const again = await cancelSeries(base, created.seriesId);
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), {
      seriesId: created.seriesId, total: 4, cancelled: 0, alreadyCancelled: 4, kept: 0, bookings: [],
    });
    // A `from` that leaves every occurrence of another series alone also cancels and saves nothing.
    const other = await makeSeries(base, series({ room: 'B' }));
    assert.equal(saves, 3);
    const none = await cancelSeries(base, other.seriesId, '?from=2030-01-01T00:00:00Z');
    assert.equal(none.status, 200);
    assert.deepEqual(await none.json(), {
      seriesId: other.seriesId, total: 4, cancelled: 0, alreadyCancelled: 0, kept: 4, bookings: [],
    });
    assert.equal(saves, 3);
    assert.equal((await listAll(base)).filter((booking) => booking.status === 'confirmed').length, 4);
  });
});

test('an unknown series is 404; a bad from is 400 first, also for an unknown series; other parameters are ignored', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const single1 = await (await post(base, '/bookings', single())).json();

    for (const id of ['nope', created.seriesId.toUpperCase(), created.bookings[0].id, single1.booking.id, '%20']) {
      const response = await cancelSeries(base, id);
      assert.equal(response.status, 404, id);
      assert.deepEqual(await response.json(), { error: 'series not found' });
    }
    for (const [query, message] of [
      ['?from=', 'from must not be empty'],
      ['?from=%20', 'from must not be empty'],
      ['?from=tomorrow', 'from must be an ISO 8601 time with an offset'],
      ['?from=2027-03-24T10:00:00', 'from must be an ISO 8601 time with an offset'],
      ['?from=2027-03-24T10:00:00Z&from=2027-03-25T10:00:00Z', 'from may be given only once'],
    ]) {
      for (const id of [created.seriesId, 'nope']) {
        const response = await cancelSeries(base, id, query);
        assert.equal(response.status, 400, `${id}${query}`);
        assert.deepEqual(await response.json(), { error: message });
      }
    }
    // Nothing was cancelled by the refused requests.
    assert.equal((await listAll(base)).every((booking) => booking.status === 'confirmed'), true);

    const ignored = await cancelSeries(base, created.seriesId, '?room=Z&includeCancelled=true&to=garbage&x=1');
    assert.equal(ignored.status, 200);
    assert.equal((await ignored.json()).cancelled, 4);
  }));

test('only DELETE and PATCH are routed on /bookings/series/:seriesId, and it is not read as a booking id', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base);
    const route = `${base}/bookings/series/${created.seriesId}`;
    for (const method of ['GET', 'POST', 'PUT']) {
      const response = await fetch(route, { method, body: method === 'GET' ? undefined : '{}' });
      assert.equal(response.status, 404, method);
      assert.deepEqual(await response.json(), { error: 'not found' });
    }
    // PATCH is routed (see test/series-update.test.js): an empty body is a 400 about the body, not a 404.
    const patched = await fetch(route, { method: 'PATCH', body: '{}' });
    assert.equal(patched.status, 400);
    assert.deepEqual(await patched.json(), { error: 'at least one of room, title is required' });
    for (const url of [`${route}/`, `${route}/extra`, `${route}.ics`, `${base}/bookings/series/`]) {
      for (const method of ['DELETE', 'PATCH']) {
        const response = await fetch(url, { method, body: method === 'PATCH' ? '{"title":"x"}' : undefined });
        assert.equal(response.status, 404, `${method} ${url}`);
      }
    }
    const ics = await fetch(`${route}.ics`);
    assert.equal(ics.status, 404);
    // The two-segment path is still the booking with the id "series".
    const asId = await fetch(`${base}/bookings/series`, { method: 'DELETE' });
    assert.equal(asId.status, 404);
    assert.deepEqual(await asId.json(), { error: 'booking not found' });
    // Nothing was cancelled by any of these.
    assert.equal((await listAll(base)).every((booking) => booking.status === 'confirmed'), true);
    // Booking routes are unchanged.
    const one = await fetch(`${base}/bookings/${created.bookings[0].id}`, { method: 'DELETE' });
    assert.equal(one.status, 200);
  }));

test('a series can be cancelled after occurrences were moved or cancelled one by one', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base, series({ count: 3 }));
    await fetch(`${base}/bookings/${created.bookings[1].id}`, {
      method: 'PATCH',
      body: JSON.stringify({ room: 'Z' }),
    });
    const body = await (await cancelSeries(base, created.seriesId)).json();
    assert.equal(body.cancelled, 3);
    assert.equal(body.bookings.find((booking) => booking.id === created.bookings[1].id).room, 'Z');
  }));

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
        await post(base, '/bookings', single());
        const before = store.list({ includeCancelled: true });
        const fileBefore = fs.readFileSync(file, 'utf8');
        const logged = [];
        const originalError = console.error;
        console.error = (...args) => logged.push(args);
        try {
          failing.armed = true;
          const response = await cancelSeries(base, created.seriesId);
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
        // Nothing is half cancelled: the same request works now and cancels all four.
        const retry = await cancelSeries(base, created.seriesId);
        assert.equal(retry.status, 200);
        assert.equal((await retry.json()).cancelled, 4);
      });
    });
  }
});

test('the cancelled state is saved in one write and is found again after a restart', async () => {
  const file = freshFile();
  let created;
  let cancelled;
  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    created = await makeSeries(base);
    await post(base, '/bookings', single());
    cancelled = await (await cancelSeries(base, created.seriesId, '?from=2027-04-07T11:00:00Z')).json();
  });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.version, 1);
  assert.deepEqual(
    data.bookings.filter((booking) => booking.seriesId === created.seriesId).map((booking) => booking.status).sort(),
    ['cancelled', 'cancelled', 'confirmed', 'confirmed'],
  );

  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    const listed = await (await fetch(`${base}/bookings?seriesId=${created.seriesId}&includeCancelled=true`)).json();
    assert.deepEqual(listed.map((booking) => booking.status), ['confirmed', 'confirmed', 'cancelled', 'cancelled']);
    assert.deepEqual(
      listed.filter((booking) => booking.status === 'cancelled'),
      cancelled.bookings,
    );
    const again = await (await cancelSeries(base, created.seriesId, '?from=2027-04-07T11:00:00Z')).json();
    assert.deepEqual([again.total, again.cancelled, again.alreadyCancelled, again.kept], [4, 0, 2, 2]);
  });
});

// ---- Idempotency-Key

test('cancelling a series leaves the Idempotency-Key snapshot as it was, also after a restart', async () => {
  const file = freshFile();
  let created;
  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    created = await makeSeries(base, series(), 'series-key');
    const before = JSON.parse(fs.readFileSync(file, 'utf8')).idempotencyKeys;
    await cancelSeries(base, created.seriesId);
    const after = JSON.parse(fs.readFileSync(file, 'utf8')).idempotencyKeys;
    assert.deepEqual(after, before);

    const replay = await post(base, '/bookings/recurring', series(), 'series-key');
    assert.equal(replay.status, 201);
    const replayBody = await replay.json();
    assert.deepEqual(replayBody, created);
    assert.equal(replayBody.bookings.every((booking) => booking.status === 'confirmed'), true);
    // The replay books nothing: every occurrence is still cancelled.
    assert.equal((await listAll(base)).every((booking) => booking.status === 'cancelled'), true);
    assert.equal((await listAll(base)).length, 4);
  });

  // The file with cancelled occurrences and the key record still loads, and the key still replays.
  await withApp({ store: createStore({ dataFile: file }) }, async ({ base }) => {
    const replay = await post(base, '/bookings/recurring', series(), 'series-key');
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), created);
    const current = await (await fetch(`${base}/bookings/${created.bookings[0].id}`)).json();
    assert.equal(current.status, 'cancelled');
    const changed = await post(base, '/bookings/recurring', series({ count: 3 }), 'series-key');
    assert.equal(changed.status, 409);
  });
});

test('DELETE does not read the Idempotency-Key header', () =>
  withApp({}, async ({ base }) => {
    const created = await makeSeries(base, series(), 'series-key');
    const response = await fetch(`${base}/bookings/series/${created.seriesId}`, {
      method: 'DELETE',
      headers: { 'Idempotency-Key': 'series-key' },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).cancelled, 4);
    // Sending it again is not a replay: the series is simply already cancelled.
    const again = await fetch(`${base}/bookings/series/${created.seriesId}`, {
      method: 'DELETE',
      headers: { 'Idempotency-Key': 'series-key' },
    });
    assert.equal((await again.json()).cancelled, 0);
  }));
