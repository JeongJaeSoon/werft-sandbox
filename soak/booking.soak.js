import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';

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
  const app = createApp({ store: createStore({ now: () => FIRST }) });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;

  async function call(method, path, body, expected) {
    const response = await fetch(base + path, { method, body: body && JSON.stringify(body) });
    const json = await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(json)}`);
    stats.requests += 1;
    await sleep(PAUSE_MS);
    return json;
  }

  try {
    const active = new Set();
    for (const room of ROOMS) {
      for (let index = 0; index < SLOTS; index += 1) {
        const { booking } = await call('POST', '/bookings', slot(room, index), 201);
        await call('POST', '/bookings', slot(room, index, HOUR / 2), 409);
        if (index % 2 === 0) {
          await call('DELETE', `/bookings/${booking.id}`, undefined, 200);
          const again = await call('POST', '/bookings', slot(room, index), 201);
          active.add(again.booking.id);
        } else {
          active.add(booking.id);
        }
      }
    }
    const listed = await call('GET', '/bookings', undefined, 200);
    const confirmed = listed.filter((item) => item.status === 'confirmed').map((item) => item.id);
    assert.deepEqual(confirmed.sort(), [...active].sort());
  } finally {
    app.closeAllConnections();
    app.close();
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
