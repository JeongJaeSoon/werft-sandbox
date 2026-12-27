import { createServer } from 'node:http';
import { confirmationMail } from './mail.js';
import { BookingError, createStore, occurrencesOf } from './store.js';

const MAX_BODY_BYTES = 10_000;

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new BookingError(413, 'request body is too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BookingError(400, 'request body must be JSON');
  }
}

function toJson(booking) {
  return {
    ...booking,
    ...(booking.recurrence && {
      occurrences: occurrencesOf(booking).map((o) => ({
        index: o.index,
        start: new Date(o.start).toISOString(),
        end: new Date(o.end).toISOString(),
        status: o.status,
      })),
    }),
    start: new Date(booking.start).toISOString(),
    end: new Date(booking.end).toISOString(),
    createdAt: new Date(booking.createdAt).toISOString(),
  };
}

export function createApp({
  store = createStore(),
  from = 'meetups@example.com',
  timeZone = 'Asia/Seoul',
} = {}) {
  async function route(request) {
    const { pathname } = new URL(request.url, 'http://localhost');
    if (pathname === '/health' && (request.method === 'GET' || request.method === 'HEAD')) return [200, { ok: true }];
    if (pathname === '/bookings') {
      if (request.method === 'GET') return [200, store.list().map(toJson)];
      if (request.method === 'POST') {
        const booking = store.create(await readJson(request));
        const mail = confirmationMail(booking, { from, timeZone });
        return [201, { booking: toJson(booking), mail }];
      }
    }
    const match = pathname.match(/^\/bookings\/([^/]+)$/);
    const occurrence = pathname.match(/^\/bookings\/([^/]+)\/occurrences\/(\d+)$/);
    if (occurrence && request.method === 'DELETE') {
      return [200, toJson(store.cancelOccurrence(occurrence[1], Number(occurrence[2])))];
    }
    if (match && request.method === 'DELETE') return [200, toJson(store.cancel(match[1]))];
    throw new BookingError(404, 'not found');
  }

  return createServer(async (request, response) => {
    let status;
    let body;
    try {
      [status, body] = await route(request);
    } catch (error) {
      if (!(error instanceof BookingError)) console.error(error);
      status = error instanceof BookingError ? error.status : 500;
      body = { error: status === 500 ? 'internal error' : error.message };
    }
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  });
}
