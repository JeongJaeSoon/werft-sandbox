import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';

// SOAK_PERSIST=1 runs the same checks with a DATA_FILE in a temporary directory and restarts the
// server from that file between the phases of every round, so restored data is checked too.
const PERSIST = ['1', 'true'].includes(process.env.SOAK_PERSIST ?? '');
const SOAK_MS = 120_000;
const ROOMS = ['A', 'B', 'C'];
const SLOTS = 20;
const PAUSE_MS = 5;

const HOUR = 3_600_000;
const FIRST = Date.parse('2027-03-01T00:00:00Z');

// Slots are two hours apart and one hour long.
const slot = (room, index, offset = 0) => ({
  room,
  title: `Session ${index}`,
  start: new Date(FIRST + index * 2 * HOUR + offset).toISOString(),
  end: new Date(FIRST + index * 2 * HOUR + offset + HOUR).toISOString(),
});

async function round(stats) {
  const dir = PERSIST ? fs.mkdtempSync(path.join(os.tmpdir(), 'booking-soak-')) : undefined;
  const dataFile = dir && path.join(dir, 'bookings.json');
  let app;
  let base;

  async function start() {
    app = createApp({ store: createStore({ dataFile }) });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    base = `http://127.0.0.1:${app.address().port}`;
  }

  async function stop() {
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
  }

  // Stops the server and starts a new one from the data file; the model must still match.
  async function restart() {
    if (!PERSIST) {
      await checkEtags(true);
      return;
    }
    const before = await etagsOfServer();
    await stop();
    assert.deepEqual(fs.readdirSync(dir), ['bookings.json'], 'no temporary file is left behind');
    await start();
    assert.deepEqual(await etagsOfServer(), before, 'the ETags do not change with a restart');
    await checkState();
    await checkEtags(true);
  }

  await start();

  let lastEtag = null; // the ETag header of the last answer, null when it had none
  async function call(method, path, body, expected, headers) {
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    lastEtag = response.headers.get('etag');
    const json = await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(json)}`);
    stats.requests += 1;
    await sleep(PAUSE_MS);
    return json;
  }

  // What the server should hold: id -> { room, title, start, end, status }.
  const model = new Map();
  const view = (booking) => ({
    room: booking.room,
    title: booking.title,
    start: booking.start,
    end: booking.end,
    status: booking.status,
  });
  const key = (room) => room.trim().toLowerCase();
  // Also tracked by the model: when each booking was created (for the name shown by GET /rooms), the
  // series of recurring bookings, and the first answers of requests that carried an Idempotency-Key.
  const createdAt = new Map(); // id -> ms
  const seriesOf = new Map(); // id -> seriesId
  const replays = []; // { path, body, headers, answer }
  let seriesPhase = false;

  // ETags are worked out here again, on their own (not with src/etag.js): the strong ETag of a booking is the
  // first 16 bytes of the SHA-256 of its JSON with the keys in the fixed order id, room, title, start, end,
  // status, createdAt (and seriesId when there is one), in base64url and double quotes.
  const etagOfJson = (item) => {
    const parts = ['id', 'room', 'title', 'start', 'end', 'status', 'createdAt']
      .map((field) => `${JSON.stringify(field)}:${JSON.stringify(item[field])}`);
    if (item.seriesId !== undefined) parts.push(`"seriesId":${JSON.stringify(item.seriesId)}`);
    const digest = createHash('sha256').update(`{${parts.join(',')}}`, 'utf8').digest();
    return `"${digest.subarray(0, 16).toString('base64url')}"`;
  };
  // The ETag the model expects for a booking now.
  const expectedEtag = (id) => etagOfJson({
    id,
    ...model.get(id),
    createdAt: new Date(createdAt.get(id)).toISOString(),
    ...(seriesOf.has(id) ? { seriesId: seriesOf.get(id) } : {}),
  });

  // GET /bookings/:id for every booking (or for a few, taken in turn on every call) must carry the ETag the
  // model expects, and the ETag is the one of the JSON that the same answer has.
  let etagTurn = 0;
  async function checkEtags(all = false) {
    const ids = [...model.keys()];
    const chosen = all ? ids : Array.from({ length: Math.min(4, ids.length) }, () => ids[etagTurn++ % ids.length]);
    for (const id of chosen) {
      const json = await call('GET', `/bookings/${id}`, undefined, 200);
      assert.equal(lastEtag, expectedEtag(id), `ETag of ${id}`);
      assert.equal(lastEtag, etagOfJson(json), `ETag of the answer for ${id}`);
    }
    // If-None-Match on GET /bookings/:id, for one of the chosen bookings only (keeps the run short): the current
    // ETag, or its weak form, gives 304 with an empty body and the same ETag; a stale tag gives 200 and the booking.
    if (chosen.length > 0) {
      const id = chosen[0];
      const current = expectedEtag(id);
      for (const value of [current, `W/${current}`]) {
        const response = await fetch(`${base}/bookings/${id}`, { headers: { 'If-None-Match': value } });
        assert.equal(response.status, 304, `If-None-Match ${value} on ${id}`);
        assert.equal(await response.text(), '', '304 has no body');
        assert.equal(response.headers.get('etag'), current, '304 carries the ETag');
        assert.equal(response.headers.get('content-type'), null, '304 has no Content-Type');
        stats.requests += 1;
      }
      const stale = await call('GET', `/bookings/${id}`, undefined, 200, { 'If-None-Match': '"stale"' });
      assert.equal(lastEtag, current, 'a stale If-None-Match gives the current ETag');
      assert.equal(lastEtag, etagOfJson(stale), 'and the booking');
    }
  }

  // The ETag that the server gives every booking now, by id (for the restart check).
  async function etagsOfServer() {
    const tags = {};
    for (const id of model.keys()) {
      await call('GET', `/bookings/${id}`, undefined, 200);
      tags[id] = lastEtag;
    }
    return tags;
  }

  async function create(input) {
    const { booking } = await call('POST', '/bookings', input, 201);
    model.set(booking.id, view(booking));
    createdAt.set(booking.id, Date.parse(booking.createdAt));
    assert.equal(lastEtag, expectedEtag(booking.id), 'ETag of the 201 answer');
    return booking;
  }

  async function cancel(id, headers) {
    const json = await call('DELETE', `/bookings/${id}`, undefined, 200, headers);
    model.get(id).status = 'cancelled';
    assert.equal(lastEtag, expectedEtag(id), 'ETag of the cancelled booking');
    assert.equal(lastEtag, etagOfJson(json));
  }

  // If-Match on PATCH and DELETE: a stale, weak or made-up tag is 412 and changes nothing (the ETag of the
  // booking is still the one the model expects); the current tag works, and then it is stale itself.
  async function checkConditional(id, title) {
    const current = expectedEtag(id);
    for (const value of ['"stale"', `W/${current}`, `"x", W/${current}`]) {
      await call('PATCH', `/bookings/${id}`, { title: `${title} lost` }, 412, { 'If-Match': value });
      assert.equal(lastEtag, null, '412 has no ETag');
    }
    await call('DELETE', `/bookings/${id}`, undefined, 412, { 'If-Match': '"stale"' });
    await call('PATCH', `/bookings/${id}`, { title }, 400, { 'If-Match': `${current},` });
    await call('GET', `/bookings/${id}`, undefined, 200);
    assert.equal(lastEtag, current, 'a refused request changes nothing');
    const json = await call('PATCH', `/bookings/${id}`, { title }, 200, { 'If-Match': `"x", ${current}` });
    model.set(id, view(json.booking));
    assert.equal(lastEtag, expectedEtag(id));
    assert.notEqual(lastEtag, current, 'a real change renews the ETag');
    await call('PATCH', `/bookings/${id}`, { title: `${title} again` }, 412, { 'If-Match': current });
    await call('PATCH', `/bookings/${id}`, { title }, 200, { 'If-Match': '*' });
    assert.equal(lastEtag, expectedEtag(id), 'the same title changes nothing, so the ETag stays');
  }

  // Compares the server with the model and checks that confirmed bookings of a room never overlap.
  async function checkState() {
    const listed = await call('GET', '/bookings?includeCancelled=true', undefined, 200);
    assert.deepEqual(
      Object.fromEntries(listed.map((item) => [item.id, view(item)])),
      Object.fromEntries(model),
    );
    const confirmed = listed.filter((item) => item.status === 'confirmed');
    const only = await call('GET', '/bookings', undefined, 200);
    assert.deepEqual(only.map((item) => item.id).sort(), confirmed.map((item) => item.id).sort());
    for (const [index, one] of confirmed.entries()) {
      for (const other of confirmed.slice(index + 1)) {
        if (key(one.room) !== key(other.room)) continue;
        assert.ok(
          Date.parse(one.end) <= Date.parse(other.start) || Date.parse(other.end) <= Date.parse(one.start),
          `overlap in room ${one.room}: ${one.id} and ${other.id}`,
        );
      }
    }
    await checkAvailability();
    await checkRooms();
    await checkEtags();
    if (seriesPhase) {
      await checkSeriesLists();
      await checkReplays();
      await checkAvailability([['lab', Date.parse('2027-06-01T00:00:00Z'), Date.parse('2027-07-04T00:00:00Z')],
        ['lab', Date.parse('2027-08-01T00:00:00Z'), Date.parse('2027-08-09T00:00:00Z')]]);
    }
  }

  // GET /rooms against the model: one entry per room key, sorted by key, with both counts, named after
  // the earliest-created booking of the key (cancelled ones included, also without includeCancelled).
  async function checkRooms() {
    const groups = new Map();
    for (const [id, item] of model) {
      const group = groups.get(key(item.room)) ?? { first: { id, ...item }, confirmed: 0, cancelled: 0 };
      const earlier = createdAt.get(id) < createdAt.get(group.first.id) ||
        (createdAt.get(id) === createdAt.get(group.first.id) && id < group.first.id);
      if (earlier) group.first = { id, ...item };
      group[item.status] += 1;
      groups.set(key(item.room), group);
    }
    const all = [...groups.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, group]) => ({ room: group.first.room, confirmed: group.confirmed, cancelled: group.cancelled }));
    const withCancelled = await call('GET', '/rooms?includeCancelled=true', undefined, 200);
    assert.deepEqual(withCancelled, { rooms: all }, 'GET /rooms?includeCancelled=true');
    const plain = await call('GET', '/rooms', undefined, 200);
    assert.deepEqual(plain, { rooms: all.filter((item) => item.confirmed > 0) }, 'GET /rooms');
  }

  const members = (seriesId) => [...model.entries()]
    .filter(([id]) => seriesOf.get(id) === seriesId)
    .map(([id, item]) => ({ id, ...item }))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  // GET /bookings?seriesId=... against the model, with and without includeCancelled and from.
  async function checkSeriesLists() {
    const cut = Date.parse('2027-06-10T00:00:00Z');
    for (const seriesId of new Set(seriesOf.values())) {
      const all = members(seriesId);
      const query = `seriesId=${encodeURIComponent(seriesId)}`;
      const shown = (list) => list.map((item) => ({ ...item, seriesId }));
      const sameList = (body, expected, label) => {
        assert.deepEqual(body.map(({ createdAt: _created, ...item }) => item), shown(expected), label);
      };
      sameList(await call('GET', `/bookings?${query}&includeCancelled=true`, undefined, 200), all, `series ${seriesId}`);
      sameList(await call('GET', `/bookings?${query}`, undefined, 200), all.filter((item) => item.status === 'confirmed'), `confirmed of ${seriesId}`);
      sameList(
        await call('GET', `/bookings?${query}&includeCancelled=true&from=${new Date(cut).toISOString()}`, undefined, 200),
        all.filter((item) => Date.parse(item.end) > cut),
        `series ${seriesId} from the cut`,
      );
    }
    assert.deepEqual(await call('GET', '/bookings?seriesId=no-such-series&includeCancelled=true', undefined, 200), []);
  }

  // A retry of a request with an Idempotency-Key returns the first answer again (also after a
  // restart, and after the booking was cancelled), and creates nothing: checkState counted that.
  async function checkReplays() {
    for (const { path, body, headers, answer } of replays) {
      assert.deepEqual(await call('POST', path, body, 201, headers), answer, `retry of ${path}`);
      if (path === '/bookings') {
        // The ETag of a retry is the one of the stored answer, whatever happened to the booking since.
        assert.equal(lastEtag, etagOfJson(answer.booking), `ETag of the retry of ${path}`);
        const changed = expectedEtag(answer.booking.id) !== lastEtag;
        assert.equal(changed, JSON.stringify(view(answer.booking)) !== JSON.stringify(model.get(answer.booking.id)));
      } else {
        assert.equal(lastEtag, null, `a recurring answer has no ETag (${path})`);
      }
    }
  }

  // GET /availability must match the model checked another way: every half hour of [from, to) is
  // free unless a confirmed booking of that room covers it, and neighbouring free half hours merge
  // into one slot. All times here are half-hour aligned, so that check is exact. Some queries use
  // a padded, lower-case room name to check the room key as well.
  const TICK = HOUR / 2;
  const RANGES = [[0, 3], [5, 12], [20, 60], [0, 300]];
  const BASE_CASES = ROOMS.flatMap((room) => RANGES.map(([fromHour, toHour]) => [room, FIRST + fromHour * HOUR, FIRST + toHour * HOUR]));
  async function checkAvailability(cases = BASE_CASES) {
    {
      for (const [room, from, to] of cases) {
        const fromHour = (from - FIRST) / HOUR;
        const toHour = (to - FIRST) / HOUR;
        const query = `room=%20${room.toLowerCase()}%20&from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}`;
        const body = await call('GET', `/availability?${query}`, undefined, 200);
        assert.equal(body.room, room.toLowerCase());
        const covered = (t) => [...model.values()].some(
          (item) =>
            item.status === 'confirmed' &&
            key(item.room) === key(room) &&
            Date.parse(item.start) <= t &&
            t < Date.parse(item.end),
        );
        const expected = [];
        for (let t = from; t < to; t += TICK) {
          if (covered(t)) continue;
          const last = expected.at(-1);
          if (last && Date.parse(last.end) === t) last.end = new Date(t + TICK).toISOString();
          else expected.push({ start: new Date(t).toISOString(), end: new Date(t + TICK).toISOString() });
        }
        assert.deepEqual(body.slots, expected, `availability of ${room} from ${fromHour}h to ${toHour}h`);
      }
    }
  }

  // Successful updates change the model; failed ones must leave the server as it was.
  async function patch(id, body, expected) {
    const json = await call('PATCH', `/bookings/${id}`, body, expected);
    if (expected === 200) {
      model.set(id, view(json.booking));
      assert.equal(lastEtag, expectedEtag(id), 'ETag of the updated booking');
    } else {
      assert.equal(lastEtag, null, 'an error has no ETag');
      await checkState();
    }
    return json;
  }

  try {
    const ids = new Map(); // `${room}:${index}` -> booking id
    for (const room of ROOMS) {
      for (let index = 0; index < SLOTS; index += 1) {
        let booking = await create(slot(room, index));
        await call('POST', '/bookings', slot(room, index, HOUR / 2), 409);
        if (index % 2 === 0) {
          await cancel(booking.id);
          booking = await create(slot(room, index));
        }
        ids.set(`${room}:${index}`, booking.id);
      }
    }
    await checkState();
    await restart();

    // Updates, mixed with more creating and cancelling. Every case works on its own booking
    // or on a neighbour that no other case has touched yet.
    for (const [roomNumber, room] of ROOMS.entries()) {
      const otherRoom = ROOMS[(roomNumber + 1) % ROOMS.length];
      for (let index = 0; index < SLOTS; index += 1) {
        const id = ids.get(`${room}:${index}`);
        const here = slot(room, index);
        switch (index % 5) {
          case 0: {
            // Title change renews the mail; the same title changes nothing.
            const changed = await patch(id, { title: `Renamed ${index}` }, 200);
            assert.ok(changed.mail, 'a changed title renews the mail');
            const same = await patch(id, { title: `  Renamed ${index} ` }, 200);
            assert.equal(same.mail, null);
            // Rejected updates leave the booking as it was.
            await patch(id, {}, 400);
            await patch(id, { status: 'cancelled' }, 400);
            await patch(id, { title: '   ' }, 400);
            await patch(id, { end: '2000-01-01T00:00:00Z' }, 400);
            await patch(id, { start: '2027-02-29T10:00:00Z' }, 400);
            await patch('no-such-booking', { title: 'x' }, 404);
            await checkConditional(id, `Conditional ${index}`);
            break;
          }
          case 1: {
            // A booking may overlap its own previous time, but not its neighbour.
            const longer = new Date(Date.parse(here.end) + HOUR / 2).toISOString();
            await patch(id, { end: longer }, 200);
            const tooLong = new Date(Date.parse(here.end) + 1.5 * HOUR).toISOString();
            await patch(id, { end: tooLong }, 409);
            break;
          }
          case 2: {
            // A case-only change of the room counts as a change; spaces around it do not.
            const lower = await patch(id, { room: room.toLowerCase() }, 200);
            assert.ok(lower.mail);
            const padded = await patch(id, { room: ` ${room.toLowerCase()} ` }, 200);
            assert.equal(padded.mail, null);
            break;
          }
          case 3: {
            // Moving onto a taken slot of another room is refused, whatever the case or spaces.
            const taken = slot(otherRoom, index);
            await patch(id, { room: ` ${otherRoom.toLowerCase()} `, start: taken.start, end: taken.end }, 409);
            // Moving to a free time works and frees the old slot for a new booking.
            const free = slot(room, 100 + index);
            const moved = await patch(id, { start: free.start, end: free.end }, 200);
            assert.ok(moved.mail);
            await create(here);
            await call('POST', '/bookings', here, 409);
            break;
          }
          default: {
            // A cancelled booking cannot be changed, and its time no longer blocks anyone. A stale If-Match
            // refuses the cancel; the current ETag allows it.
            await call('DELETE', `/bookings/${id}`, undefined, 412, { 'If-Match': `W/${expectedEtag(id)}` });
            await cancel(id, { 'If-Match': expectedEtag(id) });
            await call('PATCH', `/bookings/${id}`, { title: 'Too late' }, 412, { 'If-Match': '"stale"' });
            await patch(id, { title: 'Too late' }, 409);
            await patch(id, { room: otherRoom, start: here.start, end: here.end }, 409);
            const next = ids.get(`${room}:${index + 1}`);
            if (next !== undefined) {
              const earlier = new Date(Date.parse(here.start) + HOUR / 2).toISOString();
              const nextSlot = slot(room, index + 1);
              await patch(next, { start: earlier, end: nextSlot.end }, 200);
            }
          }
        }
      }
    }
    await checkState();
    await restart();

    // Recurring bookings, Idempotency-Key, series cancel and GET /rooms, all against the model.
    // They use the room "Lab" (spelled in several ways) in June to August, away from the slots above.
    const iso = (ms) => new Date(ms).toISOString();
    const at = (text) => Date.parse(text);
    const recurring = (extra = {}) => ({
      room: 'Lab', title: 'Study group', start: '2027-06-01T10:00:00Z', end: '2027-06-01T11:00:00Z',
      frequency: 'weekly', count: 4, ...extra,
    });
    // TIMEZONE is the default Asia/Seoul here (no daylight saving time), and the times are far from midnight,
    // so the UTC date is the local date. A monthly step keeps the day of the month of the first occurrence,
    // or the last day of a shorter month, counted from the first occurrence each time.
    const monthDay = (day, index) => {
      const date = new Date(day);
      const month = date.getUTCMonth() + index;
      const last = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate();
      return Date.UTC(date.getUTCFullYear(), month, Math.min(date.getUTCDate(), last));
    };
    const occurrences = (input) => {
      const start = at(input.start);
      const end = at(input.end);
      const startDay = Date.UTC(new Date(start).getUTCFullYear(), new Date(start).getUTCMonth(), new Date(start).getUTCDate());
      const endDay = Date.UTC(new Date(end).getUTCFullYear(), new Date(end).getUTCMonth(), new Date(end).getUTCDate());
      return Array.from({ length: input.count }, (_, index) => {
        const day = input.frequency === 'monthly'
          ? monthDay(startDay, index)
          : startDay + index * (input.frequency === 'daily' ? 24 : 7 * 24) * HOUR;
        return {
          start: iso(day + (start - startDay)),
          end: iso(day + (endDay - startDay) + (end - endDay)),
        };
      });
    };
    seriesPhase = true;

    async function createSeries(input, headers) {
      const answer = await call('POST', '/bookings/recurring', input, 201, headers);
      assert.equal(lastEtag, null, 'the answer for a recurring request has no ETag');
      assert.equal(answer.bookings.length, input.count);
      assert.deepEqual(answer.bookings.map(({ start, end }) => ({ start, end })), occurrences(input));
      for (const booking of answer.bookings) {
        assert.equal(booking.seriesId, answer.seriesId);
        assert.equal(booking.status, 'confirmed');
        model.set(booking.id, view(booking));
        createdAt.set(booking.id, Date.parse(booking.createdAt));
        seriesOf.set(booking.id, answer.seriesId);
      }
      if (headers) replays.push({ path: '/bookings/recurring', body: input, headers, answer });
      return answer;
    }

    // Cancels a series and checks the answer and its invariant against the model.
    async function cancelSeries(seriesId, from) {
      const before = members(seriesId);
      const query = from === undefined ? '' : `?from=${from}`;
      const answer = await call('DELETE', `/bookings/series/${seriesId}${query}`, undefined, 200);
      const already = before.filter((item) => item.status === 'cancelled');
      const kept = before.filter((item) => item.status === 'confirmed' && from !== undefined && Date.parse(item.end) <= at(from));
      const done = before.filter((item) => item.status === 'confirmed' && !kept.includes(item));
      assert.equal(answer.total, before.length);
      assert.equal(answer.cancelled, done.length);
      assert.equal(answer.alreadyCancelled, already.length);
      assert.equal(answer.kept, kept.length);
      assert.equal(answer.total, answer.cancelled + answer.alreadyCancelled + answer.kept);
      assert.deepEqual(answer.bookings.map((item) => item.id), done.map((item) => item.id));
      assert.equal(answer.mail, undefined);
      const tags = new Map(done.map((item) => [item.id, expectedEtag(item.id)]));
      for (const item of done) model.get(item.id).status = 'cancelled';
      for (const item of done) {
        await call('GET', `/bookings/${item.id}`, undefined, 200);
        assert.equal(lastEtag, expectedEtag(item.id));
        assert.notEqual(lastEtag, tags.get(item.id), 'a cancelled occurrence has another ETag');
      }
      return answer;
    }

    // A collision in the middle refuses the whole series; nothing is kept and the key is not remembered.
    const blocker = await create({ room: 'Lab', title: 'Blocker', start: '2027-06-15T10:30:00Z', end: '2027-06-15T11:30:00Z' });
    const headers = { 'Idempotency-Key': `series-${Math.random().toString(36).slice(2)}` };
    const first = recurring({ room: ' LAB ' });
    const refused = await call('POST', '/bookings/recurring', first, 409, headers);
    assert.deepEqual(refused.conflicts, [{ occurrence: 3, ...occurrences(first)[2] }]);
    await checkState(); // the refused series left no booking behind
    await call('POST', '/bookings/recurring', { ...first, count: 0 }, 400);
    await call('POST', '/bookings/recurring', { ...first, frequency: 'yearly' }, 400);
    await checkState();

    // Once the blocker is cancelled the same key and request succeed, and a retry returns the same answer.
    await cancel(blocker.id);
    const series = await createSeries(first, headers);
    assert.equal(series.bookings[0].room, 'LAB', 'the room is kept as it was written, trimmed');
    await checkState(); // also runs the retry: 201 again with the same body and no second series
    await call('POST', '/bookings/recurring', { ...first, count: 3 }, 409, headers);
    await call('POST', '/bookings/recurring', { ...first, title: 'Other' }, 409, headers);
    await call('POST', '/bookings', { room: first.room, title: first.title, start: first.start, end: first.end }, 409, headers);
    await checkState();

    // The same for POST /bookings: the same key returns the first answer, another request is 409.
    const single = { room: 'lab', title: 'One-off', start: '2027-07-01T10:00:00Z', end: '2027-07-01T11:00:00Z' };
    const singleHeaders = { 'Idempotency-Key': `single-${Math.random().toString(36).slice(2)}` };
    const created = await call('POST', '/bookings', single, 201, singleHeaders);
    model.set(created.booking.id, view(created.booking));
    createdAt.set(created.booking.id, Date.parse(created.booking.createdAt));
    replays.push({ path: '/bookings', body: single, headers: singleHeaders, answer: created });
    await call('POST', '/bookings', { ...single, end: '2027-07-01T12:00:00Z' }, 409, singleHeaders);
    await call('POST', '/bookings', { ...single, title: 'another' }, 409, singleHeaders);
    await checkState();
    await restart(); // the remembered answers must survive a restart
    await cancel(created.booking.id); // and stay the same after a cancel
    await checkState();

    // A second, daily series; one occurrence is cancelled on its own, then the series is cancelled from a time.
    const daily = await createSeries(recurring({ frequency: 'daily', count: 5, start: '2027-08-01T10:00:00Z', end: '2027-08-01T11:00:00Z', title: 'Daily' }));
    await cancel(daily.bookings[1].id);
    await checkState();
    const partial = await cancelSeries(daily.seriesId, '2027-08-03T10:30:00Z'); // the first occurrence ended before that time
    assert.equal(partial.kept, 1);
    assert.equal(partial.alreadyCancelled, 1);
    await checkState(); // availability and rooms follow the cancelled occurrences
    const again = await cancelSeries(daily.seriesId, '2027-08-03T10:30:00Z');
    assert.equal(again.cancelled, 0);
    await restart();

    // Cancelling without from takes every confirmed occurrence; repeating it changes nothing.
    const whole = await cancelSeries(daily.seriesId);
    assert.equal(whole.kept, 0);
    assert.equal(whole.cancelled, 1);
    const repeat = await cancelSeries(daily.seriesId);
    assert.equal(repeat.cancelled, 0);
    assert.equal(repeat.alreadyCancelled, 5);
    await call('DELETE', '/bookings/series/no-such-series', undefined, 404);
    await call('DELETE', `/bookings/series/${daily.seriesId}?from=nonsense`, undefined, 400);
    await checkState();

    // Changing a whole series (room and title), checked against the model: the counts and their invariant,
    // which occurrences changed, the summary mail, and (for a refusal) that nothing at all changed.
    async function patchSeries(seriesId, body, from, expected = 200) {
      const before = members(seriesId);
      const query = from === undefined ? '' : `?from=${from}`;
      const answer = await call('PATCH', `/bookings/series/${seriesId}${query}`, body, expected);
      if (expected !== 200) return answer;
      const already = before.filter((item) => item.status === 'cancelled');
      const kept = before.filter((item) => item.status === 'confirmed' && from !== undefined && Date.parse(item.end) <= at(from));
      const targets = before.filter((item) => item.status === 'confirmed' && !kept.includes(item));
      const next = (item) => ({
        ...item,
        ...('room' in body ? { room: body.room.trim() } : {}),
        ...('title' in body ? { title: body.title.trim() } : {}),
      });
      const changed = targets.filter((item) => next(item).room !== item.room || next(item).title !== item.title);
      assert.equal(answer.total, before.length);
      assert.equal(answer.updated, changed.length);
      assert.equal(answer.unchanged, targets.length - changed.length);
      assert.equal(answer.alreadyCancelled, already.length);
      assert.equal(answer.kept, kept.length);
      assert.equal(answer.total, answer.updated + answer.unchanged + answer.alreadyCancelled + answer.kept);
      assert.deepEqual(answer.bookings.map((item) => item.id), changed.map((item) => item.id));
      for (const item of answer.bookings) {
        assert.deepEqual({ room: item.room, title: item.title }, { room: next(item).room, title: next(item).title });
        assert.equal(item.seriesId, seriesId);
      }
      if (changed.length === 0) assert.equal(answer.mail, null);
      else assert.match(answer.mail.subject, new RegExp(`: ${changed.length} sessions? from `));
      const tags = new Map(before.map((item) => [item.id, expectedEtag(item.id)]));
      for (const item of answer.bookings) Object.assign(model.get(item.id), { room: item.room, title: item.title });
      // Only the occurrences that really changed have another ETag, and an old one no longer works.
      const changedIds = new Set(changed.map((item) => item.id));
      for (const item of before) {
        await call('GET', `/bookings/${item.id}`, undefined, 200);
        assert.equal(lastEtag, expectedEtag(item.id));
        assert.equal(lastEtag !== tags.get(item.id), changedIds.has(item.id), `ETag of ${item.id} after the series update`);
      }
      if (changed.length > 0) {
        await call('PATCH', `/bookings/${changed[0].id}`, { title: 'Lost' }, 412, { 'If-Match': tags.get(changed[0].id) });
      }
      return answer;
    }

    // The keyed series is renamed: the model follows and the first answer of its key does not change
    // (checkState retries it, also after the restart).
    const renamed = await patchSeries(series.seriesId, { title: 'Study group, renamed' });
    assert.equal(renamed.updated, series.bookings.length);
    const renamedAgain = await patchSeries(series.seriesId, { title: ' Study group, renamed ' });
    assert.equal(renamedAgain.updated, 0);
    assert.equal(renamedAgain.unchanged, series.bookings.length);
    await checkState();
    await restart();
    await checkState();

    // A monthly series: the day is 31 October, 30 November (clamped), 31 December and 31 January.
    const monthly = await createSeries(recurring({ room: 'Monthly', title: 'Monthly', frequency: 'monthly', count: 4, start: '2027-10-31T10:00:00Z', end: '2027-10-31T11:00:00Z' }));
    assert.deepEqual(monthly.bookings.map((booking) => booking.start.slice(0, 10)), ['2027-10-31', '2027-11-30', '2027-12-31', '2028-01-31']);
    await checkState();

    // A room change that collides in the middle is refused as a whole; a change only of the tail, or one
    // that no occurrence is part of, goes through; once the blockers are cancelled the change works.
    const mover = await createSeries(recurring({ room: 'Pat', title: 'Patch me', start: '2027-09-01T10:00:00Z', end: '2027-09-01T11:00:00Z' }));
    const blockTwo = await create({ room: 'Pad', title: 'Block 2', start: '2027-09-08T10:30:00Z', end: '2027-09-08T11:30:00Z' });
    const blockFour = await create({ room: 'pad', title: 'Block 4', start: '2027-09-22T09:30:00Z', end: '2027-09-22T10:30:00Z' });
    const refusedAll = await patchSeries(mover.seriesId, { room: ' Pad ', title: 'Not this' }, undefined, 409);
    assert.equal(refusedAll.error, 'the room is already booked at that time');
    assert.deepEqual(refusedAll.conflicts, [
      { id: mover.bookings[1].id, occurrence: 2, start: mover.bookings[1].start, end: mover.bookings[1].end },
      { id: mover.bookings[3].id, occurrence: 4, start: mover.bookings[3].start, end: mover.bookings[3].end },
    ]);
    assert.ok(![blockTwo.id, blockFour.id].some((id) => JSON.stringify(refusedAll).includes(id)));
    const refusedTail = await patchSeries(mover.seriesId, { room: 'Pad' }, '2027-09-10T00:00:00Z', 409);
    assert.deepEqual(refusedTail.conflicts.map((item) => [item.occurrence, item.id]), [[2, mover.bookings[3].id]]);
    await checkState(); // nothing moved, not even the title of the refused request
    const pastEnd = await patchSeries(mover.seriesId, { room: 'Pad' }, '2027-09-23T00:00:00Z');
    assert.deepEqual([pastEnd.updated, pastEnd.kept, pastEnd.mail], [0, 4, null]);
    const titleOnly = await patchSeries(mover.seriesId, { title: 'Patched' });
    assert.equal(titleOnly.updated, 4);
    await cancel(blockTwo.id);
    await cancel(blockFour.id);
    const moved = await patchSeries(mover.seriesId, { room: ' Pad ' });
    assert.equal(moved.updated, 4);
    await checkState(); // GET /rooms and availability follow the new room
    await restart();
    await checkState();

    // A cancelled occurrence is skipped, a running one is changed, a later one is kept: from in the middle.
    await cancel(mover.bookings[2].id);
    const partialPatch = await patchSeries(mover.seriesId, { room: 'PAD', title: 'Final' }, '2027-09-08T10:30:00Z');
    assert.deepEqual([partialPatch.updated, partialPatch.alreadyCancelled, partialPatch.kept], [2, 1, 1]);
    await checkState();

    // Occurrences that were moved on their own (half an hour apart, in two rooms) would overlap each other in the new room are a 409 for the whole
    // series; the same request for a known series with a bad body, or for an unknown one, is refused early.
    const pair = await createSeries(recurring({ room: 'Pair', title: 'Pair', start: '2027-10-06T10:00:00Z', end: '2027-10-06T11:00:00Z', count: 2 }));
    await patch(pair.bookings[1].id, { room: 'Solo', start: '2027-10-06T10:30:00Z', end: '2027-10-06T11:30:00Z' }, 200);
    const overlapping = await patchSeries(pair.seriesId, { room: 'Duo' }, undefined, 409);
    assert.deepEqual(overlapping.conflicts.map((item) => item.occurrence), [1, 2]);
    assert.deepEqual(new Set(overlapping.conflicts.map((item) => item.id)), new Set(pair.bookings.map((item) => item.id)));
    await patchSeries(pair.seriesId, { title: 'Pair renamed' });
    await call('PATCH', '/bookings/series/no-such-series', { title: 'x' }, 404);
    await call('PATCH', `/bookings/series/${pair.seriesId}`, { start: pair.bookings[0].start }, 400);
    await call('PATCH', `/bookings/series/${pair.seriesId}`, {}, 400);
    await call('PATCH', `/bookings/series/${pair.seriesId}?from=nonsense`, { title: 'x' }, 400);
    await checkState();
    await restart();

    // The first series: cancel from the middle, then the rest, and free its slots for new bookings.
    await cancel(series.bookings[0].id);
    const middle = await cancelSeries(series.seriesId, '2027-06-10T00:00:00Z');
    assert.deepEqual([middle.kept, middle.cancelled, middle.alreadyCancelled], [1, 2, 1]);
    await checkState();
    await create({ room: 'lab', title: 'After', start: '2027-06-15T10:00:00Z', end: '2027-06-15T11:00:00Z' });
    await call('POST', '/bookings', { room: 'LAB', title: 'Clash', start: '2027-06-08T10:30:00Z', end: '2027-06-08T11:30:00Z' }, 409);
    await checkState();
    await restart();

    // Pruning old bookings. They live in the rooms "Archive" (spelled in several ways) and "ArchiveK" in 2020,
    // far from everything above, and `before` is a fixed date in 2021, so the bookings of the other phases
    // are never candidates whatever the date of the run. The model decides what may go: the candidates
    // (end <= before, and cancelled unless the scope is "all") minus the bookings that a live
    // Idempotency-Key record points at. Those stay, and their retries still get the first answer.
    const BEFORE = '2021-01-01T00:00:00Z';
    const protectedIds = new Set();
    const archive = (index) => ({
      room: ['Archive', 'archive', ' ARCHIVE '][index % 3],
      title: `Old ${index}`,
      start: iso(at('2020-01-01T00:00:00Z') + index * 2 * HOUR),
      end: iso(at('2020-01-01T00:00:00Z') + index * 2 * HOUR + HOUR),
    });
    const archived = [];
    for (let index = 0; index < 12; index += 1) {
      archived.push(await create(archive(index)));
      if (index % 3 === 0) await cancel(archived[index].id);
    }
    const oldSeries = await createSeries({
      room: 'Archive', title: 'Old weekly', start: '2020-03-04T10:00:00Z', end: '2020-03-04T11:00:00Z', frequency: 'weekly', count: 4,
    });
    // Booked with a key and then cancelled: old enough, but the key record is still live.
    const keyedHeaders = { 'Idempotency-Key': 'archive-single' };
    const keyed = await call('POST', '/bookings', archive(20), 201, keyedHeaders);
    model.set(keyed.booking.id, view(keyed.booking));
    createdAt.set(keyed.booking.id, Date.parse(keyed.booking.createdAt));
    replays.push({ path: '/bookings', body: archive(20), headers: keyedHeaders, answer: keyed });
    protectedIds.add(keyed.booking.id);
    await cancel(keyed.booking.id);
    const keyedSeries = await createSeries({
      room: 'ArchiveK', title: 'Old keyed', start: '2020-05-06T10:00:00Z', end: '2020-05-06T11:00:00Z', frequency: 'weekly', count: 3,
    }, { 'Idempotency-Key': 'archive-series' });
    for (const item of keyedSeries.bookings) protectedIds.add(item.id);
    await cancelSeries(keyedSeries.seriesId);
    // A cancelled booking that has not happened yet is never pruned.
    const future = await create({ room: 'Archive', title: 'Not yet', start: '2027-09-01T10:00:00Z', end: '2027-09-01T11:00:00Z' });
    await cancel(future.id);
    await checkState();

    async function prune(body) {
      const before = at(body.before);
      const scope = body.scope ?? 'cancelled';
      const candidates = [...model.entries()].filter(
        ([, item]) => Date.parse(item.end) <= before && (scope === 'all' || item.status === 'cancelled'),
      );
      const targets = candidates.filter(([id]) => !protectedIds.has(id));
      const answer = await call('POST', '/bookings/prune', body, 200);
      assert.deepEqual({ ...answer, bookings: undefined }, {
        before: iso(before),
        scope,
        dryRun: body.dryRun ?? false,
        matched: candidates.length,
        protected: candidates.length - targets.length,
        pruned: targets.length,
        bookings: undefined,
        bookingsTruncated: false,
      }, `prune ${JSON.stringify(body)}`);
      assert.deepEqual(answer.bookings.map((item) => item.id).sort(), targets.map(([id]) => id).sort());
      const starts = answer.bookings.map((item) => Date.parse(item.start));
      assert.deepEqual(starts, [...starts].sort((a, b) => a - b), 'pruned bookings are listed by start');
      if (!body.dryRun) {
        for (const [id] of targets) {
          model.delete(id);
          createdAt.delete(id);
          seriesOf.delete(id);
        }
      }
      await checkState();
      return answer;
    }

    // Refused requests change nothing.
    await call('POST', '/bookings/prune', { before: iso(Date.now() - 6 * 24 * HOUR) }, 400);
    await call('POST', '/bookings/prune', { before: BEFORE, scope: 'confirmed' }, 400);
    await call('POST', '/bookings/prune', { before: BEFORE, dryRun: 'yes' }, 400);
    await call('POST', '/bookings/prune', { scope: 'all' }, 400);
    await checkState();
    const archiveSlots = [
      ['Archive', at('2020-01-01T00:00:00Z'), at('2020-01-02T00:00:00Z')],
      ['Archive', at('2020-03-01T00:00:00Z'), at('2020-04-01T00:00:00Z')],
      ['ArchiveK', at('2020-05-01T00:00:00Z'), at('2020-06-01T00:00:00Z')],
    ];
    await checkAvailability(archiveSlots);

    // A preview changes nothing, with either scope.
    const preview = await prune({ before: BEFORE, dryRun: true });
    assert.equal(preview.pruned, 4, 'the four cancelled slots; the keyed ones and the future one stay');
    await prune({ before: BEFORE, scope: 'all', dryRun: true });

    // Part of a series goes: the first occurrence is cancelled, then pruned on its own.
    await cancel(oldSeries.bookings[0].id);
    const firstPrune = await prune({ before: BEFORE });
    assert.ok(firstPrune.bookings.some((item) => item.id === oldSeries.bookings[0].id));
    await restart();
    await checkAvailability(archiveSlots);
    const rest = await cancelSeries(oldSeries.seriesId);
    assert.equal(rest.total, 3, 'the series has lost one occurrence');
    await prune({ before: '2020-03-20T00:00:00Z' }); // cancelled occurrences 2 and 3 end before that; 4 stays
    assert.equal(members(oldSeries.seriesId).length, 1);
    await call('GET', `/bookings/${oldSeries.bookings[0].id}`, undefined, 404);
    await call('GET', `/bookings/${oldSeries.bookings[0].id}.ics`, undefined, 404);
    await restart();

    // The scope "all" also takes the ended confirmed bookings and the rest of the series. What a live
    // key points at, and the cancelled booking in the future, stay; a second call has nothing to do.
    const everything = await prune({ before: BEFORE, scope: 'all' });
    assert.ok(everything.pruned >= 8);
    const nothing = await prune({ before: BEFORE, scope: 'all' });
    assert.equal(nothing.pruned, 0);
    assert.equal(nothing.protected, 1 + keyedSeries.bookings.length);
    assert.deepEqual(members(oldSeries.seriesId), []);
    await call('DELETE', `/bookings/series/${oldSeries.seriesId}`, undefined, 404);
    await call('GET', `/bookings?seriesId=${oldSeries.seriesId}&includeCancelled=true`, undefined, 200);
    assert.ok(model.has(future.id) && model.has(keyed.booking.id));
    await checkAvailability(archiveSlots);
    await restart();
  } finally {
    await stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('stays consistent under repeated booking and cancelling', { timeout: SOAK_MS + 60_000 }, async (t) => {
  const stats = { rounds: 0, requests: 0 };
  const deadline = Date.now() + SOAK_MS;
  do {
    await round(stats);
    stats.rounds += 1;
  } while (Date.now() < deadline);
  t.diagnostic(`${stats.rounds} rounds, ${stats.requests} requests`);
});
