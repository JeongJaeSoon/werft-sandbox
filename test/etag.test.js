import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { etagOf, ifMatchAllows, ifNoneMatchMatches, parseIfMatch } from '../src/etag.js';
import { createApp } from '../src/server.js';
import { createFileStorage } from '../src/storage.js';
import { createStore } from '../src/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etag-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
const freshFile = () => {
  counter += 1;
  const dir = path.join(root, `case-${counter}`);
  fs.mkdirSync(dir);
  return path.join(dir, 'bookings.json');
};

const slot = (extra = {}) => ({
  room: 'A',
  title: 'Reading group',
  start: '2027-03-10T10:00:00+09:00',
  end: '2027-03-10T11:00:00+09:00',
  ...extra,
});
const series = (extra = {}) => ({
  ...slot(),
  frequency: 'weekly',
  count: 3,
  ...extra,
});

async function startApp(store) {
  const app = createApp({ store });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  return { base, port: app.address().port, close: () => { app.closeAllConnections(); app.close(); } };
}

// Starts an app, runs `body(server)` and always stops it.
async function withApp(store, body) {
  const server = await startApp(store);
  try {
    await body(server);
  } finally {
    server.close();
  }
}

const json = (base, method, url, body, headers = {}) => fetch(`${base}${url}`, {
  method,
  headers,
  body: body === undefined ? undefined : JSON.stringify(body),
});

const etagOfResponse = (response) => response.headers.get('etag');

// Sends a request with raw header lines, so that repeated, empty and odd header lines reach the server as
// they are. Resolves `{ status, headers, body }`.
function raw(port, method, target, headerLines, body) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(
        `${method} ${target} HTTP/1.1\r\n` +
        'Host: 127.0.0.1\r\n' +
        'Connection: close\r\n' +
        (body === undefined ? '' : `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n`) +
        headerLines.map((line) => `${line}\r\n`).join('') +
        '\r\n' +
        (body ?? ''),
      );
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { data += chunk; });
    socket.on('end', () => {
      const [head, ...rest] = data.split('\r\n\r\n');
      const lines = head.split('\r\n');
      const headers = new Map(lines.slice(1).map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]));
      let text = rest.join('\r\n\r\n');
      if (headers.get('transfer-encoding') === 'chunked') {
        let decoded = '';
        for (;;) {
          const size = parseInt(text, 16);
          if (!size) break;
          const start = text.indexOf('\r\n') + 2;
          decoded += text.slice(start, start + size);
          text = text.slice(start + size + 2);
        }
        text = decoded;
      }
      resolve({ status: Number(lines[0].split(' ')[1]), headers, body: text });
    });
    socket.on('error', reject);
  });
}

const sample = {
  id: 'b1',
  room: 'A',
  title: 'T',
  start: '2027-03-10T01:00:00.000Z',
  end: '2027-03-10T02:00:00.000Z',
  status: 'confirmed',
  createdAt: '2027-03-01T00:00:00.000Z',
};

// ---- etagOf -----------------------------------------------------------------

test('etagOf is a strong ETag: 16 bytes of SHA-256 in base64url, in double quotes', () => {
  const etag = etagOf(sample);
  assert.match(etag, /^"[A-Za-z0-9_-]{22}"$/);
  assert.equal(etag, etagOf({ ...sample }), 'the same booking gives the same ETag');
});

test('etagOf does not depend on the key order of its input or on fields it does not know', () => {
  const shuffled = {
    createdAt: sample.createdAt, status: sample.status, end: sample.end, start: sample.start,
    title: sample.title, room: sample.room, id: sample.id,
  };
  assert.equal(etagOf(shuffled), etagOf(sample));
  assert.equal(etagOf({ ...sample, extra: 1 }), etagOf(sample));
  assert.equal(etagOf({ ...sample, seriesId: undefined }), etagOf(sample));
});

test('etagOf changes with every field, a case-only room change and the presence of seriesId', () => {
  const base = etagOf(sample);
  const variants = [
    { id: 'b2' }, { room: 'a' }, { room: 'B' }, { title: 'U' }, { start: '2027-03-10T01:00:01.000Z' },
    { end: '2027-03-10T02:00:01.000Z' }, { status: 'cancelled' }, { createdAt: '2027-03-01T00:00:01.000Z' },
    { seriesId: 's1' },
  ];
  const seen = new Set([base]);
  for (const change of variants) seen.add(etagOf({ ...sample, ...change }));
  assert.equal(seen.size, variants.length + 1, 'every change gives another ETag');
  assert.notEqual(etagOf({ ...sample, seriesId: 's1' }), etagOf({ ...sample, seriesId: 's2' }));
});

test('etagOf hashes the fixed-order JSON, so a non-ASCII text counts by its UTF-8 bytes', () => {
  assert.notEqual(etagOf({ ...sample, title: '독서 모임' }), etagOf({ ...sample, title: '독서 모임 ' }));
  assert.notEqual(etagOf({ ...sample, title: '😀' }), etagOf({ ...sample, title: '😁' }));
});

// ---- parseIfMatch -----------------------------------------------------------

test('parseIfMatch: no header line is no condition', () => {
  assert.equal(parseIfMatch([]), undefined);
});

test('parseIfMatch accepts * and lists of entity-tags, also over repeated lines', () => {
  assert.deepEqual(parseIfMatch(['*']), { any: true });
  assert.deepEqual(parseIfMatch(['  *\t']), { any: true });
  assert.deepEqual(parseIfMatch(['"a"']), { tags: ['"a"'] });
  assert.deepEqual(parseIfMatch(['"a", "b"']), { tags: ['"a"', '"b"'] });
  assert.deepEqual(parseIfMatch(['"a","b" ,\t"c"']), { tags: ['"a"', '"b"', '"c"'] });
  assert.deepEqual(parseIfMatch(['"a"', '"b", "c"']), { tags: ['"a"', '"b"', '"c"'] });
  assert.deepEqual(parseIfMatch(['W/"a", "b"']), { tags: ['W/"a"', '"b"'] });
  assert.deepEqual(parseIfMatch(['""']), { tags: ['""'] }, 'an empty tag is still a tag');
});

test('parseIfMatch refuses anything that is not a list of entity-tags or *', () => {
  const invalid = [
    [''], ['   '], ['a'], ['"a'], ['a"'], ['"a" "b"'], ['"a"b'], ['"a",'], [', "a"'], ['"a",,"b"'], ['"a", '],
    ['W/a'], ['w/"a"'], ['W/ "a"'], ['* *'], ['**'], ['"a" *'], ['"a"\u0001'], ['"a b"'], ['"a"x"'],
    // Every repeated line is checked on its own: an empty line is not ignored.
    ['', '"a"'], ['"a"', ''], ['"a"', ' '], ['"a",', '"b"'], ['"a"', ', "b"'],
    // `*` only stands alone, in one line and across lines.
    ['*, "a"'], ['"a", *'], ['*', '"a"'], ['"a"', '*'], ['*', '*'], ['*, *'],
  ];
  for (const values of invalid) assert.equal(parseIfMatch(values), null, JSON.stringify(values));
});

test('ifMatchAllows: * matches, tags compare strongly, a weak tag never matches', () => {
  const etag = etagOf(sample);
  assert.equal(ifMatchAllows({ any: true }, etag), true);
  assert.equal(ifMatchAllows({ tags: [etag] }, etag), true);
  assert.equal(ifMatchAllows({ tags: ['"other"', etag] }, etag), true);
  assert.equal(ifMatchAllows({ tags: ['"other"'] }, etag), false);
  assert.equal(ifMatchAllows({ tags: [`W/${etag}`] }, etag), false);
  assert.equal(ifMatchAllows({ tags: [etag.toUpperCase()] }, etag), etag === etag.toUpperCase());
});

// ---- store ------------------------------------------------------------------

test('store: a false ifMatch is a 412 and changes nothing, for update and for cancel', () => {
  const store = createStore();
  const created = store.create(slot());
  const no = () => false;
  assert.throws(() => store.update(created.id, { title: 'New' }, { ifMatch: no }), { status: 412 });
  assert.throws(() => store.cancel(created.id, { ifMatch: no }), { status: 412 });
  assert.equal(store.get(created.id).title, 'Reading group');
  assert.equal(store.get(created.id).status, 'confirmed');
  assert.equal(store.update(created.id, { title: 'New' }, { ifMatch: () => true }).booking.title, 'New');
  assert.equal(store.cancel(created.id, { ifMatch: () => true }).status, 'cancelled');
});

test('store: the order is 404, then 412, then 409 (cancelled), then the body checks, then conflicts', () => {
  const store = createStore();
  const a = store.create(slot());
  const b = store.create(slot({ room: 'B' }));
  const no = () => false;
  assert.throws(() => store.update('missing', { title: 'x' }, { ifMatch: no }), { status: 404 });
  assert.throws(() => store.cancel('missing', { ifMatch: no }), { status: 404 });
  // 412 before the body is looked at
  assert.throws(() => store.update(a.id, { bogus: 1 }, { ifMatch: no }), { status: 412 });
  assert.throws(() => store.update(a.id, 'not an object', { ifMatch: no }), { status: 412 });
  // a cancelled booking with a condition that does not hold is 412, with one that holds it is 409
  store.cancel(b.id);
  assert.throws(() => store.update(b.id, { title: 'x' }, { ifMatch: no }), { status: 412 });
  assert.throws(() => store.update(b.id, { title: 'x' }, { ifMatch: () => true }), { status: 409 });
  // a condition that holds: the body is checked, then the conflicts
  assert.throws(() => store.update(a.id, { bogus: 1 }, { ifMatch: () => true }), { status: 400 });
  store.create(slot({ room: 'C' }));
  assert.throws(() => store.update(a.id, { room: 'C' }, { ifMatch: () => true }), { status: 409 });
});

test('store: the condition is evaluated on the stored booking, inside update and cancel', () => {
  const store = createStore();
  const created = store.create(slot());
  const seen = [];
  store.update(created.id, { title: 'New' }, { ifMatch: (booking) => { seen.push(booking.title); return true; } });
  store.cancel(created.id, { ifMatch: (booking) => { seen.push(booking.title); return true; } });
  assert.deepEqual(seen, ['Reading group', 'New']);
});

// ---- ETag headers -----------------------------------------------------------

test('GET /bookings/:id, POST, PATCH and DELETE carry the ETag of the booking they answer with', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    assert.equal(created.status, 201);
    assert.equal(etagOfResponse(created), etagOf(booking));

    const got = await json(base, 'GET', `/bookings/${booking.id}`);
    assert.equal(etagOfResponse(got), etagOf(await got.json()));
    assert.equal(etagOfResponse(got), etagOfResponse(created));

    const patched = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'New' });
    const patchedBody = await patched.json();
    assert.equal(etagOfResponse(patched), etagOf(patchedBody.booking));
    assert.notEqual(etagOfResponse(patched), etagOfResponse(created));

    const cancelled = await json(base, 'DELETE', `/bookings/${booking.id}`);
    const cancelledBody = await cancelled.json();
    assert.equal(cancelledBody.status, 'cancelled');
    assert.equal(etagOfResponse(cancelled), etagOf(cancelledBody));
    assert.notEqual(etagOfResponse(cancelled), etagOfResponse(patched));
    assert.equal(etagOfResponse(await json(base, 'GET', `/bookings/${booking.id}`)), etagOfResponse(cancelled));
  });
});

test('the existing headers stay on every answer that has an ETag', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    for (const response of [
      created,
      await json(base, 'GET', `/bookings/${booking.id}`),
      await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'New' }),
      await json(base, 'DELETE', `/bookings/${booking.id}`),
    ]) {
      assert.equal(response.headers.get('content-type'), 'application/json');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    }
  });
});

test('a PATCH that changes nothing keeps the ETag; a case-only room change renews it', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const same = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Reading group' });
    assert.equal(etagOfResponse(same), etagOfResponse(created));
    const renamed = await json(base, 'PATCH', `/bookings/${booking.id}`, { room: 'a' });
    assert.notEqual(etagOfResponse(renamed), etagOfResponse(created));
    const back = await json(base, 'PATCH', `/bookings/${booking.id}`, { room: 'A' });
    assert.equal(etagOfResponse(back), etagOfResponse(created), 'the same content gives the same ETag again');
  });
});

test('errors and the other endpoints have no ETag', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const unknown = await json(base, 'GET', '/bookings/missing');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.headers.get('etag'), null);
    const bad = await json(base, 'PATCH', `/bookings/${booking.id}`, { bogus: 1 });
    assert.equal(bad.status, 400);
    assert.equal(bad.headers.get('etag'), null);
    const conflict = await json(base, 'POST', '/bookings', slot());
    assert.equal(conflict.status, 409);
    assert.equal(conflict.headers.get('etag'), null);
    // the calendar file of one booking has its own ETag (see the .ics tests below), the other lists do not
    for (const url of ['/bookings', '/bookings.csv', '/bookings.ics', '/rooms']) {
      assert.equal((await json(base, 'GET', url)).headers.get('etag'), null, url);
    }
    const recurring = await json(base, 'POST', '/bookings/recurring', series({ room: 'R' }));
    assert.equal(recurring.status, 201);
    assert.equal(recurring.headers.get('etag'), null);
  });
});

test('the ETag of a booking does not change with a restart, and a stale one is refused after it', async () => {
  const file = freshFile();
  let etag;
  let id;
  await withApp(createStore({ dataFile: file }), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    etag = etagOfResponse(created);
    id = (await created.json()).booking.id;
    await json(base, 'PATCH', `/bookings/${id}`, { title: 'Second' });
  });
  await withApp(createStore({ dataFile: file }), async ({ base }) => {
    const got = await json(base, 'GET', `/bookings/${id}`);
    assert.notEqual(etagOfResponse(got), etag);
    const stale = await json(base, 'PATCH', `/bookings/${id}`, { title: 'Third' }, { 'If-Match': etag });
    assert.equal(stale.status, 412);
    const fresh = await json(base, 'PATCH', `/bookings/${id}`, { title: 'Third' }, { 'If-Match': etagOfResponse(got) });
    assert.equal(fresh.status, 200);
  });
});

// ---- If-Match on PATCH and DELETE -------------------------------------------

test('PATCH with a matching If-Match works and its new ETag can be used for the next PATCH', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const first = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'One' }, { 'If-Match': etagOfResponse(created) });
    assert.equal(first.status, 200);
    const second = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Two' }, { 'If-Match': etagOfResponse(first) });
    assert.equal(second.status, 200);
    const stale = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Three' }, { 'If-Match': etagOfResponse(first) });
    assert.equal(stale.status, 412);
    assert.deepEqual(await stale.json(), { error: 'the booking was changed since it was read; read it again and retry' });
    assert.equal(stale.headers.get('etag'), null);
    assert.equal((await (await json(base, 'GET', `/bookings/${booking.id}`)).json()).title, 'Two');
  });
});

test('a stale If-Match on PATCH does not overwrite a change made in between', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Other client' })).status, 200);
    const lost = await json(base, 'PATCH', `/bookings/${booking.id}`, { room: 'B' }, { 'If-Match': etag });
    assert.equal(lost.status, 412);
    const now = await (await json(base, 'GET', `/bookings/${booking.id}`)).json();
    assert.equal(now.title, 'Other client');
    assert.equal(now.room, 'A');
  });
});

test('DELETE with a matching If-Match cancels; a stale one is 412 and keeps the booking confirmed', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Moved on' });
    const stale = await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': etag });
    assert.equal(stale.status, 412);
    assert.equal((await (await json(base, 'GET', `/bookings/${booking.id}`)).json()).status, 'confirmed');
    const current = etagOfResponse(await json(base, 'GET', `/bookings/${booking.id}`));
    const done = await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': current });
    assert.equal(done.status, 200);
    assert.equal((await done.json()).status, 'cancelled');
  });
});

test('retrying a DELETE with the old ETag after it worked is 412; without If-Match it is still 200', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const first = await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': etag });
    assert.equal(first.status, 200);
    const retry = await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': etag });
    assert.equal(retry.status, 412);
    const withNew = await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': etagOfResponse(first) });
    assert.equal(withNew.status, 200, 'with the current ETag the repeat is the usual idempotent answer');
    assert.equal((await json(base, 'DELETE', `/bookings/${booking.id}`)).status, 200);
  });
});

test('without If-Match PATCH and DELETE behave as before', async () => {
  await withApp(createStore(), async ({ base }) => {
    const { booking } = await (await json(base, 'POST', '/bookings', slot())).json();
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'New' })).status, 200);
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, {})).status, 400);
    assert.equal((await json(base, 'DELETE', `/bookings/${booking.id}`)).status, 200);
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'x' })).status, 409);
  });
});

test('If-Match: * passes for an existing booking (also a cancelled one on DELETE); a list passes when one tag matches', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'A' }, { 'If-Match': '*' })).status, 200);
    const list = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'B' }, { 'If-Match': `"x", ${etag}, "y"` });
    assert.equal(list.status, 412, 'the list has only the old ETag, and the booking has changed since');
    const current = etagOfResponse(await json(base, 'GET', `/bookings/${booking.id}`));
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'B' }, { 'If-Match': `"x", ${current}, "y"` })).status, 200);
    assert.equal((await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': '*' })).status, 200);
    assert.equal((await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': '*' })).status, 200);
  });
});

test('a weak tag, another booking\'s ETag and a made-up tag are 412', async () => {
  await withApp(createStore(), async ({ base }) => {
    const a = await json(base, 'POST', '/bookings', slot());
    const b = await json(base, 'POST', '/bookings', slot({ room: 'B' }));
    const { booking } = await a.json();
    for (const value of [`W/${etagOfResponse(a)}`, etagOfResponse(b), '"nope"', '""']) {
      const response = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'x' }, { 'If-Match': value });
      assert.equal(response.status, 412, value);
      assert.equal((await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': value })).status, 412, value);
    }
    assert.equal((await (await json(base, 'GET', `/bookings/${booking.id}`)).json()).title, 'Reading group');
  });
});

test('a malformed If-Match is 400 on PATCH and DELETE, before the body is read and before the lookup', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const { booking } = await (await json(base, 'POST', '/bookings', slot())).json();
    for (const value of ['abc', '"a', '"a",', ', "a"', '"a" "b"', '*, "a"', 'W/a']) {
      const patch = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'x' }, { 'If-Match': value });
      assert.equal(patch.status, 400, value);
      assert.deepEqual(await patch.json(), { error: 'If-Match must be * or a list of entity-tags' });
      assert.equal((await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': value })).status, 400, value);
      // an unknown booking and a broken JSON body: the header is judged first
      assert.equal((await json(base, 'PATCH', '/bookings/missing', { title: 'x' }, { 'If-Match': value })).status, 400, value);
    }
    const brokenBody = await raw(port, 'PATCH', `/bookings/${booking.id}`, ['If-Match: abc'], '{not json');
    assert.equal(brokenBody.status, 400);
    assert.match(brokenBody.body, /If-Match/);
    const emptyValue = await raw(port, 'DELETE', `/bookings/${booking.id}`, ['If-Match:']);
    assert.equal(emptyValue.status, 400);
    assert.equal((await (await json(base, 'GET', `/bookings/${booking.id}`)).json()).status, 'confirmed');
  });
});

test('the order of the answers over HTTP: If-Match syntax, JSON, 404, 412, 409, body checks, conflict', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const a = await json(base, 'POST', '/bookings', slot());
    const { booking } = await a.json();
    const etag = etagOfResponse(a);
    const b = (await (await json(base, 'POST', '/bookings', slot({ room: 'B' }))).json()).booking;
    const stale = { 'If-Match': '"stale"' };
    // syntax of the header, then the body is read (JSON syntax 400), then the store
    assert.equal((await raw(port, 'PATCH', `/bookings/${booking.id}`, ['If-Match: "stale"'], '{not json')).status, 400);
    const big = await raw(port, 'PATCH', `/bookings/${booking.id}`, ['If-Match: "stale"'], JSON.stringify({ title: 'x'.repeat(20_000) }));
    assert.equal(big.status, 413);
    // 404 before 412
    assert.equal((await json(base, 'PATCH', '/bookings/missing', { title: 'x' }, stale)).status, 404);
    assert.equal((await json(base, 'DELETE', '/bookings/missing', undefined, stale)).status, 404);
    // 412 before the body is validated
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { bogus: 1 }, stale)).status, 412);
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, [1], stale)).status, 412);
    // with a matching condition the usual checks follow: 400, then the conflict 409
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { bogus: 1 }, { 'If-Match': etag })).status, 400);
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, [1], { 'If-Match': etag })).status, 400);
    const conflict = await json(base, 'PATCH', `/bookings/${booking.id}`, { room: 'B' }, { 'If-Match': etag });
    assert.equal(conflict.status, 409);
    // cancelled: 412 for a stale tag, 409 for the current one
    const cancelled = await json(base, 'DELETE', `/bookings/${b.id}`);
    assert.equal((await json(base, 'PATCH', `/bookings/${b.id}`, { title: 'x' }, stale)).status, 412);
    assert.equal((await json(base, 'PATCH', `/bookings/${b.id}`, { title: 'x' }, { 'If-Match': etagOfResponse(cancelled) })).status, 409);
  });
});

test('repeated If-Match lines are one list: the matching tag may be on any line (real HTTP server)', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}`;
    let etag = etagOfResponse(created);
    const cases = (tag) => [
      [`If-Match: "x"`, `If-Match: ${tag}`],
      [`If-Match: ${tag}`, 'If-Match: "y"'],
      [`If-Match: "x", "y"`, `If-Match: ${tag}`, 'If-Match: W/"z"'],
    ];
    let round = 0;
    for (const index of [0, 1, 2]) {
      round += 1;
      const lines = cases(etag)[index];
      const ok = await raw(port, 'PATCH', target, lines, JSON.stringify({ title: `Round ${round}` }));
      assert.equal(ok.status, 200, lines.join(' | '));
      const newEtag = ok.headers.get('etag');
      assert.notEqual(newEtag, etag);
      // the old tag no longer matches, on any line
      const stale = await raw(port, 'PATCH', target, [`If-Match: "x"`, `If-Match: ${etag}`], JSON.stringify({ title: 'Lost' }));
      assert.equal(stale.status, 412);
      etag = newEtag;
    }
    // without a matching tag on any line: 412
    const none = await raw(port, 'PATCH', target, ['If-Match: "x"', 'If-Match: "y"'], JSON.stringify({ title: 'Lost' }));
    assert.equal(none.status, 412);
    // the same over DELETE
    const del = await raw(port, 'DELETE', target, ['If-Match: "x"', `If-Match: ${etag}`]);
    assert.equal(del.status, 200);
    assert.equal(JSON.parse(del.body).status, 'cancelled');
    assert.equal((await (await json(base, 'GET', target)).json()).title, 'Round 3');
  });
});

test('repeated If-Match lines: an empty line, an empty item or * together with a tag is 400 (real HTTP server)', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}`;
    const etag = etagOfResponse(created);
    const bad = [
      ['If-Match: ', `If-Match: ${etag}`],
      [`If-Match: ${etag}`, 'If-Match: '],
      [`If-Match: ${etag}, `],
      [`If-Match: , ${etag}`],
      [`If-Match: ${etag},`, 'If-Match: "b"'],
      [`If-Match: ${etag}`, 'If-Match: , "b"'],
      ['If-Match: *', `If-Match: ${etag}`],
      [`If-Match: ${etag}`, 'If-Match: *'],
      ['If-Match: *', 'If-Match: *'],
      [`If-Match: *, ${etag}`],
      ['If-Match: *', 'If-Match:'],
    ];
    for (const lines of bad) {
      const patch = await raw(port, 'PATCH', target, lines, JSON.stringify({ title: 'Lost' }));
      assert.equal(patch.status, 400, lines.join(' | '));
      const del = await raw(port, 'DELETE', target, lines);
      assert.equal(del.status, 400, lines.join(' | '));
      assert.match(patch.body, /If-Match must be/);
    }
    const now = await (await json(base, 'GET', target)).json();
    assert.equal(now.title, 'Reading group');
    assert.equal(now.status, 'confirmed');
    // the same list in one valid line and a single `*` line still work
    assert.equal((await raw(port, 'PATCH', target, ['If-Match: *'], JSON.stringify({ title: 'Star' }))).status, 200);
  });
});

test('If-Match is ignored on GET, and If-None-Match is not evaluated on PATCH and DELETE', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const odd = await json(base, 'GET', `/bookings/${booking.id}`, undefined, { 'If-Match': 'garbage' });
    assert.equal(odd.status, 200);
    const patch = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'New' }, { 'If-None-Match': etag });
    assert.equal(patch.status, 200, 'no 304 on PATCH');
    const del = await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-None-Match': '*' });
    assert.equal(del.status, 200, 'no 304 on DELETE');
  });
});

// ---- If-None-Match on GET /bookings/:id ---------------------------------------

test('ifNoneMatchMatches: * matches, the comparison is weak (W/ ignored on the tag), a made-up tag does not', () => {
  const etag = etagOf(sample);
  assert.equal(ifNoneMatchMatches({ any: true }, etag), true);
  assert.equal(ifNoneMatchMatches({ tags: [etag] }, etag), true);
  assert.equal(ifNoneMatchMatches({ tags: [`W/${etag}`] }, etag), true, 'a weak tag matches the strong ETag');
  assert.equal(ifNoneMatchMatches({ tags: ['"other"', `W/${etag}`] }, etag), true);
  assert.equal(ifNoneMatchMatches({ tags: ['"other"'] }, etag), false);
  assert.equal(ifNoneMatchMatches({ tags: ['W/"other"'] }, etag), false);
  assert.equal(ifNoneMatchMatches({ tags: ['""'] }, etag), false);
  // a weak `etag` argument is compared without its W/ prefix too, on both sides
  assert.equal(ifNoneMatchMatches({ tags: [etag] }, `W/${etag}`), true);
  assert.equal(ifNoneMatchMatches({ tags: [`W/${etag}`] }, `W/${etag}`), true);
  assert.equal(ifNoneMatchMatches({ tags: ['"other"'] }, `W/${etag}`), false);
});

test('parseIfMatch reads If-None-Match lines with the same strict grammar', () => {
  assert.deepEqual(parseIfMatch(['*']), { any: true });
  assert.deepEqual(parseIfMatch(['"a"', 'W/"b", "c"']), { tags: ['"a"', 'W/"b"', '"c"'] });
  assert.equal(parseIfMatch(['', '"a"']), null);
  assert.equal(parseIfMatch(['*', '"a"']), null);
});

test('GET /bookings/:id with a matching If-None-Match is 304: empty body, ETag and the two headers, no Content-Type', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const target = `/bookings/${booking.id}`;
    const response = await json(base, 'GET', target, undefined, { 'If-None-Match': etag });
    assert.equal(response.status, 304);
    assert.equal(await response.text(), '');
    assert.equal(response.headers.get('etag'), etag);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('content-type'), null);
    // the same over the raw socket: nothing after the head
    const rawAnswer = await raw(port, 'GET', target, [`If-None-Match: ${etag}`]);
    assert.equal(rawAnswer.status, 304);
    assert.equal(rawAnswer.body, '');
    assert.equal(rawAnswer.headers.has('content-type'), false);
    assert.equal(rawAnswer.headers.get('etag'), etag);
  });
});

test('GET /bookings/:id: a weak W/ tag of the current ETag is 304 too, and a match inside a list is 304', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const target = `/bookings/${booking.id}`;
    const weak = await raw(port, 'GET', target, [`If-None-Match: W/${etag}`]);
    assert.equal(weak.status, 304);
    assert.equal(weak.body, '');
    const list = await raw(port, 'GET', target, [`If-None-Match: "x", "y", ${etag}`]);
    assert.equal(list.status, 304);
    const listWeak = await json(base, 'GET', target, undefined, { 'If-None-Match': `"x", W/"y"` });
    assert.equal(listWeak.status, 200, 'no match gives 200');
  });
});

test('GET /bookings/:id with * is 304 for an existing booking, also a cancelled one; an unknown id with * is 404', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}`;
    const star = await json(base, 'GET', target, undefined, { 'If-None-Match': '*' });
    assert.equal(star.status, 304);
    assert.equal(await star.text(), '');
    assert.equal(star.headers.get('etag'), etagOfResponse(created));
    await json(base, 'DELETE', target);
    const cancelled = await json(base, 'GET', target, undefined, { 'If-None-Match': '*' });
    assert.equal(cancelled.status, 304, 'a cancelled booking exists too');
    const missing = await json(base, 'GET', '/bookings/nope', undefined, { 'If-None-Match': '*' });
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'booking not found' });
  });
});

test('GET /bookings/:id that does not match is 200 with the JSON body and the current ETag', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const target = `/bookings/${booking.id}`;
    const stale = await json(base, 'GET', target, undefined, { 'If-None-Match': '"stale"' });
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get('etag'), etag);
    assert.equal(stale.headers.get('content-type'), 'application/json');
    assert.equal((await stale.json()).id, booking.id);
    const noHeader = await json(base, 'GET', target);
    assert.equal(noHeader.status, 200);
  });
});

test('after PATCH and DELETE the old ETag is 200 with the new ETag, and the new one is 304', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}`;
    const oldEtag = etagOfResponse(created);
    const patch = await json(base, 'PATCH', target, { title: 'Moved' });
    const newEtag = etagOfResponse(patch);
    assert.notEqual(newEtag, oldEtag);
    const afterPatch = await json(base, 'GET', target, undefined, { 'If-None-Match': oldEtag });
    assert.equal(afterPatch.status, 200);
    assert.equal(afterPatch.headers.get('etag'), newEtag);
    assert.equal((await afterPatch.json()).title, 'Moved');
    assert.equal((await json(base, 'GET', target, undefined, { 'If-None-Match': newEtag })).status, 304);
    await json(base, 'DELETE', target);
    const afterDelete = await raw(port, 'GET', target, [`If-None-Match: ${newEtag}`]);
    assert.equal(afterDelete.status, 200, 'the status change renewed the ETag');
    const cancelledEtag = afterDelete.headers.get('etag');
    assert.notEqual(cancelledEtag, newEtag);
    const cancelled = JSON.parse(afterDelete.body);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal((await raw(port, 'GET', target, [`If-None-Match: ${cancelledEtag}`])).status, 304);
  });
});

test('repeated If-None-Match lines are one list: the match may be on any line (real HTTP server)', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const target = `/bookings/${booking.id}`;
    for (const lines of [
      [`If-None-Match: "x"`, `If-None-Match: ${etag}`],
      [`If-None-Match: ${etag}`, 'If-None-Match: "y"'],
      ['If-None-Match: "x", "y"', `If-None-Match: W/${etag}`],
    ]) {
      const answer = await raw(port, 'GET', target, lines);
      assert.equal(answer.status, 304, lines.join(' | '));
      assert.equal(answer.body, '');
    }
    const none = await raw(port, 'GET', target, ['If-None-Match: "x"', 'If-None-Match: "y"']);
    assert.equal(none.status, 200);
  });
});

test('repeated If-None-Match lines: an empty line, an empty item or * together with a tag is 400, also for an unknown id', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const target = `/bookings/${booking.id}`;
    const bad = [
      ['If-None-Match: ', `If-None-Match: ${etag}`],
      [`If-None-Match: ${etag}`, 'If-None-Match: '],
      [`If-None-Match: ${etag}, `],
      [`If-None-Match: , ${etag}`],
      [`If-None-Match: ${etag},`, 'If-None-Match: "b"'],
      ['If-None-Match: *', `If-None-Match: ${etag}`],
      [`If-None-Match: ${etag}`, 'If-None-Match: *'],
      [`If-None-Match: *, ${etag}`],
      ['If-None-Match: a'],
    ];
    for (const lines of bad) {
      const answer = await raw(port, 'GET', target, lines);
      assert.equal(answer.status, 400, lines.join(' | '));
      assert.match(answer.body, /If-None-Match must be/);
      // the syntax is checked before the lookup: an unknown id with a bad header is still 400
      const unknown = await raw(port, 'GET', '/bookings/nope', lines);
      assert.equal(unknown.status, 400, `unknown id: ${lines.join(' | ')}`);
    }
    // a single * line and a single valid list line still work
    assert.equal((await raw(port, 'GET', target, ['If-None-Match: *'])).status, 304);
  });
});

test('If-None-Match is not evaluated on the lists, the exports or the other GET endpoints', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const lines = [`If-None-Match: *`, `If-None-Match: ${etag}`];
    const list = await raw(port, 'GET', '/bookings', lines);
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(list.body)[0].id, booking.id);
    assert.equal((await raw(port, 'GET', '/bookings.csv', lines)).status, 200);
    assert.equal((await raw(port, 'GET', '/bookings.ics', lines)).status, 200);
    assert.equal((await raw(port, 'GET', '/rooms', lines)).status, 200);
    // a malformed If-None-Match on a list is ignored too (the list has no ETag condition)
    assert.equal((await raw(port, 'GET', '/bookings', ['If-None-Match: a'])).status, 200);
  });
});

test('other endpoints ignore If-Match: recurring, series, prune, lists and exports', async () => {
  await withApp(createStore(), async ({ base }) => {
    const bad = { 'If-Match': '"never"' };
    const recurring = await json(base, 'POST', '/bookings/recurring', series(), bad);
    assert.equal(recurring.status, 201);
    const { seriesId } = await recurring.json();
    const garbage = { 'If-Match': 'garbage' };
    assert.equal((await json(base, 'PATCH', `/bookings/series/${seriesId}`, { title: 'Renamed' }, bad)).status, 200);
    assert.equal((await json(base, 'PATCH', `/bookings/series/${seriesId}`, { title: 'Renamed again' }, garbage)).status, 200);
    assert.equal((await json(base, 'POST', '/bookings/prune', { before: '2020-01-01T00:00:00Z', dryRun: true }, garbage)).status, 200);
    for (const url of ['/bookings', '/bookings.csv', '/bookings.ics', '/rooms']) {
      assert.equal((await json(base, 'GET', url, undefined, garbage)).status, 200, url);
    }
    assert.equal((await json(base, 'DELETE', `/bookings/series/${seriesId}`, undefined, bad)).status, 200);
  });
});

// ---- Idempotency-Key --------------------------------------------------------

test('a retry of POST gets the ETag of the stored answer, also after PATCH and DELETE changed the booking', async () => {
  await withApp(createStore(), async ({ base }) => {
    const key = { 'Idempotency-Key': 'etag-replay-1' };
    const first = await json(base, 'POST', '/bookings', slot(), key);
    const firstBody = await first.json();
    const { booking } = firstBody;
    const firstEtag = etagOfResponse(first);
    assert.equal(first.status, 201);

    const replay = await json(base, 'POST', '/bookings', slot(), key);
    assert.equal(etagOfResponse(replay), firstEtag);
    assert.deepEqual(await replay.json(), firstBody);

    const patched = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Changed' });
    assert.notEqual(etagOfResponse(patched), firstEtag);
    const afterPatch = await json(base, 'POST', '/bookings', slot(), key);
    assert.equal(afterPatch.status, 201);
    assert.equal(etagOfResponse(afterPatch), firstEtag, 'the ETag belongs to the stored answer, not to the booking now');
    assert.deepEqual(await afterPatch.json(), firstBody);
    // that ETag is stale now, so it cannot be used to overwrite the change
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Lost' }, { 'If-Match': firstEtag })).status, 412);

    await json(base, 'DELETE', `/bookings/${booking.id}`);
    const afterDelete = await json(base, 'POST', '/bookings', slot(), key);
    assert.equal(etagOfResponse(afterDelete), firstEtag);
    assert.equal((await afterDelete.json()).booking.status, 'confirmed');
    assert.notEqual(etagOfResponse(await json(base, 'GET', `/bookings/${booking.id}`)), firstEtag);
  });
});

test('the replayed ETag survives a restart and stays equal to the ETag of the first 201', async () => {
  const file = freshFile();
  const key = { 'Idempotency-Key': 'etag-replay-restart' };
  let firstEtag;
  let id;
  await withApp(createStore({ dataFile: file }), async ({ base }) => {
    const first = await json(base, 'POST', '/bookings', slot(), key);
    firstEtag = etagOfResponse(first);
    id = (await first.json()).booking.id;
    await json(base, 'PATCH', `/bookings/${id}`, { title: 'After' });
  });
  await withApp(createStore({ dataFile: file }), async ({ base }) => {
    const replay = await json(base, 'POST', '/bookings', slot(), key);
    assert.equal(replay.status, 201);
    assert.equal(etagOfResponse(replay), firstEtag);
    assert.notEqual(etagOfResponse(await json(base, 'GET', `/bookings/${id}`)), firstEtag);
  });
});

test('a POST with a key whose record was not kept still has the ETag of its answer', async () => {
  await withApp(createStore({ maxIdempotencyBytes: 10 }), async ({ base }) => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const response = await json(base, 'POST', '/bookings', slot(), { 'Idempotency-Key': 'too-big-for-the-limit' });
      assert.equal(response.status, 201);
      assert.equal(etagOfResponse(response), etagOf((await response.json()).booking));
    } finally {
      console.warn = warn;
    }
  });
});

// ---- Series -----------------------------------------------------------------

test('a series update and a series cancel renew the ETag of the changed occurrences only', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings/recurring', series());
    const { seriesId, bookings } = await created.json();
    const etags = async () => {
      const map = {};
      for (const item of bookings) map[item.id] = etagOfResponse(await json(base, 'GET', `/bookings/${item.id}`));
      return map;
    };
    const before = await etags();
    assert.equal(new Set(Object.values(before)).size, 3);
    assert.equal(bookings.every((item) => item.seriesId === seriesId), true);
    // the second and third occurrences end after `from`
    const from = encodeURIComponent(bookings[1].start);
    const updated = await json(base, 'PATCH', `/bookings/series/${seriesId}?from=${from}`, { title: 'Renamed' });
    assert.equal(updated.status, 200);
    const afterUpdate = await etags();
    assert.equal(afterUpdate[bookings[0].id], before[bookings[0].id], 'kept occurrence');
    assert.notEqual(afterUpdate[bookings[1].id], before[bookings[1].id]);
    assert.notEqual(afterUpdate[bookings[2].id], before[bookings[2].id]);
    // an update with the same values changes nothing
    await json(base, 'PATCH', `/bookings/series/${seriesId}?from=${from}`, { title: 'Renamed' });
    assert.deepEqual(await etags(), afterUpdate);
    // an old ETag of a changed occurrence is refused on the single booking
    const stale = await json(base, 'PATCH', `/bookings/${bookings[1].id}`, { title: 'Lost' }, { 'If-Match': before[bookings[1].id] });
    assert.equal(stale.status, 412);
    const ok = await json(base, 'PATCH', `/bookings/${bookings[1].id}`, { title: 'Single' }, { 'If-Match': afterUpdate[bookings[1].id] });
    assert.equal(ok.status, 200);
    // cancelling the series changes the status of the occurrences and so their ETag
    await json(base, 'DELETE', `/bookings/series/${seriesId}`);
    const afterCancel = await etags();
    for (const item of bookings) assert.notEqual(afterCancel[item.id], afterUpdate[item.id]);
    assert.equal(etagOfResponse(await json(base, 'GET', `/bookings/${bookings[0].id}`)), etagOf({ ...bookings[0], title: bookings[0].title, status: 'cancelled' }));
  });
});

// ---- Prune ------------------------------------------------------------------

test('a pruned booking is 404 for GET, PATCH and DELETE, also with If-Match', async () => {
  let time = Date.parse('2027-03-01T00:00:00Z');
  const store = createStore({ now: () => time });
  await withApp(store, async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot({ start: '2027-03-10T10:00:00+09:00', end: '2027-03-10T11:00:00+09:00' }));
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    time = Date.parse('2027-03-11T00:00:00Z');
    const cancelled = await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': etag });
    assert.equal(cancelled.status, 200);
    time = Date.parse('2027-04-20T00:00:00Z');
    const pruned = await json(base, 'POST', '/bookings/prune', { before: '2027-04-01T00:00:00Z' });
    assert.equal((await pruned.json()).matched, 1);
    assert.equal((await json(base, 'GET', `/bookings/${booking.id}`)).status, 404);
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'x' }, { 'If-Match': etagOfResponse(cancelled) })).status, 404);
    assert.equal((await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': '*' })).status, 404);
  });
});

// ---- A failed save ----------------------------------------------------------

function failingStore(file) {
  const state = { armed: false };
  const failing = {
    ...fs,
    renameSync(...args) {
      if (state.armed) throw Object.assign(new Error('disk trouble'), { code: 'EIO' });
      return fs.renameSync(...args);
    },
  };
  return { state, store: createStore({ storage: createFileStorage(file, { fs: failing }) }) };
}

test('a failed save after a matching If-Match is 500 without an ETag and changes nothing', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { state, store } = failingStore(freshFile());
  await withApp(store, async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    state.armed = true;
    const patch = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'New' }, { 'If-Match': etag });
    assert.equal(patch.status, 500);
    assert.equal(patch.headers.get('etag'), null);
    const del = await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': etag });
    assert.equal(del.status, 500);
    assert.equal(del.headers.get('etag'), null);
    state.armed = false;
    const got = await json(base, 'GET', `/bookings/${booking.id}`);
    assert.equal(etagOfResponse(got), etag, 'the booking and its ETag are as before');
    const retry = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'New' }, { 'If-Match': etag });
    assert.equal(retry.status, 200);
  });
});

test('a stale If-Match is 412 even when the disk is failing: nothing is saved', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { state, store } = failingStore(freshFile());
  await withApp(store, async ({ base }) => {
    const { booking } = await (await json(base, 'POST', '/bookings', slot())).json();
    state.armed = true;
    assert.equal((await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'x' }, { 'If-Match': '"stale"' })).status, 412);
    assert.equal((await json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': '"stale"' })).status, 412);
  });
});

test('two clients that read the same ETag: the first PATCH wins, the second one is 412', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const results = await Promise.all([
      json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Client one' }, { 'If-Match': etag }),
      json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Client two' }, { 'If-Match': etag }),
      json(base, 'DELETE', `/bookings/${booking.id}`, undefined, { 'If-Match': etag }),
    ]);
    const statuses = results.map((response) => response.status).sort();
    assert.deepEqual(statuses, [200, 412, 412], 'exactly one request got through');
  });
});

// HEAD /bookings/:id answers like GET /bookings/:id with the same checks and headers, but never with a body.
test('HEAD /bookings/:id is 200 with the GET headers, an empty body and the GET length', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}`;
    const get = await json(base, 'GET', target);
    const getText = await get.text();
    const head = await json(base, 'HEAD', target);
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal(head.headers.get('etag'), etagOfResponse(get));
    assert.equal(head.headers.get('content-type'), 'application/json');
    assert.equal(head.headers.get('content-type'), get.headers.get('content-type'));
    assert.equal(head.headers.get('cache-control'), 'no-store');
    assert.equal(head.headers.get('x-content-type-options'), 'nosniff');
    // over the raw socket: the head has the GET length and nothing follows it
    const rawHead = await raw(port, 'HEAD', target, []);
    assert.equal(rawHead.status, 200);
    assert.equal(rawHead.body, '');
    assert.equal(rawHead.headers.get('content-length'), String(Buffer.byteLength(getText)));
    assert.equal(rawHead.headers.get('etag'), etagOfResponse(get));
  });
});

test('HEAD /bookings/:id with If-None-Match: strong, weak and * are 304 with an empty body', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const target = `/bookings/${booking.id}`;
    for (const value of [etag, `W/${etag}`, '*', `"made-up", ${etag}`]) {
      const response = await json(base, 'HEAD', target, undefined, { 'If-None-Match': value });
      assert.equal(response.status, 304, value);
      assert.equal(await response.text(), '', value);
      assert.equal(response.headers.get('etag'), etag, value);
      assert.equal(response.headers.get('content-type'), null, value);
      assert.equal(response.headers.get('cache-control'), 'no-store', value);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', value);
    }
    const rawAnswer = await raw(port, 'HEAD', target, [`If-None-Match: ${etag}`]);
    assert.equal(rawAnswer.status, 304);
    assert.equal(rawAnswer.body, '');
    assert.equal(rawAnswer.headers.has('content-type'), false);
  });
});

test('HEAD /bookings/:id that does not match If-None-Match is 200 with an empty body and the current ETag', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const etag = etagOfResponse(created);
    const response = await json(base, 'HEAD', `/bookings/${booking.id}`, undefined, { 'If-None-Match': '"made-up"' });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '');
    assert.equal(response.headers.get('etag'), etag);
    // after a change the old ETag no longer matches, and the new one does
    const patched = await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Changed' });
    const newEtag = etagOfResponse(patched);
    assert.equal((await json(base, 'HEAD', `/bookings/${booking.id}`, undefined, { 'If-None-Match': etag })).status, 200);
    assert.equal((await json(base, 'HEAD', `/bookings/${booking.id}`, undefined, { 'If-None-Match': newEtag })).status, 304);
  });
});

test('HEAD /bookings/:id for an unknown id is 404 with an empty body, and a malformed If-None-Match is 400 with an empty body', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const missing = await json(base, 'HEAD', '/bookings/no-such-id');
    assert.equal(missing.status, 404);
    assert.equal(await missing.text(), '');
    const rawMissing = await raw(port, 'HEAD', '/bookings/no-such-id', []);
    assert.equal(rawMissing.status, 404);
    assert.equal(rawMissing.body, '');
    // the syntax of If-None-Match is checked before the lookup, so this is 400 even for an unknown id
    const malformed = await json(base, 'HEAD', `/bookings/${booking.id}`, undefined, { 'If-None-Match': 'not-quoted' });
    assert.equal(malformed.status, 400);
    assert.equal(await malformed.text(), '');
    const rawMalformed = await raw(port, 'HEAD', '/bookings/no-such-id', ['If-None-Match: not-quoted']);
    assert.equal(rawMalformed.status, 400);
    assert.equal(rawMalformed.body, '');
    // a malformed percent escape is 400 as well
    const badEscape = await json(base, 'HEAD', '/bookings/%E0%A4%A');
    assert.equal(badEscape.status, 400);
    assert.equal(await badEscape.text(), '');
  });
});

test('HEAD is only for GET /bookings/:id and GET /bookings/:id.ics: other paths stay 404', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    for (const target of ['/bookings', '/bookings.csv', '/bookings.ics', '/rooms', '/bookings/series/x']) {
      const response = await json(base, 'HEAD', target);
      assert.equal(response.status, 404, target);
      assert.equal(await response.text(), '', target);
    }
    // the calendar file of one booking answers HEAD like GET (see the .ics tests below)
    assert.equal((await json(base, 'HEAD', `/bookings/${booking.id}.ics`)).status, 200);
  });
});

test('HEAD /bookings/:id on a cancelled booking: 200 with its ETag and length, and 304 for a match or *', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}`;
    const cancelled = await json(base, 'DELETE', target);
    const etag = etagOfResponse(cancelled);
    const getText = await (await json(base, 'GET', target)).text();
    const head = await json(base, 'HEAD', target);
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal(head.headers.get('etag'), etag);
    const rawHead = await raw(port, 'HEAD', target, []);
    assert.equal(rawHead.status, 200);
    assert.equal(rawHead.body, '');
    assert.equal(rawHead.headers.get('content-length'), String(Buffer.byteLength(getText)));
    assert.equal(rawHead.headers.get('etag'), etag);
    for (const value of [etag, '*']) {
      const response = await json(base, 'HEAD', target, undefined, { 'If-None-Match': value });
      assert.equal(response.status, 304, value);
      assert.equal(await response.text(), '', value);
      assert.equal(response.headers.get('etag'), etag, value);
    }
  });
});

// ---- The calendar file of one booking: GET and HEAD /bookings/:id.ics ------------------

// The ETag the calendar file must have: the first 16 bytes of the SHA-256 of its UTF-8 text, in base64url.
const icsEtagOf = (text) => `"${createHash('sha256').update(text, 'utf8').digest().subarray(0, 16).toString('base64url')}"`;
const ICS_TYPE = 'text/calendar; charset=utf-8';
const ICS_DISPOSITION = 'attachment; filename="booking.ics"';

test('the calendar file of one booking has its own strong ETag: the hash of its text, never the JSON ETag', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const jsonEtag = etagOfResponse(await json(base, 'GET', `/bookings/${booking.id}`));
    const got = await raw(port, 'GET', `/bookings/${booking.id}.ics`, []);
    assert.equal(got.status, 200);
    const icsEtag = got.headers.get('etag');
    assert.equal(icsEtag, icsEtagOf(got.body));
    assert.match(icsEtag, /^"[A-Za-z0-9_-]{22}"$/, 'a strong tag: no W/ prefix');
    assert.notEqual(icsEtag, jsonEtag);
    assert.equal(got.headers.get('content-type'), ICS_TYPE);
    assert.equal(got.headers.get('content-disposition'), ICS_DISPOSITION);
    assert.equal(got.headers.get('cache-control'), 'no-store');
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
  });
});

test('GET and HEAD of the calendar file answer 200; HEAD has no body and the Content-Length of the GET body', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    // Korean text makes the length in bytes differ from the length in characters.
    const created = await json(base, 'POST', '/bookings', slot({ title: '스터디 모임 ✓', room: '회의실 A' }));
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}.ics`;
    // GET is read with fetch: its body is chunked, and fetch decodes multi-byte text correctly.
    const got = await json(base, 'GET', target);
    const text = await got.text();
    const head = await raw(port, 'HEAD', target, []);
    assert.equal(got.status, 200);
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(text, 'utf8')));
    assert.notEqual(Buffer.byteLength(text, 'utf8'), text.length, 'the body has multi-byte text');
    assert.equal(got.headers.get('content-type'), ICS_TYPE);
    assert.equal(head.headers.get('content-type'), ICS_TYPE);
    assert.equal(got.headers.get('content-disposition'), ICS_DISPOSITION);
    assert.equal(head.headers.get('content-disposition'), ICS_DISPOSITION);
    assert.equal(got.headers.get('etag'), icsEtagOf(text));
    assert.equal(head.headers.get('etag'), icsEtagOf(text));
    assert.equal(got.headers.get('cache-control'), 'no-store');
    assert.equal(head.headers.get('cache-control'), 'no-store');
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(head.headers.get('x-content-type-options'), 'nosniff');
    assert.match(text, /SUMMARY:스터디 모임 ✓/);
  });
});

test('If-None-Match on the calendar file: a strong, a weak or a * match is 304 with no body and no Content-Type', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}.ics`;
    const icsEtag = etagOfResponse(await json(base, 'GET', target));
    for (const value of [icsEtag, `W/${icsEtag}`, '*', `"other", ${icsEtag}`]) {
      const response = await json(base, 'GET', target, undefined, { 'If-None-Match': value });
      assert.equal(response.status, 304, value);
      assert.equal(await response.text(), '', value);
      assert.equal(response.headers.get('etag'), icsEtag, value);
      assert.equal(response.headers.get('content-type'), null, value);
      assert.equal(response.headers.get('content-disposition'), null, value);
      assert.equal(response.headers.get('cache-control'), 'no-store', value);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', value);
    }
    // the raw HEAD of a match: 304, empty body, no Content-Type or Content-Disposition
    const head = await raw(port, 'HEAD', target, [`If-None-Match: ${icsEtag}`]);
    assert.equal(head.status, 304);
    assert.equal(head.body, '');
    assert.equal(head.headers.get('etag'), icsEtag);
    assert.equal(head.headers.has('content-type'), false);
    assert.equal(head.headers.has('content-disposition'), false);
    // the JSON ETag of the same booking is a different value, so it does not match the calendar file
    const jsonEtag = etagOfResponse(await json(base, 'GET', `/bookings/${booking.id}`));
    const miss = await json(base, 'GET', target, undefined, { 'If-None-Match': jsonEtag });
    assert.equal(miss.status, 200);
    assert.equal(miss.headers.get('etag'), icsEtag);
    assert.equal(miss.headers.get('content-type'), ICS_TYPE);
  });
});

test('the calendar file ETag follows PATCH and DELETE: an old one gives 200 with the new one; no change keeps it', async () => {
  await withApp(createStore(), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}.ics`;
    const first = etagOfResponse(await json(base, 'GET', target));
    // a PATCH that changes nothing keeps the ETag
    await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Reading group' });
    assert.equal(etagOfResponse(await json(base, 'GET', target)), first);
    // a PATCH that changes the title gives a new one; the old one no longer matches
    await json(base, 'PATCH', `/bookings/${booking.id}`, { title: 'Second' });
    const changed = await json(base, 'GET', target, undefined, { 'If-None-Match': first });
    assert.equal(changed.status, 200);
    const second = etagOfResponse(changed);
    assert.notEqual(second, first);
    assert.match(await changed.text(), /SUMMARY:Second/);
    // DELETE changes the STATUS line, so the ETag changes again
    await json(base, 'DELETE', `/bookings/${booking.id}`);
    const cancelled = await json(base, 'GET', target, undefined, { 'If-None-Match': second });
    assert.equal(cancelled.status, 200);
    assert.notEqual(etagOfResponse(cancelled), second);
    assert.match(await cancelled.text(), /STATUS:CANCELLED/);
  });
});

test('the calendar file ETag of one booking does not change with a restart', async () => {
  const file = freshFile();
  let etag;
  let id;
  await withApp(createStore({ dataFile: file }), async ({ base }) => {
    const created = await json(base, 'POST', '/bookings', slot({ title: 'Kept' }));
    id = (await created.json()).booking.id;
    etag = etagOfResponse(await json(base, 'GET', `/bookings/${id}.ics`));
  });
  await withApp(createStore({ dataFile: file }), async ({ base }) => {
    const again = await json(base, 'GET', `/bookings/${id}.ics`);
    assert.equal(etagOfResponse(again), etag);
    assert.equal((await json(base, 'GET', `/bookings/${id}.ics`, undefined, { 'If-None-Match': etag })).status, 304);
  });
});

test('HEAD and If-None-Match on the calendar file of a cancelled booking: 200 with its ETag, then 304', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const target = `/bookings/${booking.id}.ics`;
    await json(base, 'DELETE', `/bookings/${booking.id}`);
    const getText = await (await json(base, 'GET', target)).text();
    const head = await raw(port, 'HEAD', target, []);
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(getText, 'utf8')));
    assert.equal(head.headers.get('etag'), icsEtagOf(getText));
    for (const value of [icsEtagOf(getText), '*']) {
      const response = await json(base, 'HEAD', target, undefined, { 'If-None-Match': value });
      assert.equal(response.status, 304, value);
      assert.equal(await response.text(), '', value);
      assert.equal(response.headers.get('etag'), icsEtagOf(getText), value);
    }
  });
});

test('a malformed If-None-Match on the calendar file is 400 for GET and HEAD, also for an unknown id', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const bad = ['If-None-Match: not-quoted'];
    const get = await raw(port, 'GET', `/bookings/${booking.id}.ics`, bad);
    assert.equal(get.status, 400);
    assert.deepEqual(JSON.parse(get.body), { error: 'If-None-Match must be * or a list of entity-tags' });
    const head = await raw(port, 'HEAD', `/bookings/${booking.id}.ics`, bad);
    assert.equal(head.status, 400);
    assert.equal(head.body, '');
    // the syntax is checked before the lookup: 400 for an unknown id too, while a valid header gives 404
    const unknownBad = await raw(port, 'GET', '/bookings/no-such-id.ics', bad);
    assert.equal(unknownBad.status, 400);
    const unknownGood = await raw(port, 'GET', '/bookings/no-such-id.ics', ['If-None-Match: *']);
    assert.equal(unknownGood.status, 404);
    assert.deepEqual(JSON.parse(unknownGood.body), { error: 'booking not found' });
    const unknownHead = await raw(port, 'HEAD', '/bookings/no-such-id.ics', []);
    assert.equal(unknownHead.status, 404);
    assert.equal(unknownHead.body, '');
  });
});

test('HEAD of a percent-encoded .ics segment answers like its GET; a malformed escape is 400 for both', async () => {
  await withApp(createStore(), async ({ base, port }) => {
    const created = await json(base, 'POST', '/bookings', slot());
    const { booking } = await created.json();
    const getPlain = await raw(port, 'GET', `/bookings/${booking.id}.ics`, []);
    const headEncoded = await raw(port, 'HEAD', `/bookings/${booking.id}%2Eics`, []);
    assert.equal(headEncoded.status, 200);
    assert.equal(headEncoded.body, '');
    assert.equal(headEncoded.headers.get('etag'), getPlain.headers.get('etag'));
    assert.equal(headEncoded.headers.get('content-length'), String(Buffer.byteLength(getPlain.body, 'utf8')));
    const badGet = await json(base, 'GET', '/bookings/%E0%A4%A.ics');
    assert.equal(badGet.status, 400);
    assert.deepEqual(await badGet.json(), { error: 'invalid request URL' });
    const badHead = await raw(port, 'HEAD', '/bookings/%E0%A4%A.ics', []);
    assert.equal(badHead.status, 400);
    assert.equal(badHead.body, '');
  });
});
