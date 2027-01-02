import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from 'node:net';
import { after, test } from 'node:test';
import { createApp } from '../src/server.js';
import { createFileStorage } from '../src/storage.js';
import { createStore, DEFAULT_MAX_IDEMPOTENCY_BYTES } from '../src/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idempotency-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
const freshFile = () => {
  counter += 1;
  const dir = path.join(root, `case-${counter}`);
  fs.mkdirSync(dir);
  return path.join(dir, 'bookings.json');
};

const slot = (from, to, extra = {}) => ({
  room: 'A',
  title: 'Reading group',
  start: `2027-03-10T${from}:00+09:00`,
  end: `2027-03-10T${to}:00+09:00`,
  ...extra,
});

// Starts an app on a random local port; `close` stops it and its connections.
async function startApp(store) {
  const app = createApp({ store });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  return { app, base, port: app.address().port, close: () => { app.closeAllConnections(); app.close(); } };
}

const post = (base, body, key) => fetch(`${base}/bookings`, {
  method: 'POST',
  headers: key === undefined ? {} : { 'Idempotency-Key': key },
  body: JSON.stringify(body),
});

// Sends a POST with raw header lines, so that headers fetch would not send (duplicates, spaces,
// tabs) reach the server unchanged. Returns the status line and the raw answer text.
function rawPost(port, headerLines, body = JSON.stringify(slot('10:00', '11:00'))) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(
        'POST /bookings HTTP/1.1\r\n' +
        'Host: 127.0.0.1\r\n' +
        'Content-Type: application/json\r\n' +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        'Connection: close\r\n' +
        headerLines.map((line) => `${line}\r\n`).join('') +
        '\r\n' +
        body,
      );
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { data += chunk; });
    socket.on('end', () => resolve({ statusLine: data.split('\r\n')[0], text: data }));
    socket.on('error', reject);
  });
}

const listed = async (base) => (await fetch(`${base}/bookings`)).json();

// ---- Header rules -----------------------------------------------------------

test('without the header, POST behaves as before: the same request twice is a conflict', async () => {
  const server = await startApp(createStore());
  try {
    assert.equal((await post(server.base, slot('10:00', '11:00'))).status, 201);
    assert.equal((await post(server.base, slot('10:00', '11:00'))).status, 409);
  } finally {
    server.close();
  }
});

test('a key of 1 and of 255 visible ASCII characters is accepted, 256 is refused', async () => {
  const server = await startApp(createStore());
  try {
    assert.equal((await post(server.base, slot('10:00', '11:00'), 'k')).status, 201);
    assert.equal((await post(server.base, slot('11:00', '12:00'), 'k'.repeat(255))).status, 201);
    const tooLong = await post(server.base, slot('12:00', '13:00'), 'k'.repeat(256));
    assert.equal(tooLong.status, 400);
    assert.match((await tooLong.json()).error, /1 to 255 visible ASCII/);
  } finally {
    server.close();
  }
});

test('an empty or blank key, a tab, and a non-ASCII key are refused with 400', async () => {
  const store = createStore();
  const server = await startApp(store);
  try {
    for (const key of ['', '   ', 'a\tb', '한글-key']) {
      const answer = await rawPost(server.port, [`Idempotency-Key: ${key}`]);
      assert.match(answer.statusLine, / 400 /, `key ${JSON.stringify(key)}`);
    }
    assert.deepEqual(await listed(server.base), [], 'nothing is booked by a refused key');
  } finally {
    server.close();
  }
});

test('optional spaces around the key are not part of it', async () => {
  const server = await startApp(createStore());
  try {
    const first = await rawPost(server.port, ['Idempotency-Key:   spaced-key \t'], JSON.stringify(slot('10:00', '11:00')));
    assert.match(first.statusLine, / 201 /);
    const again = await rawPost(server.port, ['Idempotency-Key: spaced-key'], JSON.stringify(slot('10:00', '11:00')));
    assert.match(again.statusLine, / 201 /, 'the same key without the spaces is a retry');
    assert.equal((await listed(server.base)).length, 1);
  } finally {
    server.close();
  }
});

test('a repeated Idempotency-Key header is refused with 400, whatever its values', async () => {
  const store = createStore();
  const server = await startApp(store);
  try {
    for (const lines of [
      ['Idempotency-Key: same', 'Idempotency-Key: same'],
      ['Idempotency-Key: one', 'Idempotency-Key: two'],
      ['idempotency-key: lower', 'Idempotency-Key: upper'],
    ]) {
      const answer = await rawPost(server.port, lines);
      assert.match(answer.statusLine, / 400 /, lines.join(' | '));
      assert.match(answer.text, /may be given only once/);
    }
    assert.deepEqual(await listed(server.base), []);
  } finally {
    server.close();
  }
});

// ---- Retries ----------------------------------------------------------------

test('a retry with the same key and body returns the first 201 answer and creates nothing new', async () => {
  const server = await startApp(createStore());
  try {
    const body = slot('10:00', '11:00');
    const first = await post(server.base, body, 'retry-1');
    assert.equal(first.status, 201);
    const firstAnswer = await first.json();
    const retry = await post(server.base, body, 'retry-1');
    assert.equal(retry.status, 201);
    assert.deepEqual(await retry.json(), firstAnswer, 'same booking, same id, same mail');
    assert.deepEqual((await listed(server.base)).map((b) => b.id), [firstAnswer.booking.id]);
  } finally {
    server.close();
  }
});

test('fields the POST ignores do not change the request, and the room case does', async () => {
  const server = await startApp(createStore());
  try {
    const first = await (await post(server.base, slot('10:00', '11:00'), 'fields-1')).json();
    const ignored = await post(server.base, { ...slot('10:00', '11:00'), note: 'ignored' }, 'fields-1');
    assert.equal(ignored.status, 201);
    assert.equal((await ignored.json()).booking.id, first.booking.id);

    const otherCase = await post(server.base, slot('10:00', '11:00', { room: 'a' }), 'fields-1');
    assert.equal(otherCase.status, 409);
    assert.equal((await otherCase.json()).error, 'Idempotency-Key was already used with a different request.');
  } finally {
    server.close();
  }
});

test('the same key with a different body is 409 with the fixed message and creates nothing', async () => {
  const server = await startApp(createStore());
  try {
    await post(server.base, slot('10:00', '11:00'), 'different-1');
    const other = await post(server.base, slot('14:00', '15:00'), 'different-1');
    assert.equal(other.status, 409);
    assert.deepEqual(await other.json(), { error: 'Idempotency-Key was already used with a different request.' });
    assert.equal((await listed(server.base)).length, 1);
  } finally {
    server.close();
  }
});

test('two simultaneous requests with the same key create one booking and get the same answer', async () => {
  const server = await startApp(createStore());
  try {
    const body = slot('10:00', '11:00');
    const [a, b] = await Promise.all([post(server.base, body, 'race-1'), post(server.base, body, 'race-1')]);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    const [answerA, answerB] = [await a.json(), await b.json()];
    assert.deepEqual(answerA, answerB);
    assert.equal((await listed(server.base)).length, 1);
  } finally {
    server.close();
  }
});

// ---- A failed first call is not remembered ----------------------------------

test('a first call that fails with 400 leaves no record, so the same key can be used for a valid body', async () => {
  const server = await startApp(createStore());
  try {
    const bad = await post(server.base, { room: 'A', title: 'No end', start: '2027-03-10T10:00:00+09:00' }, 'fail-400');
    assert.equal(bad.status, 400);
    const good = await post(server.base, slot('10:00', '11:00'), 'fail-400');
    assert.equal(good.status, 201);
    assert.equal((await listed(server.base)).length, 1);
  } finally {
    server.close();
  }
});

test('a first call that fails with 409 leaves no record, so a later retry books once the room is free', async () => {
  const store = createStore();
  const server = await startApp(store);
  try {
    const blocking = store.create(slot('10:00', '11:00'));
    const conflict = await post(server.base, slot('10:30', '11:30'), 'fail-409');
    assert.equal(conflict.status, 409);
    assert.equal(conflict.headers.get('content-type'), 'application/json');

    store.cancel(blocking.id);
    const retry = await post(server.base, slot('10:30', '11:30'), 'fail-409');
    assert.equal(retry.status, 201, 'the failed call was not remembered');
    assert.equal((await listed(server.base)).length, 1);
  } finally {
    server.close();
  }
});

// ---- Changed bookings -------------------------------------------------------

test('after PATCH, a retry with the same key returns the creation answer and does not apply anything', async () => {
  const server = await startApp(createStore());
  try {
    const original = await (await post(server.base, slot('10:00', '11:00'), 'patched-1')).json();
    const patch = await fetch(`${server.base}/bookings/${original.booking.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Changed title' }),
    });
    assert.equal(patch.status, 200);

    const retry = await post(server.base, slot('10:00', '11:00'), 'patched-1');
    assert.equal(retry.status, 201);
    assert.deepEqual(await retry.json(), original, 'the snapshot from the first 201');
    const now = await (await fetch(`${server.base}/bookings/${original.booking.id}`)).json();
    assert.equal(now.title, 'Changed title', 'the current state is read with GET /bookings/:id');
    assert.equal((await listed(server.base)).length, 1);
  } finally {
    server.close();
  }
});

test('after DELETE, a retry returns the snapshot as created and creates no new booking', async () => {
  const server = await startApp(createStore());
  try {
    const original = await (await post(server.base, slot('10:00', '11:00'), 'cancelled-1')).json();
    assert.equal((await fetch(`${server.base}/bookings/${original.booking.id}`, { method: 'DELETE' })).status, 200);

    const retry = await post(server.base, slot('10:00', '11:00'), 'cancelled-1');
    assert.equal(retry.status, 201);
    assert.deepEqual(await retry.json(), original, 'still shows status confirmed, as at creation');
    assert.deepEqual(await listed(server.base), [], 'the cancelled booking is still the only one, and it is hidden');
    const now = await (await fetch(`${server.base}/bookings/${original.booking.id}`)).json();
    assert.equal(now.status, 'cancelled');
  } finally {
    server.close();
  }
});

// ---- Saving, restarting and rollback ----------------------------------------

test('keys survive a restart: the retry after a restart returns the stored answer', async () => {
  const file = freshFile();
  const first = await startApp(createStore({ dataFile: file }));
  let original;
  try {
    original = await (await post(first.base, slot('10:00', '11:00'), 'restart-1')).json();
  } finally {
    first.close();
  }
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.version, 1);
  assert.equal(saved.idempotencyKeys.length, 1);
  assert.equal(saved.idempotencyKeys[0].key, 'restart-1');
  assert.equal(saved.idempotencyKeys[0].bookingId, original.booking.id);

  const second = await startApp(createStore({ dataFile: file }));
  try {
    const retry = await post(second.base, slot('10:00', '11:00'), 'restart-1');
    assert.equal(retry.status, 201);
    assert.deepEqual(await retry.json(), original);
    assert.equal((await listed(second.base)).length, 1);
  } finally {
    second.close();
  }
});

test('a failed save removes the booking and its key together, and a retry then books once', () => {
  const file = freshFile();
  const failing = { ...fs, renameSync() { throw Object.assign(new Error('disk trouble'), { code: 'EIO' }); } };
  const broken = createStore({ storage: createFileStorage(file, { fs: failing }) });
  assert.throws(() => broken.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'rollback-1' }), /cannot save/);
  assert.deepEqual(broken.list({ includeCancelled: true }), []);
  assert.equal(fs.existsSync(file), false, 'no file is written');

  const working = createStore({ dataFile: file });
  const result = working.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'rollback-1' });
  assert.equal(result.replayed, false, 'the failed key was not remembered');
  assert.equal(working.list().length, 1);
});

test('a failed save during PATCH or DELETE changes nothing, and the key record stays', () => {
  let armed = false;
  const saves = [];
  const storage = {
    load: () => ({ bookings: [], idempotencyKeys: [] }),
    save(data) {
      if (armed) throw new Error('disk trouble');
      saves.push(data);
    },
  };
  const store = createStore({ storage });
  const first = store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'keep-1' });
  const id = first.response.booking.id;

  armed = true;
  assert.throws(() => store.update(id, { title: 'Changed' }), /disk trouble/);
  assert.equal(store.get(id).title, 'Reading group');
  assert.throws(() => store.cancel(id), /disk trouble/);
  assert.equal(store.get(id).status, 'confirmed');
  armed = false;

  const retry = store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'keep-1' });
  assert.equal(retry.replayed, true, 'the key record was not removed by the failed changes');
  assert.deepEqual(retry.response, first.response);
  assert.equal(saves.length, 1, 'only the first booking was saved');
});

test('an existing version 1 file without idempotencyKeys loads, and keys can be added to it', () => {
  const file = freshFile();
  const old = {
    id: 'old-one', room: 'A', title: 'Old', start: 1_000, end: 2_000, status: 'confirmed', createdAt: 1,
  };
  fs.writeFileSync(file, JSON.stringify({ version: 1, bookings: [old] }));
  const store = createStore({ dataFile: file });
  assert.deepEqual(store.list().map((b) => b.id), ['old-one']);
  store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'added-1' });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).idempotencyKeys.length, 1);
});

test('refuses to start on a malformed key record, and never repairs the file', () => {
  const file = freshFile();
  const store = createStore({ dataFile: file });
  store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'valid-1' });
  const good = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [record] = good.idempotencyKeys;

  const cases = [
    [{ ...record, key: 'bad key' }, /invalid key/],
    [{ ...record, key: 'x'.repeat(256) }, /invalid key/],
    [{ ...record, bookingId: 'missing' }, /bookingId does not match a booking/],
    [{ ...record, response: { booking: { id: 'other' }, mail: {} } }, /invalid response/],
    [{ ...record, extra: true }, /unknown field: extra/],
    [{ ...record, fingerprint: { room: 'A' } }, /invalid fingerprint/],
  ];
  for (const [bad, pattern] of cases) {
    const text = JSON.stringify({ ...good, idempotencyKeys: [bad] });
    fs.writeFileSync(file, text);
    assert.throws(() => createStore({ dataFile: file }), pattern);
    assert.equal(fs.readFileSync(file, 'utf8'), text, 'the file is left as it was');
  }

  fs.writeFileSync(file, JSON.stringify({ ...good, idempotencyKeys: [record, record] }));
  assert.throws(() => createStore({ dataFile: file }), /duplicate key/);
  fs.writeFileSync(file, JSON.stringify({ ...good, idempotencyKeys: 'nope' }));
  assert.throws(() => createStore({ dataFile: file }), /"idempotencyKeys" must be an array/);
});

// ---- Expiry and size limit --------------------------------------------------

test('a key expires after its time to live, and then the same request books again', (t) => {
  t.mock.method(console, 'warn', () => {});
  let time = 1_000_000;
  const store = createStore({ now: () => time, idempotencyTtlMs: 1_000 });
  const first = store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'ttl-1' });
  time += 999;
  assert.equal(store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'ttl-1' }).replayed, true, 'still live');

  time += 1; // exactly the time to live: expired
  const again = store.createOnce(slot('12:00', '13:00'), { idempotencyKey: 'ttl-1' });
  assert.equal(again.replayed, false);
  assert.notEqual(again.response.booking.id, first.response.booking.id);
  assert.equal(store.list().length, 2);
});

test('an expired key is dropped by the next saved change', (t) => {
  t.mock.method(console, 'warn', () => {});
  const file = freshFile();
  let time = 5_000;
  const store = createStore({ dataFile: file, now: () => time, idempotencyTtlMs: 100 });
  store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'gone-1' });
  time += 100;
  store.createOnce(slot('12:00', '13:00'));
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.idempotencyKeys, []);
});

test('beyond the limit, the oldest key is dropped first and the newer ones still replay', (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  let time = 10_000;
  const store = createStore({ now: () => time, maxIdempotencyKeys: 2 });
  time += 1; const a = store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'cap-a' });
  time += 1; const b = store.createOnce(slot('11:00', '12:00'), { idempotencyKey: 'cap-b' });
  time += 1; store.createOnce(slot('12:00', '13:00'), { idempotencyKey: 'cap-c' });
  assert.equal(warnings.mock.callCount(), 1, 'the eviction is logged');

  assert.equal(store.createOnce(slot('11:00', '12:00'), { idempotencyKey: 'cap-b' }).response.booking.id, b.response.booking.id);
  const evicted = store.createOnce(slot('14:00', '15:00'), { idempotencyKey: 'cap-a' });
  assert.equal(evicted.replayed, false, 'cap-a was the oldest and is no longer remembered');
  assert.notEqual(evicted.response.booking.id, a.response.booking.id);
});

test('the limits must be positive integers', () => {
  assert.throws(() => createStore({ maxIdempotencyKeys: 0 }), /maxIdempotencyKeys/);
  assert.throws(() => createStore({ idempotencyTtlMs: -1 }), /idempotencyTtlMs/);
});

// A store that keeps what it is asked to save in memory. `fail` makes the next saves throw.
function memoryStorage() {
  const storage = {
    saved: { bookings: [], idempotencyKeys: [] },
    fail: false,
    load: () => ({ bookings: [], idempotencyKeys: [] }),
    save(data) {
      if (storage.fail) throw new Error('disk trouble');
      storage.saved = JSON.parse(JSON.stringify(data));
    },
  };
  return storage;
}
const utf8Bytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');

// The size of the one key record that `create` writes, in bytes, for a request like `extra`.
function recordSize(extra = {}, key = 'size-0') {
  const storage = memoryStorage();
  createStore({ storage }).createOnce(slot('10:00', '11:00', extra), { idempotencyKey: key });
  return utf8Bytes(storage.saved.idempotencyKeys[0]);
}

test('the default byte limit is 4 MiB and maxIdempotencyBytes must be a positive integer', () => {
  assert.equal(DEFAULT_MAX_IDEMPOTENCY_BYTES, 4 * 1024 * 1024);
  for (const bad of [0, -1, 1.5, Number.NaN, '100']) {
    assert.throws(() => createStore({ maxIdempotencyBytes: bad }), /maxIdempotencyBytes/);
  }
});

test('beyond the byte limit, the oldest keys are dropped first even when there are few keys', (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const size = recordSize();
  let time = 10_000;
  const store = createStore({ now: () => time, maxIdempotencyBytes: size * 2 + 10 });
  time += 1; const a = store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'size-a' });
  time += 1; const b = store.createOnce(slot('11:00', '12:00'), { idempotencyKey: 'size-b' });
  assert.equal(warnings.mock.callCount(), 0, 'two records fit');
  time += 1; store.createOnce(slot('12:00', '13:00'), { idempotencyKey: 'size-c' });
  assert.equal(warnings.mock.callCount(), 1, 'the eviction is logged');

  assert.equal(store.createOnce(slot('11:00', '12:00'), { idempotencyKey: 'size-b' }).response.booking.id, b.response.booking.id);
  assert.equal(store.createOnce(slot('12:00', '13:00'), { idempotencyKey: 'size-c' }).replayed, true);
  const evicted = store.createOnce(slot('14:00', '15:00'), { idempotencyKey: 'size-a' });
  assert.equal(evicted.replayed, false, 'size-a was the oldest and is no longer remembered');
  assert.notEqual(evicted.response.booking.id, a.response.booking.id);
});

test('the size of a record is its UTF-8 size, so Korean text and emoji count in bytes', (t) => {
  t.mock.method(console, 'warn', () => {});
  const title = '한글 스터디 😀';
  const extra = { title };
  const size = recordSize(extra);
  assert.ok(size > JSON.stringify(title).length + recordSize({ title: 'x'.repeat(title.length) }) - title.length,
    'more bytes than characters');
  const stored = (limit) => {
    const store = createStore({ maxIdempotencyBytes: limit });
    const first = store.createOnce(slot('10:00', '11:00', extra), { idempotencyKey: 'size-0' });
    const retry = store.createOnce(slot('10:00', '11:00', extra), { idempotencyKey: 'size-0' });
    return { first, retry };
  };
  // Exactly the size fits (the limit is inclusive); one byte less does not.
  assert.equal(stored(size).retry.replayed, true);
  assert.throws(() => stored(size - 1), (error) => error.status === 409);
});

test('expired keys go first, so the count and byte limits only drop live keys that are over them', (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const size = recordSize();
  let time = 1_000;
  const store = createStore({ now: () => time, idempotencyTtlMs: 100, maxIdempotencyKeys: 3, maxIdempotencyBytes: size * 2 + 10 });
  store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'size-a' });
  time += 10; store.createOnce(slot('11:00', '12:00'), { idempotencyKey: 'size-b' });
  time += 95; // size-a has expired, size-b is live
  store.createOnce(slot('12:00', '13:00'), { idempotencyKey: 'size-c' });
  assert.equal(warnings.mock.callCount(), 0, 'the expired key made room, so nothing live was dropped');
  assert.equal(store.createOnce(slot('11:00', '12:00'), { idempotencyKey: 'size-b' }).replayed, true);
  time += 1; store.createOnce(slot('13:00', '14:00'), { idempotencyKey: 'size-d' });
  assert.equal(warnings.mock.callCount(), 1, 'now three live keys are over the byte limit');
  // size-b is gone, so its retry is a new request that collides with the booking it made.
  assert.throws(() => store.createOnce(slot('11:00', '12:00'), { idempotencyKey: 'size-b' }), (error) => error.status === 409);
});

test('a record larger than the byte limit is not kept, drops no other key, and the booking is still made', (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const small = recordSize();
  const big = recordSize({ title: 'x'.repeat(150) }, 'size-big');
  assert.ok(big > small);
  const storage = memoryStorage();
  const store = createStore({ storage, maxIdempotencyBytes: small + 10 });
  const first = store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'size-0' });

  const large = slot('11:00', '12:00', { title: 'x'.repeat(150) });
  const made = store.createOnce(large, { idempotencyKey: 'size-big' });
  assert.equal(made.replayed, false);
  assert.equal(made.response.booking.title, 'x'.repeat(150));
  assert.equal(store.list().length, 2, 'both bookings exist');
  assert.equal(warnings.mock.callCount(), 1);
  assert.deepEqual(storage.saved.idempotencyKeys.map((record) => record.key), ['size-0'], 'only the small record is saved');
  assert.equal(storage.saved.bookings.length, 2);

  assert.equal(store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'size-0' }).response.booking.id, first.response.booking.id);
  // The big one was not remembered, so its retry is a new request and collides with the booking it made.
  assert.throws(() => store.createOnce(large, { idempotencyKey: 'size-big' }), (error) => error.status === 409);
});

test('a recurring answer larger than the byte limit is booked and answered but not kept', (t) => {
  t.mock.method(console, 'warn', () => {});
  const storage = memoryStorage();
  const store = createStore({ storage, maxIdempotencyBytes: 2000 });
  const input = { room: 'A', title: 'Weekly', start: '2027-03-10T10:00:00+09:00', end: '2027-03-10T11:00:00+09:00', frequency: 'weekly', count: 20 };
  const expand = ({ start, end, count }) => Array.from({ length: count }, (_, index) => ({
    start: start + index * 7 * 86_400_000,
    end: end + index * 7 * 86_400_000,
  }));
  const { response } = store.createSeries(input, {
    idempotencyKey: 'series-big',
    expand,
    respond: ({ seriesId, bookings }) => ({ seriesId, bookings, mail: null }),
  });
  assert.equal(response.bookings.length, 20);
  assert.equal(store.list().length, 20);
  assert.deepEqual(storage.saved.idempotencyKeys, []);
});

test('a failed save puts the records and their byte total back, so later evictions stay exact', (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const size = recordSize();
  let time = 10_000;
  const storage = memoryStorage();
  const store = createStore({ storage, now: () => time, maxIdempotencyBytes: size * 2 + 10 });
  time += 1; store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'size-a' });
  time += 1; const b = store.createOnce(slot('11:00', '12:00'), { idempotencyKey: 'size-b' });

  storage.fail = true;
  time += 1;
  assert.throws(() => store.createOnce(slot('12:00', '13:00'), { idempotencyKey: 'size-c' }), /disk trouble/);
  storage.fail = false;
  assert.equal(warnings.mock.callCount(), 1, 'the eviction of the failed change was logged once, and then undone');
  assert.equal(store.list().length, 2);
  assert.deepEqual(storage.saved.idempotencyKeys.map((record) => record.key), ['size-a', 'size-b']);
  assert.equal(store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'size-a' }).replayed, true, 'size-a is back');

  time += 1; store.createOnce(slot('12:00', '13:00'), { idempotencyKey: 'size-c' });
  assert.deepEqual(storage.saved.idempotencyKeys.map((record) => record.key), ['size-b', 'size-c'], 'exactly one record was dropped');
  assert.equal(store.createOnce(slot('11:00', '12:00'), { idempotencyKey: 'size-b' }).response.booking.id, b.response.booking.id);
});

test('an oversized record whose save fails leaves the older records alone', (t) => {
  t.mock.method(console, 'warn', () => {});
  const small = recordSize();
  const storage = memoryStorage();
  const store = createStore({ storage, maxIdempotencyBytes: small + 10 });
  store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'size-0' });
  storage.fail = true;
  assert.throws(() => store.createOnce(slot('11:00', '12:00', { title: 'x'.repeat(150) }), { idempotencyKey: 'size-big' }), /disk trouble/);
  storage.fail = false;
  assert.equal(store.list().length, 1);
  assert.equal(store.createOnce(slot('10:00', '11:00'), { idempotencyKey: 'size-0' }).replayed, true);
});
