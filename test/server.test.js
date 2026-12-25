import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';

const app = createApp({ store: createStore({ now: () => Date.parse('2027-03-01T00:00:00+09:00') }) });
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

test('rejects invalid bookings with 400', async () => {
  const base = { room: 'A', title: 'Reading group', start: '2027-03-24T14:00:00+09:00', end: '2027-03-24T15:00:00+09:00' };
  assert.equal((await post(JSON.stringify({ ...base, title: '   ' }))).status, 400);
  assert.equal((await post(JSON.stringify({ ...base, title: 'x'.repeat(101) }))).status, 400);
  assert.equal((await post(JSON.stringify({ ...base, end: '2027-03-24T19:01:00+09:00' }))).status, 400);
  assert.equal((await post(JSON.stringify({ ...base, start: '2027-05-24T14:00:00+09:00', end: '2027-05-24T15:00:00+09:00' }))).status, 400);
});
