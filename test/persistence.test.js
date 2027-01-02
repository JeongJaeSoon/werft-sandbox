import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createApp } from '../src/server.js';
import { createFileStorage } from '../src/storage.js';
import { createStore } from '../src/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'booking-data-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
const freshDir = () => {
  counter += 1;
  const dir = path.join(root, `case-${counter}`);
  fs.mkdirSync(dir);
  return dir;
};

const slot = (from, to, extra = {}) => ({
  room: 'A',
  title: 'Reading group',
  start: `2027-03-10T${from}:00+09:00`,
  end: `2027-03-10T${to}:00+09:00`,
  ...extra,
});

const record = (extra = {}) => ({
  id: 'one',
  room: 'A',
  title: 'T',
  start: 1000,
  end: 2000,
  status: 'confirmed',
  createdAt: 1,
  ...extra,
});

const writeData = (file, bookings) => fs.writeFileSync(file, JSON.stringify({ version: 1, bookings }));
// Error codes that mean symbolic links are not supported or not allowed here (for example
// Windows without the privilege, or a file system without links).
const SYMLINK_UNSUPPORTED = new Set(['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP']);
const leftovers = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));

test('blank DATA_FILE keeps the store in memory only', () => {
  const dir = freshDir();
  for (const dataFile of [undefined, '', '   ']) {
    const store = createStore({ dataFile });
    store.create(slot('14:00', '15:00'));
    assert.equal(store.list().length, 1);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('restores created, updated and cancelled bookings after a restart', () => {
  const file = path.join(freshDir(), 'bookings.json');
  const first = createStore({ dataFile: file });
  const kept = first.create(slot('10:00', '11:00'));
  const moved = first.create(slot('12:00', '13:00'));
  const cancelled = first.create(slot('14:00', '15:00', { room: 'B' }));
  first.update(moved.id, { title: 'Moved', end: '2027-03-10T14:00:00+09:00' });
  first.cancel(cancelled.id);
  first.cancel(cancelled.id); // cancelling twice is still fine

  const second = createStore({ dataFile: ` ${file} ` });
  assert.deepEqual(second.list({ includeCancelled: true }), first.list({ includeCancelled: true }));
  assert.deepEqual(second.list().map((b) => b.id), [kept.id, moved.id]);
  assert.equal(second.get(cancelled.id).status, 'cancelled');
  assert.equal(second.get(moved.id).title, 'Moved');
  // The restored store still enforces conflicts and can be changed and saved again.
  assert.throws(() => second.create(slot('13:30', '13:45')), { status: 409 });
  const again = second.create(slot('16:00', '17:00'));
  assert.ok(createStore({ dataFile: file }).get(again.id));
  assert.deepEqual(leftovers(path.dirname(file)), []);
});

test('starts empty when the file does not exist yet, and creates it on the first change', () => {
  const file = path.join(freshDir(), 'new.json');
  const store = createStore({ dataFile: file });
  assert.deepEqual(store.list({ includeCancelled: true }), []);
  assert.equal(fs.existsSync(file), false);
  store.create(slot('10:00', '11:00'));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 1);
});

test('refuses to start on an unusable path', () => {
  const dir = freshDir();
  assert.throws(() => createStore({ dataFile: path.join(dir, 'missing', 'b.json') }), /directory does not exist/);
  assert.throws(() => createStore({ dataFile: dir }), /not a regular file/);
  const plain = path.join(dir, 'plain');
  fs.writeFileSync(plain, '');
  assert.throws(() => createStore({ dataFile: path.join(plain, 'b.json') }), /not a directory/);
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const locked = path.join(dir, 'locked');
    fs.mkdirSync(locked, { mode: 0o500 });
    assert.throws(() => createStore({ dataFile: path.join(locked, 'b.json') }), /not writable/);
    fs.chmodSync(locked, 0o700);
  }
});

test('refuses a DATA_FILE that is a symbolic link, also a broken one, and changes nothing', (t) => {
  const dir = freshDir();
  const real = path.join(dir, 'real.json');
  writeData(real, [record()]);
  const link = path.join(dir, 'link.json');
  const broken = path.join(dir, 'broken.json');
  try {
    fs.symlinkSync(real, link);
    fs.symlinkSync(path.join(dir, 'missing.json'), broken);
  } catch (error) {
    // Skip only when this environment cannot create symbolic links; anything else fails the test.
    if (!SYMLINK_UNSUPPORTED.has(error.code)) throw error;
    t.skip(`cannot create symbolic links: ${error.code}`);
    return;
  }
  const before = fs.readFileSync(real, 'utf8');
  for (const file of [link, broken]) {
    assert.throws(() => createStore({ dataFile: file }), /symbolic link/);
  }
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(link), real);
  assert.equal(fs.readFileSync(real, 'utf8'), before);
  assert.equal(fs.lstatSync(broken).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(broken), path.join(dir, 'missing.json'));
  assert.equal(fs.existsSync(path.join(dir, 'missing.json')), false);
  assert.deepEqual(leftovers(dir), []);
});

test('still accepts a regular file and a path that does not exist yet', () => {
  const dir = freshDir();
  const existing = path.join(dir, 'existing.json');
  writeData(existing, [record()]);
  assert.equal(createStore({ dataFile: existing }).list().length, 1);
  const fresh = path.join(dir, 'fresh.json');
  const store = createStore({ dataFile: fresh });
  assert.equal(fs.existsSync(fresh), false);
  store.create(slot('10:00', '11:00'));
  assert.equal(fs.lstatSync(fresh).isFile(), true);
});

test('refuses to start on an empty, corrupt or malformed file', () => {
  const file = path.join(freshDir(), 'bad.json');
  const cases = [
    ['', /empty \(0 bytes\)/],
    ['{"version":1,"bookings":[', /not valid JSON/],
    ['[]', /must hold an object/],
    ['null', /must hold an object/],
    ['{"bookings":[]}', /unsupported version/],
    ['{"version":2,"bookings":[]}', /unsupported version/],
    ['{"version":1}', /must be an array/],
  ];
  for (const [text, pattern] of cases) {
    fs.writeFileSync(file, text);
    assert.throws(() => createStore({ dataFile: file }), pattern, text);
    assert.equal(fs.readFileSync(file, 'utf8'), text, 'a refused file is left untouched');
  }
});

test('refuses to start when a record is invalid', () => {
  const file = path.join(freshDir(), 'records.json');
  const { id, ...noId } = record();
  const invalid = [
    'text',
    null,
    noId,
    record({ extra: 1 }),
    record({ id: '' }),
    record({ room: ' A ' }),
    record({ title: '' }),
    record({ title: 'a\nb' }),
    record({ room: 'x'.repeat(201) }),
    record({ start: '2027-03-10T10:00:00Z' }),
    record({ start: 1.5 }),
    record({ createdAt: Number.NaN }),
    record({ end: 1000 }),
    record({ end: 500 }),
    record({ status: 'pending' }),
  ];
  for (const bad of invalid) {
    writeData(file, [bad]);
    assert.throws(() => createStore({ dataFile: file }), /DATA_FILE booking #1/, JSON.stringify(bad));
  }
  writeData(file, [record(), record({ start: 5000, end: 6000 }), record({ start: 7000, end: 8000 })]);
  assert.throws(() => createStore({ dataFile: file }), /duplicate id/);
});

test('refuses to start when confirmed bookings overlap, but accepts overlapping cancelled ones', () => {
  const file = path.join(freshDir(), 'overlap.json');
  writeData(file, [record(), record({ id: 'two', room: 'a', start: 1500, end: 2500 })]);
  assert.throws(() => createStore({ dataFile: file }), /overlap in room/);

  writeData(file, [
    record(),
    record({ id: 'two', start: 1500, end: 2500, status: 'cancelled' }),
    record({ id: 'three', start: 2000, end: 3000 }), // back to back is fine
    record({ id: 'four', room: 'B', start: 1500, end: 2500 }),
  ]);
  assert.equal(createStore({ dataFile: file }).list({ includeCancelled: true }).length, 4);
});

// A file system whose steps can be made to fail.
function failing(step) {
  return {
    ...fs,
    [step]: (...args) => {
      if (failing.armed) throw Object.assign(new Error(`disk trouble in ${step}`), { code: 'EIO' });
      return fs[step](...args);
    },
  };
}

test('a failed save leaves memory and the file unchanged and leaves no temporary file', async (t) => {
  for (const step of ['openSync', 'writeFileSync', 'fsyncSync', 'renameSync']) {
    await t.test(step, () => {
      const dir = freshDir();
      const file = path.join(dir, 'bookings.json');
      const store = createStore({ dataFile: file });
      const booking = store.create(slot('10:00', '11:00'));
      const other = store.create(slot('12:00', '13:00'));
      const before = store.list({ includeCancelled: true });
      const fileBefore = fs.readFileSync(file, 'utf8');

      const broken = createStore({ storage: createFileStorage(file, { fs: failing(step) }) });
      failing.armed = false;
      assert.deepEqual(broken.list({ includeCancelled: true }), before);
      failing.armed = true;
      try {
        assert.throws(() => broken.create(slot('15:00', '16:00')), /cannot save/);
        assert.throws(() => broken.update(booking.id, { title: 'Changed', end: '2027-03-10T11:30:00+09:00' }), /cannot save/);
        assert.throws(() => broken.cancel(other.id), /cannot save/);
      } finally {
        failing.armed = false;
      }
      assert.deepEqual(broken.list({ includeCancelled: true }), before);
      assert.equal(fs.readFileSync(file, 'utf8'), fileBefore);
      assert.deepEqual(leftovers(dir), []);
      assert.deepEqual(fs.readdirSync(dir), ['bookings.json']);
    });
  }
});

test('answers 500 without details when saving fails, and the booking is not kept', async () => {
  const dir = freshDir();
  const file = path.join(dir, 'bookings.json');
  failing.armed = false;
  const store = createStore({ storage: createFileStorage(file, { fs: failing('renameSync') }) });
  const app = createApp({ store });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args);
  try {
    failing.armed = true;
    const response = await fetch(`${base}/bookings`, { method: 'POST', body: JSON.stringify(slot('10:00', '11:00')) });
    failing.armed = false;
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'internal error' });
    assert.match(String(logged[0]?.[0]), /disk trouble/, 'the details go to the server log');
    assert.deepEqual(await (await fetch(`${base}/bookings?includeCancelled=true`)).json(), []);
    assert.deepEqual(fs.readdirSync(dir), []);
    // The same time can be booked once saving works again.
    const retry = await fetch(`${base}/bookings`, { method: 'POST', body: JSON.stringify(slot('10:00', '11:00')) });
    assert.equal(retry.status, 201);
  } finally {
    console.error = originalError;
    app.closeAllConnections();
    app.close();
  }
});

test('room counts and names are the same after a restart, and reading them writes nothing', () => {
  const file = path.join(freshDir(), 'rooms.json');
  const first = createStore({ dataFile: file });
  first.create(slot('09:00', '10:00', { room: 'Lab' }));
  const cancelled = first.create(slot('11:00', '12:00', { room: 'lab' }));
  first.cancel(cancelled.id);
  first.create(slot('13:00', '14:00', { room: 'B' }));
  const confirmedOnly = first.rooms();
  const withCancelled = first.rooms({ includeCancelled: true });
  const bytes = fs.readFileSync(file, 'utf8');

  const second = createStore({ dataFile: file });
  assert.deepEqual(second.rooms(), confirmedOnly);
  assert.deepEqual(second.rooms({ includeCancelled: true }), withCancelled);
  assert.equal(fs.readFileSync(file, 'utf8'), bytes, 'reading the room list does not change the file');
  assert.deepEqual(leftovers(path.dirname(file)), []);
});

// Permission bits are not meaningful on Windows.
const posixOnly = { skip: process.platform === 'win32' && 'POSIX permission bits only' };
const modeOf = (file) => fs.statSync(file).mode & 0o777;

test('a save keeps the permission bits of an existing file', posixOnly, () => {
  for (const mode of [0o600, 0o640, 0o644, 0o660]) {
    const file = path.join(freshDir(), 'bookings.json');
    writeData(file, []);
    fs.chmodSync(file, mode);
    const store = createStore({ dataFile: file });
    const booking = store.create(slot('10:00', '11:00'));
    assert.equal(modeOf(file), mode, `after create with ${mode.toString(8)}`);
    store.update(booking.id, { title: 'Changed' });
    store.cancel(booking.id);
    assert.equal(modeOf(file), mode, `after update and cancel with ${mode.toString(8)}`);
    assert.deepEqual(leftovers(path.dirname(file)), []);
  }
});

test('a file created by the first save is readable by the owner only', posixOnly, () => {
  const file = path.join(freshDir(), 'bookings.json');
  const store = createStore({ dataFile: file });
  store.create(slot('10:00', '11:00'));
  assert.equal(modeOf(file), 0o600);
  store.create(slot('12:00', '13:00'));
  assert.equal(modeOf(file), 0o600);
});

test('a failed save does not change the permission bits of the file', posixOnly, () => {
  const file = path.join(freshDir(), 'bookings.json');
  const store = createStore({ dataFile: file });
  store.create(slot('10:00', '11:00'));
  fs.chmodSync(file, 0o640);
  const broken = createStore({ storage: createFileStorage(file, { fs: failing('renameSync') }) });
  failing.armed = true;
  try {
    assert.throws(() => broken.create(slot('12:00', '13:00')), /cannot save/);
  } finally {
    failing.armed = false;
  }
  assert.equal(modeOf(file), 0o640);
});

test('a v1 file whose Idempotency-Key records exceed the limits still loads and is trimmed in memory only', (t) => {
  t.mock.method(console, 'warn', () => {});
  const file = path.join(freshDir(), 'bookings.json');
  let time = 50_000;
  const writer = createStore({ dataFile: file, now: () => time });
  const made = [];
  for (const [index, key] of ['old-a', 'old-b', 'old-c', 'old-d'].entries()) {
    time += 10;
    made.push(writer.createOnce(slot(`${10 + index}:00`, `${10 + index}:30`), { idempotencyKey: key }));
  }
  const written = fs.readFileSync(file, 'utf8');
  const onDisk = JSON.parse(written);
  assert.equal(onDisk.version, 1);
  assert.equal(onDisk.idempotencyKeys.length, 4);
  const one = Buffer.byteLength(JSON.stringify(onDisk.idempotencyKeys[0]), 'utf8');

  // A byte limit that holds two of the four records: the file is accepted, the two oldest are dropped.
  const small = createStore({ dataFile: file, now: () => time, maxIdempotencyBytes: one * 2 + 10 });
  assert.equal(small.list().length, 4, 'every booking is loaded');
  assert.equal(fs.readFileSync(file, 'utf8'), written, 'loading does not rewrite the file');
  assert.equal(small.createOnce(slot('13:00', '13:30'), { idempotencyKey: 'old-d' }).replayed, true);
  assert.equal(small.createOnce(slot('12:00', '12:30'), { idempotencyKey: 'old-c' }).response.booking.id, made[2].response.booking.id);
  assert.throws(() => small.createOnce(slot('10:00', '10:30'), { idempotencyKey: 'old-a' }), { status: 409 });
  small.create(slot('15:00', '16:00')); // the next saved change writes the trimmed records
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).idempotencyKeys.map((item) => item.key), ['old-c', 'old-d']);

  // The same happens with the key count limit, and expired records are dropped on load too.
  fs.writeFileSync(file, written);
  const few = createStore({ dataFile: file, now: () => time, maxIdempotencyKeys: 1 });
  assert.equal(few.createOnce(slot('13:00', '13:30'), { idempotencyKey: 'old-d' }).replayed, true);
  assert.throws(() => few.createOnce(slot('12:00', '12:30'), { idempotencyKey: 'old-c' }), { status: 409 });
  const later = createStore({ dataFile: file, now: () => time + 1_000_000, idempotencyTtlMs: 500 });
  assert.equal(later.list().length, 4);
  assert.throws(() => later.createOnce(slot('13:00', '13:30'), { idempotencyKey: 'old-d' }), { status: 409 });
});

test('the byte limit keeps records across restarts, and the file keeps format version 1', () => {
  const file = path.join(freshDir(), 'bookings.json');
  const first = createStore({ dataFile: file });
  const made = first.createOnce(slot('10:00', '11:00', { title: '한글 스터디 😀' }), { idempotencyKey: 'utf8-1' });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.version, 1);
  const size = Buffer.byteLength(JSON.stringify(saved.idempotencyKeys[0]), 'utf8');
  const second = createStore({ dataFile: file, maxIdempotencyBytes: size });
  const retry = second.createOnce(slot('10:00', '11:00', { title: '한글 스터디 😀' }), { idempotencyKey: 'utf8-1' });
  assert.equal(retry.replayed, true);
  assert.equal(retry.response.booking.id, made.response.booking.id);
});
