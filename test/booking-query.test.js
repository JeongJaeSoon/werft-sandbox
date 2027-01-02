import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';

const slot = (from, to, extra = {}) => ({
  room: 'A',
  title: 'Reading group',
  start: `2027-03-10T${from}:00+09:00`,
  end: `2027-03-10T${to}:00+09:00`,
  ...extra,
});

async function withApp(run) {
  const app = createApp();
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    await run(base);
  } finally {
    app.close();
    app.closeAllConnections();
  }
}

const book = (base, body) => fetch(`${base}/bookings`, { method: 'POST', body: JSON.stringify(body) });

// store.get

test('get returns the stored booking', () => {
  const store = createStore();
  const created = store.create(slot('14:00', '15:00'));
  assert.deepEqual(store.get(created.id), created);
});

test('get returns undefined for an unknown or malformed id', () => {
  const store = createStore();
  store.create(slot('14:00', '15:00'));
  for (const id of ['missing', '', '../etc/passwd', undefined, null]) {
    assert.equal(store.get(id), undefined);
  }
});

test('get still returns a cancelled booking with its status', () => {
  const store = createStore();
  const created = store.create(slot('14:00', '15:00'));
  store.cancel(created.id);
  assert.equal(store.get(created.id).status, 'cancelled');
});

test('get returns a copy that cannot change the stored booking', () => {
  const store = createStore();
  const created = store.create(slot('14:00', '15:00'));
  store.get(created.id).status = 'cancelled';
  assert.equal(store.get(created.id).status, 'confirmed');
});

// store.list

test('list is empty for a new store', () => {
  assert.deepEqual(createStore().list(), []);
});

test('list returns every booking, cancelled ones included', () => {
  const store = createStore();
  const first = store.create(slot('14:00', '15:00'));
  const second = store.create(slot('16:00', '17:00'));
  store.cancel(first.id);
  const byId = new Map(store.list().map((item) => [item.id, item]));
  assert.equal(byId.size, 2);
  assert.equal(byId.get(first.id).status, 'cancelled');
  assert.equal(byId.get(second.id).status, 'confirmed');
});

test('list returns copies that cannot change the stored bookings', () => {
  const store = createStore();
  const created = store.create(slot('14:00', '15:00'));
  store.list()[0].status = 'cancelled';
  assert.equal(store.get(created.id).status, 'confirmed');
});

// GET /bookings over HTTP

test('GET /bookings is an empty array when nothing is booked', async () => {
  await withApp(async (base) => {
    const response = await fetch(`${base}/bookings`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await response.json(), []);
  });
});

test('GET /bookings returns times as ISO strings and shows cancelled bookings', async () => {
  await withApp(async (base) => {
    const { booking } = await (await book(base, slot('14:00', '15:00'))).json();
    await fetch(`${base}/bookings/${booking.id}`, { method: 'DELETE' });

    const listed = await (await fetch(`${base}/bookings`)).json();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, booking.id);
    assert.equal(listed[0].status, 'cancelled');
    assert.equal(listed[0].start, '2027-03-10T05:00:00.000Z');
    assert.equal(listed[0].end, '2027-03-10T06:00:00.000Z');
    assert.match(listed[0].createdAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  });
});

test('GET /bookings lists every booking made', async () => {
  await withApp(async (base) => {
    const ids = [];
    for (const [from, to] of [['14:00', '15:00'], ['16:00', '17:00'], ['18:00', '19:00']]) {
      ids.push((await (await book(base, slot(from, to))).json()).booking.id);
    }
    const listed = await (await fetch(`${base}/bookings`)).json();
    assert.deepEqual(listed.map((item) => item.id).sort(), [...ids].sort());
  });
});

test('GET /bookings does not list a booking that was rejected', async () => {
  await withApp(async (base) => {
    await book(base, slot('14:00', '15:00'));
    assert.equal((await book(base, slot('14:30', '15:30'))).status, 409);
    assert.equal((await (await fetch(`${base}/bookings`)).json()).length, 1);
  });
});

test('cancelling an unknown booking over HTTP answers 404', async () => {
  await withApp(async (base) => {
    const response = await fetch(`${base}/bookings/missing`, { method: 'DELETE' });
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error, 'booking not found');
  });
});
