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

test('answers 400 for nonexistent dates and 24:00', async () => {
  for (const start of ['2027-02-30T10:00:00Z', '2027-03-10T24:00:00Z']) {
    const response = await post(JSON.stringify({
      room: 'Invalid-time',
      title: 'Bad time',
      start,
      end: '2027-12-31T00:00:00Z',
    }));
    assert.equal(response.status, 400, start);
    assert.match((await response.json()).error, /ISO 8601/);
  }
  const listed = await (await fetch(`${base}/bookings?room=Invalid-time`)).json();
  assert.deepEqual(listed, []);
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

test('filters GET /bookings by room', async () => {
  const book = async (room, day) => (await (await post(JSON.stringify({
    room,
    title: 'Filter',
    start: `2027-05-${day}T14:00:00+09:00`,
    end: `2027-05-${day}T15:00:00+09:00`,
  }))).json()).booking;
  const kept = await book('Filter Room', '01');
  const cancelled = await book('filter room', '02');
  await book('Other Room', '03');
  await fetch(`${base}/bookings/${cancelled.id}`, { method: 'DELETE' });

  const ids = async (query) => (await (await fetch(`${base}/bookings${query}`)).json()).map((item) => item.id);
  assert.deepEqual(await ids('?room=Filter%20Room'), [kept.id]);
  assert.deepEqual(await ids('?room=FILTER%20ROOM'), [kept.id]);
  assert.deepEqual(await ids('?room=%20Filter%20Room%20'), [kept.id]);
  assert.deepEqual(await ids('?room=Filter%20Room&includeCancelled=true'), [kept.id, cancelled.id]);
  assert.deepEqual(await ids('?room=No%20Such%20Room'), []);

  const listed = await (await fetch(`${base}/bookings?room=filter%20room`)).json();
  assert.equal(listed[0].room, 'Filter Room');
});

test('rejects an empty or repeated room filter with 400', async () => {
  for (const query of ['?room=', '?room=%20', '?room=A&room=B']) {
    const response = await fetch(`${base}/bookings${query}`);
    assert.equal(response.status, 400, query);
    assert.match((await response.json()).error, /room/);
  }
});

test('answers 409 when the room name differs only in case', async () => {
  const body = (room) => JSON.stringify({
    room,
    title: 'Case',
    start: '2027-06-01T14:00:00+09:00',
    end: '2027-06-01T15:00:00+09:00',
  });
  assert.equal((await post(body('Case Room'))).status, 201);
  assert.equal((await post(body('case room'))).status, 409);
  assert.equal((await post(body('CASE ROOM'))).status, 409);
});

test('falls back to the defaults when the time zone and sender are empty', async () => {
  for (const empty of ['', '   ', undefined]) {
    const server = createApp({ timeZone: empty, from: empty });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/bookings`, {
        method: 'POST',
        body: JSON.stringify({
          room: 'A',
          title: 'Reading group',
          start: '2027-03-24T14:00:00+09:00',
          end: '2027-03-24T15:00:00+09:00',
        }),
      });
      assert.equal(response.status, 201);
      const { mail } = await response.json();
      assert.equal(mail.from, 'meetups@example.com');
      assert.equal(mail.text, 'Room A, 14:00-15:00 (Asia/Seoul)');
    } finally {
      server.close();
    }
  }
});

test('trims the time zone and sender', () => {
  assert.doesNotThrow(() => createApp({ timeZone: ' UTC ', from: ' a@example.com ' }));
});

test('refuses to start with an invalid time zone', () => {
  assert.throws(() => createApp({ timeZone: 'Nope/Zone' }), /invalid time zone: "Nope\/Zone"/);
});
