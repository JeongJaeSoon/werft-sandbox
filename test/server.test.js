import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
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

const patch = (id, body) => fetch(`${base}/bookings/${id}`, { method: 'PATCH', body });

async function book(extra = {}) {
  const created = await post(JSON.stringify({
    room: 'P',
    title: 'Patch me',
    start: '2027-05-01T10:00:00+09:00',
    end: '2027-05-01T11:00:00+09:00',
    ...extra,
  }));
  return (await created.json()).booking;
}

test('PATCH updates a booking and renews the mail', async () => {
  const booking = await book({ room: 'P1' });
  const response = await patch(booking.id, JSON.stringify({ title: 'Renamed' }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.booking.title, 'Renamed');
  assert.equal(body.booking.start, booking.start);
  assert.match(body.mail.subject, /Renamed/);

  const moved = await (await patch(booking.id, JSON.stringify({
    room: 'P2', start: '2027-05-01T12:00:00+09:00', end: '2027-05-01T13:00:00+09:00',
  }))).json();
  assert.match(moved.mail.text, /Room P2, 12:00-13:00/);

  const listed = await (await fetch(`${base}/bookings?room=p2`)).json();
  assert.deepEqual(listed.map((item) => item.id), [booking.id]);
});

test('PATCH renews the mail when only the room case changes and gives null when nothing changes', async () => {
  const booking = await book({ room: 'Q' });
  const cased = await (await patch(booking.id, JSON.stringify({ room: 'q' }))).json();
  assert.equal(cased.booking.room, 'q');
  assert.match(cased.mail.text, /Room q,/);
  const same = await patch(booking.id, JSON.stringify({ room: ' q ', title: 'Patch me' }));
  assert.equal(same.status, 200);
  assert.equal((await same.json()).mail, null);
});

test('PATCH answers 404, 409 and 400 with an error body', async () => {
  const booking = await book({ room: 'R' });
  const other = await book({ room: 'R', start: '2027-05-01T11:00:00+09:00', end: '2027-05-01T12:00:00+09:00' });

  const unknown = await patch('missing', JSON.stringify({ title: 'X' }));
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: 'booking not found' });

  const conflict = await patch(booking.id, JSON.stringify({ end: '2027-05-01T11:30:00+09:00' }));
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: 'the room is already booked at that time' });

  const order = await patch(booking.id, JSON.stringify({ start: '2027-05-01T11:00:00+09:00' }));
  assert.equal(order.status, 400);
  assert.deepEqual(await order.json(), { error: 'end must be after start' });

  assert.equal((await patch(booking.id, '')).status, 400);
  assert.equal((await patch(booking.id, 'not json')).status, 400);
  assert.equal((await patch(booking.id, 'null')).status, 400);
  assert.equal((await patch(booking.id, '{}')).status, 400);
  assert.equal((await patch(booking.id, JSON.stringify({ status: 'cancelled' }))).status, 400);
  assert.equal((await patch(booking.id, JSON.stringify({ start: '2027-02-30T10:00:00+09:00' }))).status, 400);
  assert.equal((await patch(booking.id, 'x'.repeat(20_000))).status, 413);

  await fetch(`${base}/bookings/${other.id}`, { method: 'DELETE' });
  const cancelled = await patch(other.id, JSON.stringify({ title: 'X' }));
  assert.equal(cancelled.status, 409);
  assert.deepEqual(await cancelled.json(), { error: 'a cancelled booking cannot be modified' });
});

test('POST still ignores unknown fields', async () => {
  const response = await post(JSON.stringify({
    room: 'S', title: 'T', start: '2027-06-01T10:00:00Z', end: '2027-06-01T11:00:00Z', extra: 1,
  }));
  assert.equal(response.status, 201);
});

test('GET /bookings/:id returns one booking', async () => {
  const booking = await book({ room: 'G1' });
  const response = await fetch(`${base}/bookings/${booking.id}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), booking);
});

test('GET /bookings/:id still returns a cancelled booking with its status', async () => {
  const booking = await book({ room: 'G2' });
  await fetch(`${base}/bookings/${booking.id}`, { method: 'DELETE' });
  const response = await fetch(`${base}/bookings/${booking.id}`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, booking.id);
  assert.equal(body.status, 'cancelled');
});

test('GET /bookings/:id answers 404 for an unknown id', async () => {
  const response = await fetch(`${base}/bookings/does-not-exist`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'booking not found' });
});

test('PATCH with title, room and time together keeps the booking intact when it conflicts', async () => {
  const booking = await book({ room: 'S1', title: 'Original title' });
  const blocker = await book({
    room: 'S2', title: 'Blocker', start: '2027-05-01T13:00:00+09:00', end: '2027-05-01T14:00:00+09:00',
  });
  const bookingBefore = structuredClone(booking);
  const blockerBefore = structuredClone(blocker);

  const response = await patch(booking.id, JSON.stringify({
    title: 'New title', room: ' s2 ', start: '2027-05-01T13:30:00+09:00', end: '2027-05-01T14:30:00+09:00',
  }));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'the room is already booked at that time' });

  const single = await fetch(`${base}/bookings/${booking.id}`);
  assert.equal(single.status, 200);
  assert.deepEqual(await single.json(), bookingBefore);

  const listed = await (await fetch(`${base}/bookings?includeCancelled=true`)).json();
  assert.deepEqual(listed.find((item) => item.id === booking.id), bookingBefore);
  assert.deepEqual(listed.find((item) => item.id === blocker.id), blockerBefore);
  const inOriginalRoom = await (await fetch(`${base}/bookings?room=s1`)).json();
  assert.deepEqual(inOriginalRoom.map((item) => item.id), [booking.id]);
});

const CSV_HEADER = 'id,room,title,start,end,status,createdAt';
const csvLines = async (response) => (await response.text()).split('\r\n').slice(0, -1);
const bookCsv = async (room, title = 'CSV test', hour = 14) => (await (await post(JSON.stringify({
  room,
  title,
  start: `2027-05-01T${String(hour).padStart(2, '0')}:00:00+09:00`,
  end: `2027-05-01T${String(hour + 1).padStart(2, '0')}:00:00+09:00`,
}))).json()).booking;

test('GET /bookings.csv sends a CSV download with safe headers', async () => {
  const kept = await bookCsv('Csv-A', 'Kept, "quoted"');
  const response = await fetch(`${base}/bookings.csv?room=csv-a`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="bookings.csv"');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const text = await response.text();
  assert.ok(text.endsWith('\r\n'));
  const lines = text.split('\r\n').slice(0, -1);
  assert.equal(lines[0], CSV_HEADER);
  assert.equal(lines.length, 2);
  assert.equal(
    lines[1],
    `${kept.id},Csv-A,"Kept, ""quoted""",2027-05-01T05:00:00.000Z,2027-05-01T06:00:00.000Z,confirmed,${kept.createdAt}`,
  );
});

test('GET /bookings.csv leaves out cancelled bookings unless includeCancelled=true', async () => {
  const kept = await bookCsv('Csv-B', 'Kept', 10);
  const gone = await bookCsv('Csv-B', 'Gone', 12);
  await fetch(`${base}/bookings/${gone.id}`, { method: 'DELETE' });

  const byDefault = await csvLines(await fetch(`${base}/bookings.csv?room=Csv-B`));
  assert.equal(byDefault.length, 2);
  assert.ok(byDefault[1].startsWith(`${kept.id},`));

  const all = await csvLines(await fetch(`${base}/bookings.csv?room=Csv-B&includeCancelled=true`));
  assert.equal(all.length, 3);
  assert.ok(all.some((line) => line.startsWith(`${gone.id},`) && line.includes(',cancelled,')));

  const notExactly = await csvLines(await fetch(`${base}/bookings.csv?room=Csv-B&includeCancelled=1`));
  assert.equal(notExactly.length, 2);
});

test('GET /bookings.csv filters by room like GET /bookings', async () => {
  const wanted = await bookCsv('Csv-C', 'Wanted', 9);
  await bookCsv('Csv-D', 'Other', 9);
  for (const room of ['csv-c', '%20CSV-C%20']) {
    const lines = await csvLines(await fetch(`${base}/bookings.csv?room=${room}`));
    assert.equal(lines.length, 2, room);
    assert.ok(lines[1].startsWith(`${wanted.id},`));
  }
});

test('GET /bookings.csv gives only the header for a room with no bookings', async () => {
  const response = await fetch(`${base}/bookings.csv?room=Csv-nobody`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), `${CSV_HEADER}\r\n`);
});

test('GET /bookings.csv neutralises formulas from titles', async () => {
  await bookCsv('Csv-E', '=1+1');
  const lines = await csvLines(await fetch(`${base}/bookings.csv?room=Csv-E`));
  assert.ok(lines[1].includes(",'=1+1,"));
});

const csvRowFor = async (room) => {
  const lines = await csvLines(await fetch(`${base}/bookings.csv?room=${encodeURIComponent(room)}`));
  assert.equal(lines.length, 2);
  return lines[1];
};

test('GET /bookings.csv keeps Korean text and emoji over HTTP', async () => {
  const kept = await bookCsv('Csv-한글 🎉', '스터디 모임 🎉');
  assert.equal(
    await csvRowFor('Csv-한글 🎉'),
    `${kept.id},Csv-한글 🎉,스터디 모임 🎉,2027-05-01T05:00:00.000Z,2027-05-01T06:00:00.000Z,confirmed,${kept.createdAt}`,
  );
});

test('GET /bookings.csv quotes a room name with a comma and quotes', async () => {
  const room = 'Csv-F, "big"';
  const kept = await bookCsv(room, 'Plain');
  assert.equal(
    await csvRowFor(room),
    `${kept.id},"Csv-F, ""big""",Plain,2027-05-01T05:00:00.000Z,2027-05-01T06:00:00.000Z,confirmed,${kept.createdAt}`,
  );
});

test('GET /bookings.csv neutralises a room name that starts like a formula', async () => {
  for (const [room, expected] of [['=Csv-G', "'=Csv-G"], ['@Csv-G', "'@Csv-G"], ['-Csv-G', "'-Csv-G"], ['+Csv-G', "'+Csv-G"]]) {
    const kept = await bookCsv(room, 'Plain');
    assert.equal(
      await csvRowFor(room),
      `${kept.id},${expected},Plain,2027-05-01T05:00:00.000Z,2027-05-01T06:00:00.000Z,confirmed,${kept.createdAt}`,
    );
  }
});

test('GET /bookings.csv shows a title changed by PATCH', async () => {
  const kept = await bookCsv('Csv-H', 'Before');
  const response = await patch(kept.id, JSON.stringify({ title: '바뀐 제목, "quoted" 🎉' }));
  assert.equal(response.status, 200);
  assert.equal(
    await csvRowFor('Csv-H'),
    `${kept.id},Csv-H,"바뀐 제목, ""quoted"" 🎉",2027-05-01T05:00:00.000Z,2027-05-01T06:00:00.000Z,confirmed,${kept.createdAt}`,
  );
  const second = await patch(kept.id, JSON.stringify({ title: '=1+1' }));
  assert.equal(second.status, 200);
  assert.equal(
    await csvRowFor('Csv-H'),
    `${kept.id},Csv-H,'=1+1,2027-05-01T05:00:00.000Z,2027-05-01T06:00:00.000Z,confirmed,${kept.createdAt}`,
  );
});

test('GET /bookings.csv shows a room changed by PATCH', async () => {
  const kept = await bookCsv('Csv-I', 'Moved');
  const response = await patch(kept.id, JSON.stringify({ room: '=Csv-J, "new"' }));
  assert.equal(response.status, 200);
  assert.equal((await csvLines(await fetch(`${base}/bookings.csv?room=Csv-I`))).length, 1);
  assert.equal(
    await csvRowFor('=Csv-J, "new"'),
    `${kept.id},"'=Csv-J, ""new""",Moved,2027-05-01T05:00:00.000Z,2027-05-01T06:00:00.000Z,confirmed,${kept.createdAt}`,
  );
});

test('GET /bookings.csv answers a bad room with a JSON 400', async () => {
  for (const query of ['room=', 'room=%20%20', 'room=a&room=b']) {
    const response = await fetch(`${base}/bookings.csv?${query}`);
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('content-disposition'), null);
    assert.ok((await response.json()).error);
  }
});

test('/bookings.csv accepts only GET', async () => {
  const response = await fetch(`${base}/bookings.csv`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('content-type'), 'application/json');
});

test('GET /bookings still answers JSON with the same query checks', async () => {
  const response = await fetch(`${base}/bookings?room=`);
  assert.equal(response.status, 400);
  assert.equal(response.headers.get('content-type'), 'application/json');
  const ok = await fetch(`${base}/bookings?room=Csv-nobody`);
  assert.equal(ok.headers.get('content-type'), 'application/json');
  assert.deepEqual(await ok.json(), []);
});

// Range filter on GET /bookings and GET /bookings.csv.
const bookRange = async (room, hour, endHour = hour + 1) => (await (await post(JSON.stringify({
  room,
  title: `R${hour}`,
  start: `2027-06-01T${String(hour).padStart(2, '0')}:00:00+09:00`,
  end: `2027-06-01T${String(endHour).padStart(2, '0')}:00:00+09:00`,
}))).json()).booking;

const DAY = 'from=2027-06-01T10:00:00%2B09:00&to=2027-06-01T14:00:00%2B09:00';

test('GET /bookings filters by from and to with half-open overlap, sorted by start', async () => {
  const late = await bookRange('Range-A', 13, 14);
  const early = await bookRange('Range-A', 10, 11);
  await bookRange('Range-A', 8, 10); // ends exactly at from
  await bookRange('Range-A', 14, 16); // starts exactly at to
  const middle = await bookRange('Range-A', 11, 12);

  const listed = await (await fetch(`${base}/bookings?room=Range-A&${DAY}`)).json();
  assert.deepEqual(listed.map((item) => item.id), [early.id, middle.id, late.id]);

  // The same instants written with other offsets give the same result.
  const utc = await (await fetch(`${base}/bookings?room=Range-A&from=2027-06-01T01:00:00Z&to=2027-06-01T05:00:00Z`)).json();
  assert.deepEqual(utc.map((item) => item.id), [early.id, middle.id, late.id]);

  const fromOnly = await (await fetch(`${base}/bookings?room=Range-A&from=2027-06-01T12:00:00%2B09:00`)).json();
  assert.equal(fromOnly.length, 2);
  const toOnly = await (await fetch(`${base}/bookings?room=Range-A&to=2027-06-01T10:00:00%2B09:00`)).json();
  assert.equal(toOnly.length, 1);
});

test('GET /bookings.csv filters and sorts like GET /bookings', async () => {
  const b = await bookRange('Range-B', 12, 13);
  const a = await bookRange('Range-B', 10, 11);
  const gone = await bookRange('Range-B', 11, 12);
  await fetch(`${base}/bookings/${gone.id}`, { method: 'DELETE' });
  await bookRange('Range-B', 16, 17);

  for (const extra of ['', '&includeCancelled=true']) {
    const json = await (await fetch(`${base}/bookings?room=Range-B&${DAY}${extra}`)).json();
    const lines = await csvLines(await fetch(`${base}/bookings.csv?room=Range-B&${DAY}${extra}`));
    assert.deepEqual(lines.slice(1).map((line) => line.split(',')[0]), json.map((item) => item.id), extra);
  }
  const lines = await csvLines(await fetch(`${base}/bookings.csv?room=Range-B&${DAY}`));
  assert.deepEqual(lines.slice(1).map((line) => line.split(',')[0]), [a.id, b.id]);
});

test('GET /bookings without a range is also sorted by start', async () => {
  const later = await bookRange('Range-C', 15);
  const sooner = await bookRange('Range-C', 9);
  const listed = await (await fetch(`${base}/bookings?room=Range-C`)).json();
  assert.deepEqual(listed.map((item) => item.id), [sooner.id, later.id]);
});

test('a bad from or to is a JSON 400 on both list endpoints', async () => {
  const cases = {
    'from=nope': /from must be an ISO 8601/,
    'to=2027-06-01T10:00:00': /to must be an ISO 8601/,
    'from=2027-02-30T10:00:00Z': /from must be an ISO 8601/,
    'to=2027-06-01T24:00:00Z': /to must be an ISO 8601/,
    'from=2027-06-01T10:00:00+09:00': /from must be an ISO 8601/, // "+" is read as a space
    'from=': /from must not be empty/,
    'to=%20': /to must not be empty/,
    'from=2027-06-01T10:00:00Z&from=2027-06-01T11:00:00Z': /from may be given only once/,
    'to=2027-06-01T10:00:00Z&to=2027-06-01T11:00:00Z': /to may be given only once/,
    'from=2027-06-01T10:00:00Z&to=2027-06-01T10:00:00Z': /to must be after from/,
    'from=2027-06-01T11:00:00Z&to=2027-06-01T10:00:00Z': /to must be after from/,
  };
  for (const [query, pattern] of Object.entries(cases)) {
    for (const path of ['/bookings', '/bookings.csv']) {
      const response = await fetch(`${base}${path}?${query}`);
      assert.equal(response.status, 400, `${path}?${query}`);
      assert.equal(response.headers.get('content-type'), 'application/json');
      assert.match((await response.json()).error, pattern, `${path}?${query}`);
    }
  }
});

const validBody = (overrides = {}) => ({
  room: 'Ctl Room',
  title: 'Control characters',
  start: '2027-05-01T10:00:00+09:00',
  end: '2027-05-01T11:00:00+09:00',
  ...overrides,
});

async function errorOf(response) {
  assert.equal(response.status, 400);
  return (await response.json()).error;
}

test('POST refuses control characters and over-long room and title', async () => {
  for (const field of ['room', 'title']) {
    for (const bad of ['a\nb', 'a\r\nBcc: x', 'a\tb', 'a\x00b', 'a\x7fb', 'trailing\n']) {
      const error = await errorOf(await post(JSON.stringify(validBody({ [field]: bad }))));
      assert.equal(error, `${field} must not contain control characters`);
    }
    const tooLong = await errorOf(await post(JSON.stringify(validBody({ [field]: 'x'.repeat(201) }))));
    assert.equal(tooLong, `${field} must be at most 200 characters`);
  }
});

test('POST accepts 200 characters after trimming', async () => {
  const response = await post(JSON.stringify(validBody({ room: ` ${'r'.repeat(200)} `, title: 't'.repeat(200) })));
  assert.equal(response.status, 201);
  assert.equal((await response.json()).booking.room, 'r'.repeat(200));
});

test('PATCH refuses control characters and over-long room and title', async () => {
  const created = await post(JSON.stringify(validBody({ room: 'Patch Ctl Room' })));
  const { booking } = await created.json();
  for (const field of ['room', 'title']) {
    assert.equal(
      await errorOf(await patch(booking.id, JSON.stringify({ [field]: 'a\r\nb' }))),
      `${field} must not contain control characters`,
    );
    assert.equal(
      await errorOf(await patch(booking.id, JSON.stringify({ [field]: 'x'.repeat(201) }))),
      `${field} must be at most 200 characters`,
    );
  }
  const unchanged = await (await fetch(`${base}/bookings/${booking.id}`)).json();
  assert.equal(unchanged.room, 'Patch Ctl Room');
  assert.equal(unchanged.title, 'Control characters');
});

test('refuses to start with an invalid sender', () => {
  for (const from of ['no-at-sign', 'a b@example.com', 'a@example.com\r\nBcc: x@example.com', 'a@b@c', 'a\x00@example.com', '@example.com', 'a@']) {
    assert.throws(() => createApp({ from }), /invalid MAIL_FROM/, JSON.stringify(from));
  }
});

test('JSON answers carry no-store and nosniff headers', async () => {
  for (const response of [
    await fetch(`${base}/health`),
    await fetch(`${base}/bookings`),
    await post('not json'),
    await fetch(`${base}/nowhere`),
  ]) {
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('other paths and methods keep answering 404', async () => {
  for (const [method, path] of [['DELETE', '/bookings'], ['POST', '/health'], ['HEAD', '/bookings'], ['POST', '/bookings/x'], ['GET', '/']]) {
    const response = await fetch(`${base}${path}`, { method });
    assert.equal(response.status, 404, `${method} ${path}`);
    assert.equal(response.headers.get('allow'), null);
  }
});

test('a declared body length over the limit is refused with 413', async () => {
  const response = await post('x'.repeat(10_001));
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: 'request body is too large' });
  assert.equal((await post('x'.repeat(10_000))).status, 400);
});

test('a request target that is not a path gets 400, not 500', async () => {
  const { port } = app.address();
  const socket = connect(port, '127.0.0.1');
  socket.end('GET // HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  let raw = '';
  for await (const chunk of socket) raw += chunk;
  assert.match(raw, /^HTTP\/1\.1 400 /);
  assert.match(raw, /"error":"invalid request URL"/);
});

const ICS_CRLF = '\r\n';
const unfoldIcs = (text) => text.replace(/\r\n[ \t]/g, '');
const bookIcs = async (room, title = 'ICS test', hour = 14) => (await (await post(JSON.stringify({
  room,
  title,
  start: `2027-06-01T${String(hour).padStart(2, '0')}:00:00+09:00`,
  end: `2027-06-01T${String(hour + 1).padStart(2, '0')}:00:00+09:00`,
}))).json()).booking;

test('GET /bookings.ics sends an iCalendar download with safe headers', async () => {
  const kept = await bookIcs('Ics-A', 'Kept, "quoted"; yes', 14);
  const response = await fetch(`${base}/bookings.ics?room=ics-a`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="bookings.ics"');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const text = await response.text();
  assert.ok(text.startsWith(`BEGIN:VCALENDAR${ICS_CRLF}VERSION:2.0${ICS_CRLF}`));
  assert.ok(text.endsWith(`END:VCALENDAR${ICS_CRLF}`));
  for (const line of text.split(ICS_CRLF)) assert.ok(Buffer.byteLength(line) <= 75);
  const lines = unfoldIcs(text).split(ICS_CRLF);
  assert.ok(lines.includes(`UID:${kept.id}@study-meetup-booking.invalid`));
  assert.ok(lines.includes('DTSTART:20270601T050000Z'));
  assert.ok(lines.includes('DTEND:20270601T060000Z'));
  assert.ok(lines.includes('SUMMARY:Kept\\, "quoted"\\; yes'));
  assert.ok(lines.includes('LOCATION:Ics-A'));
  assert.ok(lines.includes('STATUS:CONFIRMED'));
  assert.equal(lines.filter((line) => line === 'BEGIN:VEVENT').length, 1);
});

test('GET /bookings.ics leaves out cancelled bookings unless includeCancelled=true', async () => {
  const kept = await bookIcs('Ics-B', 'Kept', 10);
  const gone = await bookIcs('Ics-B', 'Gone', 12);
  await fetch(`${base}/bookings/${gone.id}`, { method: 'DELETE' });

  const byDefault = unfoldIcs(await (await fetch(`${base}/bookings.ics?room=Ics-B`)).text());
  assert.ok(byDefault.includes(`UID:${kept.id}@study-meetup-booking.invalid`));
  assert.ok(!byDefault.includes(`UID:${gone.id}@`));

  const all = unfoldIcs(await (await fetch(`${base}/bookings.ics?room=Ics-B&includeCancelled=true`)).text());
  assert.ok(all.includes(`UID:${gone.id}@study-meetup-booking.invalid${ICS_CRLF}DTSTAMP:`));
  assert.ok(all.includes(`STATUS:CANCELLED${ICS_CRLF}END:VEVENT`));

  const notExactly = unfoldIcs(await (await fetch(`${base}/bookings.ics?room=Ics-B&includeCancelled=1`)).text());
  assert.ok(!notExactly.includes(`UID:${gone.id}@`));
});

test('GET /bookings.ics takes the same range and room checks as the list', async () => {
  const early = await bookIcs('Ics-C', 'Early', 14); // 05:00Z-06:00Z
  const late = await bookIcs('Ics-C', 'Late', 15); // 06:00Z-07:00Z
  const uids = (text) => unfoldIcs(text).split(ICS_CRLF).filter((line) => line.startsWith('UID:'));

  // A booking that only touches the edge of the range is left out.
  const touching = uids(await (await fetch(`${base}/bookings.ics?room=ics-c&from=2027-06-01T06:00:00Z&to=2027-06-01T08:00:00Z`)).text());
  assert.deepEqual(touching, [`UID:${late.id}@study-meetup-booking.invalid`]);
  const before = uids(await (await fetch(`${base}/bookings.ics?room=ics-c&to=2027-06-01T05:00:00Z`)).text());
  assert.deepEqual(before, []);

  // Same order as GET /bookings.
  const json = await (await fetch(`${base}/bookings?room=ics-c`)).json();
  const ics = uids(await (await fetch(`${base}/bookings.ics?room=ics-c`)).text());
  assert.deepEqual(ics, json.map((item) => `UID:${item.id}@study-meetup-booking.invalid`));
  assert.equal(json[0].id, early.id);
});

test('GET /bookings.ics answers a bad query with a JSON 400', async () => {
  for (const query of ['room=', 'room=a&room=b', 'from=2027-06-01', 'from=2027-06-02T00:00:00Z&to=2027-06-01T00:00:00Z']) {
    const response = await fetch(`${base}/bookings.ics?${query}`);
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.ok((await response.json()).error);
  }
});

test('/bookings.ics accepts only GET', async () => {
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    const response = await fetch(`${base}/bookings.ics`, { method });
    assert.equal(response.status, 404, method);
    assert.equal(response.headers.get('content-type'), 'application/json');
  }
});

test('GET /bookings.ics folds a long Korean title within 75 octets', async () => {
  await bookIcs('Ics-D', '가'.repeat(200), 10);
  const text = await (await fetch(`${base}/bookings.ics?room=Ics-D`)).text();
  for (const line of text.split(ICS_CRLF)) {
    assert.ok(Buffer.byteLength(line) <= 75, `line too long: ${line}`);
    assert.equal(line.includes('�'), false);
  }
  assert.ok(unfoldIcs(text).includes(`SUMMARY:${'가'.repeat(200)}${ICS_CRLF}`));
});

test('GET /bookings/:id.ics returns one booking as an iCalendar file', async () => {
  const kept = await bookIcs('Ics-E', 'One', 10);
  const response = await fetch(`${base}/bookings/${kept.id}.ics`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="booking.ics"');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const lines = unfoldIcs(await response.text()).split(ICS_CRLF);
  assert.equal(lines.filter((line) => line === 'BEGIN:VEVENT').length, 1);
  assert.ok(lines.includes(`UID:${kept.id}@study-meetup-booking.invalid`));
  assert.ok(lines.includes('STATUS:CONFIRMED'));
});

test('GET /bookings/:id.ics still returns a cancelled booking, marked CANCELLED', async () => {
  const gone = await bookIcs('Ics-F', 'Gone', 10);
  await fetch(`${base}/bookings/${gone.id}`, { method: 'DELETE' });
  const response = await fetch(`${base}/bookings/${gone.id}.ics`);
  assert.equal(response.status, 200);
  assert.ok((await response.text()).includes(`STATUS:CANCELLED${ICS_CRLF}`));
});

test('GET /bookings/:id.ics answers 404 as JSON for an unknown id', async () => {
  const response = await fetch(`${base}/bookings/00000000-0000-4000-8000-000000000000.ics`);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.deepEqual(await response.json(), { error: 'booking not found' });
});

test('/bookings/:id.ics does not answer as the JSON booking', async () => {
  const kept = await bookIcs('Ics-G', 'Not json', 10);
  const text = await (await fetch(`${base}/bookings/${kept.id}.ics`)).text();
  assert.throws(() => JSON.parse(text));
});

// GET /availability: free slots of one room, same room key and confirmed-only rules as the list.
const availability = (query) => fetch(`${base}/availability?${query}`);
const bookSlot = async (room, start, end) => (await (await post(JSON.stringify({
  room,
  title: 'Availability',
  start,
  end,
}))).json()).booking;

test('GET /availability returns the whole range as one slot when the room has no bookings', async () => {
  const response = await availability('room=Avail-Empty&from=2027-07-01T10:00:00Z&to=2027-07-01T14:00:00Z');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.deepEqual(await response.json(), {
    room: 'Avail-Empty',
    from: '2027-07-01T10:00:00.000Z',
    to: '2027-07-01T14:00:00.000Z',
    slots: [{ start: '2027-07-01T10:00:00.000Z', end: '2027-07-01T14:00:00.000Z' }],
  });
});

test('GET /availability cuts bookings at the range edges and leaves the gaps', async () => {
  await bookSlot('Avail-Cut', '2027-07-02T09:00:00Z', '2027-07-02T11:00:00Z');
  await bookSlot('Avail-Cut', '2027-07-02T13:00:00Z', '2027-07-02T14:00:00Z');
  await bookSlot('Avail-Cut', '2027-07-02T20:00:00Z', '2027-07-02T21:00:00Z'); // outside the range
  const body = await (await availability('room=Avail-Cut&from=2027-07-02T10:00:00Z&to=2027-07-02T15:00:00Z')).json();
  assert.deepEqual(body.slots, [
    { start: '2027-07-02T11:00:00.000Z', end: '2027-07-02T13:00:00.000Z' },
    { start: '2027-07-02T14:00:00.000Z', end: '2027-07-02T15:00:00.000Z' },
  ]);
});

test('GET /availability answers an empty slot list when the range is full', async () => {
  await bookSlot('Avail-Full', '2027-07-03T10:00:00Z', '2027-07-03T12:00:00Z');
  await bookSlot('Avail-Full', '2027-07-03T12:00:00Z', '2027-07-03T14:00:00Z');
  const body = await (await availability('room=Avail-Full&from=2027-07-03T10:30:00Z&to=2027-07-03T13:00:00Z')).json();
  assert.deepEqual(body.slots, []);
});

test('GET /availability matches the room like the list does and ignores other rooms and cancelled bookings', async () => {
  const mine = await bookSlot('Avail-Key', '2027-07-04T10:00:00Z', '2027-07-04T11:00:00Z');
  await bookSlot('Avail-Other', '2027-07-04T11:00:00Z', '2027-07-04T12:00:00Z');
  const cancelled = await bookSlot('Avail-Key', '2027-07-04T12:00:00Z', '2027-07-04T13:00:00Z');
  await fetch(`${base}/bookings/${cancelled.id}`, { method: 'DELETE' });

  const range = 'from=2027-07-04T09:00:00Z&to=2027-07-04T14:00:00Z';
  const expected = [
    { start: '2027-07-04T09:00:00.000Z', end: '2027-07-04T10:00:00.000Z' },
    { start: '2027-07-04T11:00:00.000Z', end: '2027-07-04T14:00:00.000Z' },
  ];
  for (const room of ['Avail-Key', 'avail-key', '%20AVAIL-KEY%20']) {
    const body = await (await availability(`room=${room}&${range}`)).json();
    assert.deepEqual(body.slots, expected, room);
  }
  // Cancelled bookings never block, so asking for them changes nothing. The booking itself still exists.
  const withCancelled = await (await availability(`room=Avail-Key&${range}&includeCancelled=true`)).json();
  assert.deepEqual(withCancelled.slots, expected);
  assert.equal((await (await fetch(`${base}/bookings/${mine.id}`)).json()).status, 'confirmed');
});

test('GET /availability returns the room as written (trimmed), with UTC times for any offset', async () => {
  const body = await (await availability('room=%20Avail-Offset%20&from=2027-07-05T19:00:00%2B09:00&to=2027-07-05T21:00:00%2B09:00')).json();
  assert.equal(body.room, 'Avail-Offset');
  assert.equal(body.from, '2027-07-05T10:00:00.000Z');
  assert.equal(body.to, '2027-07-05T12:00:00.000Z');
});

test('GET /availability answers 400 as JSON for missing, repeated, empty or invalid parameters', async () => {
  const cases = {
    'from=2027-07-01T10:00:00Z&to=2027-07-01T14:00:00Z': /room is required/,
    'room=A&to=2027-07-01T14:00:00Z': /from is required/,
    'room=A&from=2027-07-01T10:00:00Z': /to is required/,
    'room=A&room=B&from=2027-07-01T10:00:00Z&to=2027-07-01T14:00:00Z': /room may be given only once/,
    'room=%20&from=2027-07-01T10:00:00Z&to=2027-07-01T14:00:00Z': /room must not be empty/,
    'room=A&from=&to=2027-07-01T14:00:00Z': /from must not be empty/,
    'room=A&from=2027-07-01T10:00:00Z&to=2027-07-01T14:00:00': /to must be an ISO 8601/,
    'room=A&from=2027-07-01T10:00:00+09:00&to=2027-07-01T14:00:00Z': /from must be an ISO 8601/, // "+" is read as a space
    'room=A&from=2027-07-01T10:00:00Z&to=2027-07-01T10:00:00Z': /to must be after from/,
    'room=A&from=2027-07-01T14:00:00Z&to=2027-07-01T10:00:00Z': /to must be after from/,
  };
  for (const [query, message] of Object.entries(cases)) {
    const response = await availability(query);
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get('content-type'), 'application/json', query);
    assert.match((await response.json()).error, message, query);
  }
});

test('GET /availability accepts only GET; other methods get the usual 404', async () => {
  const response = await fetch(`${base}/availability?room=A&from=2027-07-01T10:00:00Z&to=2027-07-01T14:00:00Z`, { method: 'POST' });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'not found' });
});

test('GET /bookings keeps accepting from or to on its own', async () => {
  const ok = await fetch(`${base}/bookings?room=Avail-Cut&to=2027-07-02T12:00:00Z`);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).length, 1);
  const fromOnly = await fetch(`${base}/bookings?room=Avail-Cut&from=2027-07-02T12:00:00Z`);
  assert.equal(fromOnly.status, 200);
});

// GET /rooms. Each test starts its own app, so the room list is exactly what that test booked.
async function withFreshApp(run) {
  const fresh = createApp();
  fresh.listen(0, '127.0.0.1');
  await once(fresh, 'listening');
  try {
    await run(`http://127.0.0.1:${fresh.address().port}`);
  } finally {
    fresh.closeAllConnections();
    await new Promise((resolve) => fresh.close(resolve));
  }
}

const bookAt = (base, room, day, hour) => fetch(`${base}/bookings`, {
  method: 'POST',
  body: JSON.stringify({
    room,
    title: 'Room list',
    start: `2027-06-${day}T${hour}:00:00+09:00`,
    end: `2027-06-${day}T${String(Number(hour) + 1).padStart(2, '0')}:00:00+09:00`,
  }),
});

test('GET /rooms answers an empty list when nothing is booked', async () => {
  await withFreshApp(async (base) => {
    const response = await fetch(`${base}/rooms`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.deepEqual(await response.json(), { rooms: [] });
  });
});

test('GET /rooms counts confirmed and cancelled bookings and sorts by room key', async () => {
  await withFreshApp(async (base) => {
    const beta = await (await bookAt(base, 'Beta', '01', '09')).json();
    await fetch(`${base}/bookings/${beta.booking.id}`, { method: 'DELETE' });
    await bookAt(base, 'Beta', '02', '09');
    await bookAt(base, 'alpha', '03', '09');
    await sleep(5); // the earlier booking must get the earlier createdAt, so "alpha" is the name shown
    await bookAt(base, ' ALPHA ', '04', '09');
    const gone = await (await bookAt(base, 'Gamma', '05', '09')).json();
    await fetch(`${base}/bookings/${gone.booking.id}`, { method: 'DELETE' });

    const rooms = async (query) => (await (await fetch(`${base}/rooms${query}`)).json()).rooms;
    // Sorted by room key: "alpha" < "beta" < "gamma". Beta is named after its earliest booking.
    assert.deepEqual(await rooms(''), [
      { room: 'alpha', confirmed: 2, cancelled: 0 },
      { room: 'Beta', confirmed: 1, cancelled: 1 },
    ]);
    assert.deepEqual(await rooms('?includeCancelled=true'), [
      { room: 'alpha', confirmed: 2, cancelled: 0 },
      { room: 'Beta', confirmed: 1, cancelled: 1 },
      { room: 'Gamma', confirmed: 0, cancelled: 1 },
    ]);
  });
});

test('GET /rooms includes cancelled-only rooms only for includeCancelled=true, exactly', async () => {
  await withFreshApp(async (base) => {
    const only = await (await bookAt(base, 'Cancelled Room', '06', '09')).json();
    await fetch(`${base}/bookings/${only.booking.id}`, { method: 'DELETE' });
    for (const query of ['', '?includeCancelled=1', '?includeCancelled=false', '?includeCancelled=TRUE']) {
      assert.deepEqual((await (await fetch(`${base}/rooms${query}`)).json()).rooms, [], query);
    }
    assert.deepEqual((await (await fetch(`${base}/rooms?includeCancelled=true`)).json()).rooms, [
      { room: 'Cancelled Room', confirmed: 0, cancelled: 1 },
    ]);
  });
});

test('GET /rooms keeps the room name when includeCancelled is switched on', async () => {
  await withFreshApp(async (base) => {
    // The earlier booking is cancelled and written as "Lab"; the later confirmed one is "lab".
    const first = await (await bookAt(base, 'Lab', '07', '09')).json();
    await sleep(5);
    await bookAt(base, 'lab', '07', '11');
    await fetch(`${base}/bookings/${first.booking.id}`, { method: 'DELETE' });
    const names = async (query) => (await (await fetch(`${base}/rooms${query}`)).json()).rooms;
    assert.deepEqual(await names(''), [{ room: 'Lab', confirmed: 1, cancelled: 1 }]);
    assert.deepEqual(await names('?includeCancelled=true'), [{ room: 'Lab', confirmed: 1, cancelled: 1 }]);
  });
});

test('GET /rooms ignores room, from, to and other parameters', async () => {
  await withFreshApp(async (base) => {
    await bookAt(base, 'Ignored Params', '08', '09');
    const plain = await (await fetch(`${base}/rooms`)).json();
    for (const query of ['?room=Nope', '?from=not-a-time&to=', '?room=A&room=B&foo=bar']) {
      const response = await fetch(`${base}/rooms${query}`);
      assert.equal(response.status, 200, query);
      assert.deepEqual(await response.json(), plain, query);
    }
  });
});

test('/rooms accepts only GET; other methods and sub-paths get the usual 404 JSON', async () => {
  await withFreshApp(async (base) => {
    for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) {
      const response = await fetch(`${base}/rooms`, { method, body: method === 'POST' ? '{}' : undefined });
      assert.equal(response.status, 404, method);
      assert.deepEqual(await response.json(), { error: 'not found' }, method);
    }
    const head = await fetch(`${base}/rooms`, { method: 'HEAD' });
    assert.equal(head.status, 404);
    const sub = await fetch(`${base}/rooms/anything`);
    assert.equal(sub.status, 404);
    assert.deepEqual(await sub.json(), { error: 'not found' });
  });
});
