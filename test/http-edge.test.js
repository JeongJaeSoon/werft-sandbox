import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { after, before, mock, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';

const store = createStore();
const app = createApp({ store });
let base;
let port;

before(async () => {
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  port = app.address().port;
  base = `http://127.0.0.1:${port}`;
});

after(() => {
  app.closeAllConnections();
  app.close();
});

const single = (extra = {}) => ({
  room: 'Edge',
  title: 'One off',
  start: '2027-05-05T19:00:00+09:00',
  end: '2027-05-05T20:00:00+09:00',
  ...extra,
});
const recurring = (extra = {}) => ({ ...single(), frequency: 'weekly', count: 3, ...extra });
const send = (method, route, body) => fetch(`${base}${route}`, {
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});
const book = async (extra) => (await (await send('POST', '/bookings', single(extra))).json()).booking;
const makeSeries = async (extra) => (await (await send('POST', '/bookings/recurring', recurring(extra))).json());
// Every character of the id as a percent escape: the same text, written the long way.
const encodeAll = (text) => [...text].map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`).join('');

test('path segments are percent-decoded once: GET, PATCH and DELETE of an encoded booking id', async () => {
  const booking = await book({ room: 'Edge-Id' });
  const encoded = encodeAll(booking.id);
  assert.notEqual(encoded, booking.id);

  const read = await send('GET', `/bookings/${encoded}`);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).id, booking.id);

  const patched = await send('PATCH', `/bookings/${encoded}`, { title: 'Renamed' });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).booking.title, 'Renamed');

  const cancelled = await send('DELETE', `/bookings/${encoded}`);
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).status, 'cancelled');
});

test('the .ics suffix is recognised after decoding, for an encoded id and an encoded dot', async () => {
  const booking = await book({ room: 'Edge-Ics' });
  for (const route of [`/bookings/${booking.id}.ics`, `/bookings/${encodeAll(booking.id)}.ics`, `/bookings/${booking.id}%2Eics`]) {
    const response = await send('GET', route);
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get('content-type'), /^text\/calendar/, route);
    assert.match(await response.text(), new RegExp(`UID:${booking.id}@`), route);
  }
  // Only GET reads a calendar file; another method sees the whole segment as an id, as before.
  const patched = await send('PATCH', `/bookings/${booking.id}.ics`, { title: 'x' });
  assert.equal(patched.status, 404);
  assert.deepEqual(await patched.json(), { error: 'booking not found' });
  const unknown = await send('GET', '/bookings/00000000-0000-4000-8000-000000000000%2Eics');
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: 'booking not found' });
});

test('DELETE /bookings/series/:seriesId decodes the id and answers with the decoded one', async () => {
  const created = await makeSeries({ room: 'Edge-Series' });
  const response = await send('DELETE', `/bookings/series/${encodeAll(created.seriesId)}`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.seriesId, created.seriesId);
  assert.equal(body.cancelled, 3);
});

test('a malformed escape in a path is 400 invalid request URL, not 500', async () => {
  const bad = '%E0%A4%A';
  const routes = [
    ['GET', `/bookings/${bad}`],
    ['GET', `/bookings/${bad}.ics`],
    ['PATCH', `/bookings/${bad}`],
    ['DELETE', `/bookings/${bad}`],
    ['DELETE', `/bookings/series/${bad}`],
    ['DELETE', `/bookings/series/${bad}?from=garbage`],
  ];
  for (const [method, route] of routes) {
    const response = await send(method, route, method === 'PATCH' ? { title: 'x' } : undefined);
    assert.equal(response.status, 400, `${method} ${route}`);
    assert.deepEqual(await response.json(), { error: 'invalid request URL' }, `${method} ${route}`);
  }
});

test('an encoded slash stays inside its segment and never reaches another route', async () => {
  const booking = await book({ room: 'Edge-Slash' });
  for (const route of [`/bookings/${booking.id}%2Fx`, `/bookings/x%2F${booking.id}`, '/bookings/series%2Fx']) {
    const response = await send('GET', route);
    assert.equal(response.status, 404, route);
    assert.deepEqual(await response.json(), { error: 'booking not found' }, route);
  }
  const series = await send('DELETE', '/bookings/series/a%2Fb');
  assert.equal(series.status, 404);
  assert.deepEqual(await series.json(), { error: 'series not found' });
  const recurringRoute = await send('GET', '/bookings%2Frecurring');
  assert.equal(recurringRoute.status, 404);
  assert.deepEqual(await recurringRoute.json(), { error: 'not found' });
});

// Sends the head of a request and part of the body, then hangs up.
async function hangUp(method, route, headers = {}) {
  const socket = connect(port, '127.0.0.1');
  await once(socket, 'connect');
  socket.on('error', () => {});
  socket.write(
    `${method} ${route} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 500\r\n${
      Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('')
    }\r\n{"room":"Abort"`,
  );
  await sleep(50);
  socket.destroy();
  await sleep(150);
}

test('a client that hangs up while the body is read is not logged and gets no 500', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const before = store.list({ includeCancelled: true }).length;
  await hangUp('POST', '/bookings');
  await hangUp('POST', '/bookings/recurring', { 'Idempotency-Key': 'abort-key' });
  const booking = await book({ room: 'Edge-Abort-Patch' });
  await hangUp('PATCH', `/bookings/${booking.id}`);
  assert.equal(error.mock.callCount(), 0, 'nothing is logged');
  assert.equal(store.list({ includeCancelled: true }).length, before + 1, 'only the complete booking exists');
  // The server still answers, and the abandoned key was not remembered.
  const retry = await send('POST', '/bookings', single({ room: 'Edge-Abort-After' }));
  assert.equal(retry.status, 201);
});

test('a real server error is still logged and answered with 500', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const failing = createApp({
    store: { ...createStore(), list: () => { throw new Error('boom'); } },
  });
  failing.listen(0, '127.0.0.1');
  await once(failing, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${failing.address().port}/bookings`);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'internal error' });
    assert.equal(error.mock.callCount(), 1);
  } finally {
    failing.closeAllConnections();
    failing.close();
  }
});

test('POST /bookings refuses a body that is not a JSON object, like the other writes', async () => {
  const before = store.list({ includeCancelled: true }).length;
  for (const body of ['null', '[]', '"text"', '5', 'true', '[{"room":"A"}]']) {
    for (const route of ['/bookings', '/bookings/recurring']) {
      const response = await fetch(`${base}${route}`, { method: 'POST', body });
      assert.equal(response.status, 400, `${route} ${body}`);
      assert.deepEqual(await response.json(), { error: 'request body must be a JSON object' }, `${route} ${body}`);
    }
  }
  const booking = await book({ room: 'Edge-Object' });
  const patch = await fetch(`${base}/bookings/${booking.id}`, { method: 'PATCH', body: 'null' });
  assert.deepEqual(await patch.json(), { error: 'request body must be a JSON object' });
  assert.equal(store.list({ includeCancelled: true }).length, before + 1);
  // Text that is not JSON at all keeps its own message.
  const notJson = await fetch(`${base}/bookings`, { method: 'POST', body: 'not json' });
  assert.deepEqual(await notJson.json(), { error: 'request body must be JSON' });
});

test('store.create refuses a value that is not an object and remembers no Idempotency-Key for it', () => {
  const local = createStore();
  for (const input of [undefined, null, [], 'text', 5]) {
    assert.throws(() => local.create(input), { status: 400, message: 'request body must be a JSON object' });
    assert.throws(
      () => local.createOnce(input, { idempotencyKey: 'object-key' }),
      { status: 400, message: 'request body must be a JSON object' },
    );
  }
  assert.deepEqual(local.list({ includeCancelled: true }), []);
  // The key is still free for a real request.
  assert.equal(local.createOnce(single(), { idempotencyKey: 'object-key' }).replayed, false);
});

test('includeCancelled given more than once is 400 on every endpoint that reads it', async () => {
  for (const route of ['/bookings', '/bookings.csv', '/bookings.ics', '/rooms']) {
    for (const query of [
      'includeCancelled=true&includeCancelled=true',
      'includeCancelled=true&includeCancelled=false',
      'includeCancelled=&includeCancelled=true',
    ]) {
      const response = await fetch(`${base}${route}?${query}`);
      assert.equal(response.status, 400, `${route}?${query}`);
      assert.equal(response.headers.get('content-type'), 'application/json', `${route}?${query}`);
      assert.deepEqual(await response.json(), { error: 'includeCancelled may be given only once' }, `${route}?${query}`);
    }
    // Once is fine, with any value: only exactly `true` includes cancelled bookings.
    for (const query of ['', 'includeCancelled=true', 'includeCancelled=false', 'includeCancelled=1']) {
      assert.equal((await fetch(`${base}${route}?${query}`)).status, 200, `${route}?${query}`);
    }
  }
  // /availability has no such option: it is ignored there, repeated or not.
  const range = 'room=Edge&from=2027-05-05T00:00:00Z&to=2027-05-06T00:00:00Z';
  assert.equal((await fetch(`${base}/availability?${range}&includeCancelled=true&includeCancelled=true`)).status, 200);
});
