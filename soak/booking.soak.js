import assert from 'node:assert/strict';
import { once } from 'node:events';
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
    if (!PERSIST) return;
    await stop();
    assert.deepEqual(fs.readdirSync(dir), ['bookings.json'], 'no temporary file is left behind');
    await start();
    await checkState();
  }

  await start();

  async function call(method, path, body, expected) {
    const response = await fetch(base + path, { method, body: body && JSON.stringify(body) });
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

  async function create(input) {
    const { booking } = await call('POST', '/bookings', input, 201);
    model.set(booking.id, view(booking));
    return booking;
  }

  async function cancel(id) {
    await call('DELETE', `/bookings/${id}`, undefined, 200);
    model.get(id).status = 'cancelled';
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
  }

  // GET /availability must match the model checked another way: every half hour of [from, to) is
  // free unless a confirmed booking of that room covers it, and neighbouring free half hours merge
  // into one slot. All times here are half-hour aligned, so that check is exact. Some queries use
  // a padded, lower-case room name to check the room key as well.
  const TICK = HOUR / 2;
  const RANGES = [[0, 3], [5, 12], [20, 60], [0, 300]];
  async function checkAvailability() {
    for (const room of ROOMS) {
      for (const [fromHour, toHour] of RANGES) {
        const from = FIRST + fromHour * HOUR;
        const to = FIRST + toHour * HOUR;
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
    if (expected === 200) model.set(id, view(json.booking));
    else await checkState();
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
            // A cancelled booking cannot be changed, and its time no longer blocks anyone.
            await cancel(id);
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
