import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createApp } from '../src/server.js';

const app = createApp();
let base;

before(async () => {
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  base = `http://127.0.0.1:${app.address().port}`;
});

after(() => app.close());

const post = (body) => fetch(`${base}/bookings`, { method: 'POST', body });

test('books, lists and cancels over HTTP', async () => {
  const created = await post(JSON.stringify({
    room: 'A',
    title: 'Reading group',
    start: '2027-03-24T14:00:00+09:00',
    end: '2027-03-24T15:00:00+09:00',
  }));
  assert.equal(created.status, 201);
  const { booking, mail } = await created.json();
  assert.match(mail.subject, /Reading group/);

  const listed = await (await fetch(`${base}/bookings`)).json();
  assert.deepEqual(listed.map((item) => item.id), [booking.id]);

  const cancelled = await fetch(`${base}/bookings/${booking.id}`, { method: 'DELETE' });
  assert.equal((await cancelled.json()).status, 'cancelled');
});

test('answers bad requests with an error', async () => {
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post('null')).status, 400);
  assert.equal((await post('x'.repeat(20_000))).status, 413);
  assert.equal((await fetch(`${base}/nothing`)).status, 404);
});

test('reports health', async () => {
  const response = await fetch(`${base}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('answers HEAD /health without a body', async () => {
  const response = await fetch(`${base}/health`, { method: 'HEAD' });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '');
});

test('hides cancelled bookings unless includeCancelled=true', async () => {
  const created = await post(JSON.stringify({
    room: 'Z',
    title: 'Cancelled one',
    start: '2027-04-01T14:00:00+09:00',
    end: '2027-04-01T15:00:00+09:00',
  }));
  const { booking } = await created.json();
  await fetch(`${base}/bookings/${booking.id}`, { method: 'DELETE' });

  const ids = async (query) => (await (await fetch(`${base}/bookings${query}`)).json()).map((item) => item.id);
  assert.ok(!(await ids('')).includes(booking.id));
  assert.ok(!(await ids('?includeCancelled=false')).includes(booking.id));
  assert.ok(!(await ids('?includeCancelled=1')).includes(booking.id));
  assert.ok((await ids('?includeCancelled=true')).includes(booking.id));
});
