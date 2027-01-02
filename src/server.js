import { createServer } from 'node:http';
import { freeSlots } from './availability.js';
import { bookingsToCsv } from './csv.js';
import { etagOf, etagOfIcs, ifMatchAllows, ifNoneMatchMatches, parseIfMatch } from './etag.js';
import { bookingsToIcs } from './ics.js';
import { confirmationMail, seriesConfirmationMail } from './mail.js';
import { expandRecurrence } from './recurrence.js';
import { BookingError, createStore, IDEMPOTENCY_KEY_PATTERN, parseTime } from './store.js';
import { hasControlChars } from './text.js';

const MAX_BODY_BYTES = 10_000;

// Reads the Idempotency-Key header of POST /bookings. `rawHeaders` is used so that a repeated header is
// seen as repeated (Node's `headers` object would merge it). Optional spaces and tabs around the value
// are not part of it, as in HTTP. Returns undefined when the header is absent.
function readIdempotencyKey(request) {
  const values = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index].toLowerCase() === 'idempotency-key') values.push(request.rawHeaders[index + 1]);
  }
  if (values.length === 0) return undefined;
  if (values.length > 1) throw new BookingError(400, 'Idempotency-Key may be given only once');
  const key = values[0].replace(/^[ \t]+|[ \t]+$/g, '');
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new BookingError(400, 'Idempotency-Key must be 1 to 255 visible ASCII characters');
  }
  return key;
}

// Reads the If-Match header of PATCH and DELETE /bookings/:id and returns the function `store` calls with the
// stored booking, or `undefined` when there is no header (no condition). `rawHeaders` is used so that every
// repeated line is seen: they are one list (RFC 9110), but each must be valid, see `parseIfMatch`.
function readIfMatch(request) {
  const condition = readTagCondition(request, 'if-match', 'If-Match must be * or a list of entity-tags');
  if (condition === undefined) return undefined;
  return (booking) => ifMatchAllows(condition, etagOf(toJson(booking)));
}

// Parses every line of one conditional header (`name` in lower case) with the strict grammar of `parseIfMatch`.
// Returns `undefined` when the header is absent; a malformed one is a 400 with `message`.
function readTagCondition(request, name, message) {
  const values = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index].toLowerCase() === name) values.push(request.rawHeaders[index + 1]);
  }
  const condition = parseIfMatch(values);
  if (condition === null) throw new BookingError(400, message);
  return condition;
}

async function readJson(request) {
  // A declared length over the limit is refused before any of the body is read.
  const declared = Number(request.headers['content-length']);
  if (declared > MAX_BODY_BYTES) throw new BookingError(413, 'request body is too large');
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
    start: new Date(booking.start).toISOString(),
    end: new Date(booking.end).toISOString(),
    createdAt: new Date(booking.createdAt).toISOString(),
  };
}

const DEFAULT_FROM = 'meetups@example.com';
const DEFAULT_TIME_ZONE = 'Asia/Seoul';

// An empty value (for example `TIMEZONE=` in .env) means "not set".
function textOrDefault(value, fallback) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}

// An empty value falls back to the default (see textOrDefault). A value that is set must look like
// `name@domain` with no spaces or control characters, so it can never break a mail header.
function resolveFrom(value) {
  const from = textOrDefault(value, DEFAULT_FROM);
  if (hasControlChars(from) || !/^[^\s@<>]+@[^\s@<>]+$/.test(from)) {
    throw new Error(`invalid MAIL_FROM: ${JSON.stringify(from)} (use an address such as meetups@example.com)`);
  }
  return from;
}

function resolveTimeZone(value) {
  const timeZone = textOrDefault(value, DEFAULT_TIME_ZONE);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    throw new Error(`invalid time zone: "${timeZone}" (use an IANA name such as Asia/Seoul)`);
  }
  return timeZone;
}

// `from` and `to` are optional ISO 8601 times with an offset, checked like `start` and `end`.
// A "+" offset must be sent as %2B: a literal "+" in a query string is read as a space.
function parseTimeParam(searchParams, name) {
  const values = searchParams.getAll(name);
  if (values.length > 1) throw new BookingError(400, `${name} may be given only once`);
  if (values.length === 0) return undefined;
  if (values[0].trim() === '') throw new BookingError(400, `${name} must not be empty`);
  return parseTime(values[0], name);
}

// `room` is optional here (GET /bookings) or required (GET /availability, see parseAvailabilityQuery).
function parseRoomParam(searchParams) {
  const rooms = searchParams.getAll('room');
  if (rooms.length > 1) throw new BookingError(400, 'room may be given only once');
  if (rooms.length === 1 && rooms[0].trim() === '') throw new BookingError(400, 'room must not be empty');
  return rooms[0];
}

// `from` and `to`, each optional on its own. When both are given, `to` must be after `from`.
function parseRange(searchParams) {
  const from = parseTimeParam(searchParams, 'from');
  const to = parseTimeParam(searchParams, 'to');
  if (from !== undefined && to !== undefined && to <= from) {
    throw new BookingError(400, 'to must be after from');
  }
  return { from, to };
}

// Only the exact value `true` includes cancelled bookings; any other value (or none) does not.
// Given more than once it is a 400, like the other filters.
function parseIncludeCancelled(searchParams) {
  const values = searchParams.getAll('includeCancelled');
  if (values.length > 1) throw new BookingError(400, 'includeCancelled may be given only once');
  return values[0] === 'true';
}

// A path segment is decoded once, after the route has been matched, so an encoded "/" (%2F) never
// splits a segment. A malformed escape (for example "%E0%A4%A") is a 400, not a 500.
function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new BookingError(400, 'invalid request URL');
  }
}

// The client went away while the request was still being read. There is nobody left to answer.
function isClientAbort(error, request) {
  return error?.code === 'ECONNRESET' || (request.aborted === true && error?.message === 'aborted');
}

// `seriesId` is optional and compared exactly (no trimming or case folding). An empty or blank value
// or a repeated one is a 400.
function parseSeriesIdParam(searchParams) {
  const values = searchParams.getAll('seriesId');
  if (values.length > 1) throw new BookingError(400, 'seriesId may be given only once');
  if (values.length === 1 && values[0].trim() === '') throw new BookingError(400, 'seriesId must not be empty');
  return values[0];
}

// Shared by GET /bookings, GET /bookings.csv and GET /bookings.ics so all validate the query the same way.
function parseListQuery(searchParams) {
  const includeCancelled = parseIncludeCancelled(searchParams);
  const room = parseRoomParam(searchParams);
  const seriesId = parseSeriesIdParam(searchParams);
  const { from, to } = parseRange(searchParams);
  return { includeCancelled, room, seriesId, from, to };
}

// GET /availability needs the room and both times. Cancelled bookings never block a room, so
// there is no includeCancelled option: any other query parameter is ignored, as on the list endpoints.
function parseAvailabilityQuery(searchParams) {
  if (!searchParams.has('room')) throw new BookingError(400, 'room is required');
  if (!searchParams.has('from')) throw new BookingError(400, 'from is required');
  if (!searchParams.has('to')) throw new BookingError(400, 'to is required');
  const room = parseRoomParam(searchParams);
  return { room, ...parseRange(searchParams) };
}

const JSON_HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};
const CSV_HEADERS = {
  'content-type': 'text/csv; charset=utf-8',
  'content-disposition': 'attachment; filename="bookings.csv"',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};
// The file name is fixed here, never built from the request.
const ICS_HEADERS = {
  'content-type': 'text/calendar; charset=utf-8',
  'content-disposition': 'attachment; filename="bookings.ics"',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};
// The answers that describe one booking carry its ETag (see `etag.js`).
const withEtag = (booking) => ({ ...JSON_HEADERS, etag: etagOf(booking) });
const ICS_ITEM_HEADERS = { ...ICS_HEADERS, 'content-disposition': 'attachment; filename="booking.ics"' };
// A 304 keeps the validator and the two no-store/nosniff headers, and has no body and no Content-Type.
const notModified = (etag) => ({ etag, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });

export function createApp({
  store = createStore(),
  from,
  timeZone,
} = {}) {
  // Resolve once at startup so a bad setting fails here, not in the middle of a POST
  // after the booking has already been stored.
  from = resolveFrom(from);
  timeZone = resolveTimeZone(timeZone);

  async function route(request) {
    let url;
    try {
      url = new URL(request.url, 'http://localhost');
    } catch {
      // For example a request target of "//": not a path this API can route.
      throw new BookingError(400, 'invalid request URL');
    }
    const { pathname, searchParams } = url;
    if (pathname === '/health' && (request.method === 'GET' || request.method === 'HEAD')) return [200, { ok: true }];
    if (pathname === '/bookings.csv' && request.method === 'GET') {
      return [200, bookingsToCsv(store.list(parseListQuery(searchParams))), CSV_HEADERS];
    }
    // Shared with GET /bookings.csv: the same bookings, order and query checks.
    if (pathname === '/bookings.ics' && request.method === 'GET') {
      return [200, bookingsToIcs(store.list(parseListQuery(searchParams))), ICS_HEADERS];
    }
    // Rooms that appear in the bookings, with their counts. Only GET; `from`, `to` and other
    // parameters are ignored. Cancelled-only rooms appear only with includeCancelled=true.
    if (pathname === '/rooms' && request.method === 'GET') {
      return [200, { rooms: store.rooms({ includeCancelled: parseIncludeCancelled(searchParams) }) }];
    }
    // Free time of one room. Uses the same confirmed, same-room overlap as the list, then the gaps.
    if (pathname === '/availability' && request.method === 'GET') {
      const { room, from, to } = parseAvailabilityQuery(searchParams);
      const bookings = store.list({ room, from, to });
      const slots = freeSlots(bookings, from, to).map((slot) => ({
        start: new Date(slot.start).toISOString(),
        end: new Date(slot.end).toISOString(),
      }));
      return [200, {
        room: room.trim(),
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
        slots,
      }];
    }
    // Several bookings of one room at once, all or none. Must come before the generic /bookings/:id match.
    if (pathname === '/bookings/recurring' && request.method === 'POST') {
      const idempotencyKey = readIdempotencyKey(request);
      const input = await readJson(request);
      const { response } = store.createSeries(input, {
        idempotencyKey,
        expand: (series) => expandRecurrence({ ...series, timeZone }),
        respond: ({ seriesId, bookings }) => ({
          seriesId,
          bookings: bookings.map(toJson),
          mail: seriesConfirmationMail(bookings, { from, timeZone }),
        }),
      });
      return [201, response];
    }
    // Deletes old bookings for good (or, with dryRun, only counts them). Only POST, like recurring; the
    // Idempotency-Key header is not read. Must come before the generic /bookings/:id match.
    if (pathname === '/bookings/prune' && request.method === 'POST') {
      const result = store.prune(await readJson(request));
      return [200, {
        before: new Date(result.before).toISOString(),
        scope: result.scope,
        dryRun: result.dryRun,
        matched: result.matched,
        protected: result.protected,
        pruned: result.pruned,
        bookings: result.bookings.map(toJson),
        bookingsTruncated: result.bookingsTruncated,
      }];
    }
    if (pathname === '/bookings') {
      if (request.method === 'GET') return [200, store.list(parseListQuery(searchParams)).map(toJson)];
      if (request.method === 'POST') {
        const idempotencyKey = readIdempotencyKey(request);
        const input = await readJson(request);
        // The answer is built inside store.createOnce, before the booking is saved, so a retry gets the same answer back.
        const { response } = store.createOnce(input, {
          idempotencyKey,
          respond: (booking) => ({
            booking: toJson(booking),
            mail: confirmationMail(booking, { from, timeZone }),
          }),
        });
        // A retry gets the stored answer, so its ETag is worked out from that answer, not from the booking now.
        return [201, response, withEtag(response.booking)];
      }
    }
    // Changes the room and/or title of a whole series (PATCH), or cancels it (DELETE). `from` is checked before
    // the series is looked up, so a bad `from` is a 400 even for an unknown series. Other methods fall through
    // to the 404 below.
    const seriesMatch = pathname.match(/^\/bookings\/series\/([^/]+)$/);
    if (seriesMatch && request.method === 'PATCH') {
      const seriesId = decodeSegment(seriesMatch[1]);
      const fromTime = parseTimeParam(searchParams, 'from');
      const { bookings, ...counts } = store.updateSeries(seriesId, await readJson(request), { from: fromTime });
      // Like PATCH /bookings/:id, a real change renews the confirmation mail (one summary mail here).
      const mail = bookings.length > 0 ? seriesConfirmationMail(bookings, { from, timeZone }) : null;
      return [200, { seriesId, ...counts, bookings: bookings.map(toJson), mail }];
    }
    if (seriesMatch && request.method === 'DELETE') {
      const seriesId = decodeSegment(seriesMatch[1]);
      const from = parseTimeParam(searchParams, 'from');
      const { bookings, ...counts } = store.cancelSeries(seriesId, { from });
      return [200, { seriesId, ...counts, bookings: bookings.map(toJson) }];
    }
    const match = pathname.match(/^\/bookings\/([^/]+)$/);
    if (match) {
      // The segment is decoded once, here. A "<id>.ics" segment (also "<id>%2Eics") is the calendar file of
      // one booking; the check comes after decoding and before the generic /bookings/:id handling below.
      const segment = decodeSegment(match[1]);
      const isIcs = segment.length > '.ics'.length && segment.endsWith('.ics');
      // GET and HEAD of the calendar file of one booking. HEAD answers the same; the body is left out when the
      // answer is written (see the end of createServer). Like the JSON form below, If-None-Match is read before
      // the lookup and compared with the ETag of the rendered text, which is a different value from etagOf.
      if (isIcs && (request.method === 'GET' || request.method === 'HEAD')) {
        const condition = readTagCondition(request, 'if-none-match', 'If-None-Match must be * or a list of entity-tags');
        const booking = store.get(segment.slice(0, -'.ics'.length));
        if (!booking) throw new BookingError(404, 'booking not found');
        const ics = bookingsToIcs([booking]);
        const etag = etagOfIcs(ics);
        if (condition && ifNoneMatchMatches(condition, etag)) return [304, '', notModified(etag)];
        return [200, ics, { ...ICS_ITEM_HEADERS, etag }];
      }
      // HEAD answers exactly like GET for a booking id: the same checks and headers. The body is left out when
      // the answer is written (see the end of createServer).
      if (request.method === 'GET' || request.method === 'HEAD') {
        // If-None-Match is read (and a malformed one refused) before the lookup, like If-Match above. It is
        // evaluated here only: the other GET and HEAD answers ignore it.
        const condition = readTagCondition(request, 'if-none-match', 'If-None-Match must be * or a list of entity-tags');
        const booking = store.get(segment);
        if (!booking) throw new BookingError(404, 'booking not found');
        const json = toJson(booking);
        const etag = etagOf(json);
        if (condition && ifNoneMatchMatches(condition, etag)) return [304, '', notModified(etag)];
        return [200, json, { ...JSON_HEADERS, etag }];
      }
      // If-Match is checked for PATCH and DELETE only. A malformed header is a 400 before the body is read;
      // the comparison itself is done inside the store, in the same synchronous step as the change.
      if (request.method === 'PATCH') {
        const ifMatch = readIfMatch(request);
        const { booking, changed } = store.update(segment, await readJson(request), { ifMatch });
        // Every field of the mail comes from room, title, start or end, so any real change renews it.
        const mail = changed ? confirmationMail(booking, { from, timeZone }) : null;
        const json = toJson(booking);
        return [200, { booking: json, mail }, withEtag(json)];
      }
      if (request.method === 'DELETE') {
        const json = toJson(store.cancel(segment, { ifMatch: readIfMatch(request) }));
        return [200, json, withEtag(json)];
      }
    }
    throw new BookingError(404, 'not found');
  }

  return createServer(async (request, response) => {
    let status;
    let body;
    let headers = JSON_HEADERS;
    try {
      [status, body, headers = JSON_HEADERS] = await route(request);
    } catch (error) {
      // The client hung up while its body was being read: nothing to log, and no one to answer.
      if (isClientAbort(error, request)) return;
      if (!(error instanceof BookingError)) console.error(error);
      status = error instanceof BookingError ? error.status : 500;
      headers = JSON_HEADERS;
      body = { error: status === 500 ? 'internal error' : error.message };
      if (error instanceof BookingError && error.details) body = { ...body, ...error.details };
    }
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    if (request.method === 'HEAD') {
      // A HEAD answer has the headers its GET answer would have, including the length of that body, but no body.
      if (text !== '') headers = { ...headers, 'content-length': Buffer.byteLength(text) };
      response.writeHead(status, headers);
      response.end();
      return;
    }
    response.writeHead(status, headers);
    response.end(text);
  });
}
