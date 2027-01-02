import { randomUUID } from 'node:crypto';
import { overlaps } from './overlap.js';
import { createFileStorage } from './storage.js';
import { hasControlChars } from './text.js';

export class BookingError extends Error {
  // `details` (optional, an object) is added to the fields of the JSON error answer next to `error`.
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// Without an explicit offset the time would depend on the server's time zone.
const ISO_WITH_OFFSET =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

const isLeapYear = (year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

// The pattern only checks the shape; this checks that every part is in range,
// because Date.parse would otherwise accept or silently shift some invalid values.
function isValidParts(match) {
  const [year, month, day, hour, minute, second = 0, offsetHour = 0, offsetMinute = 0] = match
    .slice(1)
    .map((part) => (part === undefined ? undefined : Number(part)));
  return (
    month >= 1 && month <= 12 &&
    day >= 1 && day <= daysInMonth(year, month) &&
    hour <= 23 && minute <= 59 && second <= 59 &&
    offsetHour <= 23 && offsetMinute <= 59
  );
}

export function parseTime(value, field) {
  const match = typeof value === 'string' ? ISO_WITH_OFFSET.exec(value) : null;
  const time = match && isValidParts(match) ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) {
    throw new BookingError(400, `${field} must be an ISO 8601 time with an offset`);
  }
  return time;
}

export const MAX_TEXT_LENGTH = 200;

// `room` and `title` end up in the mail subject and body, so control characters
// (\r, \n, tab, ...) are refused instead of being cleaned up. The check runs before trimming,
// so a trailing line break is refused too. The length limit counts characters after trimming.
function parseText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BookingError(400, `${field} is required`);
  }
  if (hasControlChars(value)) {
    throw new BookingError(400, `${field} must not contain control characters`);
  }
  const text = value.trim();
  if ([...text].length > MAX_TEXT_LENGTH) {
    throw new BookingError(400, `${field} must be at most ${MAX_TEXT_LENGTH} characters`);
  }
  return text;
}

// Room names are compared case-insensitively, so "A" and "a" are the same room.
// The stored name keeps the case it was booked with.
const roomKey = (room) => room.trim().toLowerCase();

const PATCHABLE_FIELDS = ['room', 'title', 'start', 'end'];

const RECORD_FIELDS = ['id', 'room', 'title', 'start', 'end', 'status', 'createdAt'];
// Only the bookings of a recurring request have it. Other bookings do not have the key at all.
const OPTIONAL_RECORD_FIELDS = ['seriesId'];
const MAX_TIME = 8.64e15; // the largest time a Date can hold

// Idempotency-Key: one string of 1 to 255 visible ASCII characters (0x21-0x7E).
export const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_IDEMPOTENCY_KEYS = 1000;
export const DEFAULT_MAX_IDEMPOTENCY_BYTES = 4 * 1024 * 1024;
// POST /bookings/prune: the fields of the request body, the scopes, the default minimum age of `before`
// and the most bookings that are listed in the answer.
export const DEFAULT_PRUNE_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const PRUNE_SCOPES = ['cancelled', 'all'];
export const MAX_PRUNE_LISTED = 100;
const PRUNE_FIELDS = ['before', 'scope', 'dryRun'];

// PATCH /bookings/series/:seriesId: only these fields can be changed for a whole series.
const SERIES_PATCHABLE_FIELDS = ['room', 'title'];
const KEY_RECORD_FIELDS = ['key', 'fingerprint', 'bookingId', 'response', 'createdAt'];
const FINGERPRINT_FIELDS = ['room', 'title', 'start', 'end'];

// POST /bookings/recurring: the fields of the request body and the limits of `count`.
export const RECURRENCE_FREQUENCIES = ['daily', 'weekly', 'monthly'];
export const MAX_RECURRENCE_COUNT = 52;
const SERIES_FIELDS = ['room', 'title', 'start', 'end', 'frequency', 'count'];
const SERIES_FINGERPRINT_FIELDS = SERIES_FIELDS;

// Checks one record read from the data file. Stored values are already in their final form
// (trimmed text, times as epoch milliseconds), so nothing is cleaned up: anything that
// POST or PATCH could not have produced is refused.
function restoreRecord(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object');
  const unknown = Object.keys(raw).find((key) => !RECORD_FIELDS.includes(key) && !OPTIONAL_RECORD_FIELDS.includes(key));
  if (unknown !== undefined) throw new Error(`unknown field: ${unknown}`);
  const missing = RECORD_FIELDS.find((key) => !(key in raw));
  if (missing !== undefined) throw new Error(`missing field: ${missing}`);
  if (typeof raw.id !== 'string' || raw.id === '' || hasControlChars(raw.id)) throw new Error('invalid id');
  for (const field of ['room', 'title']) {
    const value = raw[field];
    if (
      typeof value !== 'string' || value === '' || value !== value.trim() ||
      hasControlChars(value) || [...value].length > MAX_TEXT_LENGTH
    ) {
      throw new Error(`invalid ${field}`);
    }
  }
  for (const field of ['start', 'end', 'createdAt']) {
    if (!Number.isSafeInteger(raw[field]) || Math.abs(raw[field]) > MAX_TIME) throw new Error(`invalid ${field}`);
  }
  if (raw.end <= raw.start) throw new Error('end must be after start');
  if (raw.status !== 'confirmed' && raw.status !== 'cancelled') throw new Error('invalid status');
  if ('seriesId' in raw && (typeof raw.seriesId !== 'string' || raw.seriesId === '' || hasControlChars(raw.seriesId))) {
    throw new Error('invalid seriesId');
  }
  return Object.fromEntries([...RECORD_FIELDS, ...OPTIONAL_RECORD_FIELDS].filter((key) => key in raw).map((key) => [key, raw[key]]));
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasExactFields = (value, fields) =>
  Object.keys(value).length === fields.length && fields.every((field) => field in value);

// The values of a request that decide whether a retry is the same request. Unknown fields are not part of it.
// A recurring request also has `frequency` and `count`, so a key used on one endpoint never matches the other.
const fingerprintOf = (booking) => ({ room: booking.room, title: booking.title, start: booking.start, end: booking.end });
const sameFingerprint = (a, b) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((field) => a[field] === b[field]);

// Checks one Idempotency-Key record read from the data file. `restoredBookings` holds the bookings
// already checked, so the record must point at one of them.
function restoreKeyRecord(raw, restoredBookings) {
  if (!isPlainObject(raw)) throw new Error('not an object');
  const unknown = Object.keys(raw).find((field) => !KEY_RECORD_FIELDS.includes(field));
  if (unknown !== undefined) throw new Error(`unknown field: ${unknown}`);
  const missing = KEY_RECORD_FIELDS.find((field) => !(field in raw));
  if (missing !== undefined) throw new Error(`missing field: ${missing}`);
  if (typeof raw.key !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(raw.key)) throw new Error('invalid key');
  const { fingerprint } = raw;
  const isSeries = isPlainObject(fingerprint) && hasExactFields(fingerprint, SERIES_FINGERPRINT_FIELDS);
  if (
    !isPlainObject(fingerprint) || (!isSeries && !hasExactFields(fingerprint, FINGERPRINT_FIELDS)) ||
    typeof fingerprint.room !== 'string' || typeof fingerprint.title !== 'string' ||
    !Number.isSafeInteger(fingerprint.start) || !Number.isSafeInteger(fingerprint.end) ||
    (isSeries && (
      !RECURRENCE_FREQUENCIES.includes(fingerprint.frequency) ||
      !Number.isInteger(fingerprint.count) || fingerprint.count < 1 || fingerprint.count > MAX_RECURRENCE_COUNT
    ))
  ) {
    throw new Error('invalid fingerprint');
  }
  if (typeof raw.bookingId !== 'string' || !restoredBookings.has(raw.bookingId)) {
    throw new Error('bookingId does not match a booking');
  }
  // The answer is whatever the caller built for the booking; it must at least be that booking's answer.
  // For a recurring request it holds one booking per occurrence, and `bookingId` is the first one.
  const { response } = raw;
  if (!isPlainObject(response)) throw new Error('invalid response');
  if (isSeries) {
    if (
      !Array.isArray(response.bookings) || response.bookings.length !== fingerprint.count ||
      !response.bookings.every((item) => isPlainObject(item) && restoredBookings.has(item.id)) ||
      response.bookings[0].id !== raw.bookingId
    ) {
      throw new Error('invalid response');
    }
  } else if (!isPlainObject(response.booking) || response.booking.id !== raw.bookingId) {
    throw new Error('invalid response');
  }
  if (!Number.isSafeInteger(raw.createdAt) || Math.abs(raw.createdAt) > MAX_TIME) throw new Error('invalid createdAt');
  return {
    key: raw.key,
    fingerprint: { ...fingerprint },
    bookingId: raw.bookingId,
    response,
    createdAt: raw.createdAt,
  };
}

// The order of every list: start, then end, then createdAt, then id.
const compareBookings = (a, b) =>
  a.start - b.start ||
  a.end - b.end ||
  a.createdAt - b.createdAt ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// A duration for an error message, in the largest whole unit: 604800000 is "7 days".
function describeDuration(ms) {
  for (const [unit, size] of [['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000], ['second', 1000]]) {
    if (ms % size === 0) return `${ms / size} ${unit}${ms / size === 1 ? '' : 's'}`;
  }
  return `${ms} milliseconds`;
}

// Without `dataFile` (unset, empty or only spaces) the bookings live in memory only.
// With it, they are loaded from that file at creation (an invalid file throws, so the server
// does not start) and written back after every change. `storage` is `{ load, save }` and lets
// tests replace the file handling. `now`, `idempotencyTtlMs`, `maxIdempotencyKeys`,
// `maxIdempotencyBytes` and `pruneMinAgeMs` can be injected so that expiry, the size limits and the
// minimum age of `prune` can be tested.
export function createStore({
  dataFile,
  storage,
  now = () => Date.now(),
  idempotencyTtlMs = DEFAULT_IDEMPOTENCY_TTL_MS,
  maxIdempotencyKeys = DEFAULT_MAX_IDEMPOTENCY_KEYS,
  maxIdempotencyBytes = DEFAULT_MAX_IDEMPOTENCY_BYTES,
  pruneMinAgeMs = DEFAULT_PRUNE_MIN_AGE_MS,
} = {}) {
  if (!Number.isSafeInteger(idempotencyTtlMs) || idempotencyTtlMs <= 0) {
    throw new Error('idempotencyTtlMs must be a positive integer');
  }
  if (!Number.isSafeInteger(maxIdempotencyKeys) || maxIdempotencyKeys <= 0) {
    throw new Error('maxIdempotencyKeys must be a positive integer');
  }
  if (!Number.isSafeInteger(maxIdempotencyBytes) || maxIdempotencyBytes <= 0) {
    throw new Error('maxIdempotencyBytes must be a positive integer');
  }
  if (!Number.isSafeInteger(pruneMinAgeMs) || pruneMinAgeMs < 0) {
    throw new Error('pruneMinAgeMs must be a non-negative integer');
  }
  const bookings = new Map();
  const idempotencyKeys = new Map();
  // The size of a key record is its UTF-8 JSON size, as it is written to the data file. Records are
  // never changed after they are made, so the size is kept per record object: putting the old record
  // objects back after a failed save also puts their sizes back, and there is no separate total to undo.
  const recordBytes = new WeakMap();
  const sizeOf = (record) => {
    let bytes = recordBytes.get(record);
    if (bytes === undefined) {
      bytes = Buffer.byteLength(JSON.stringify(record), 'utf8');
      recordBytes.set(record, bytes);
    }
    return bytes;
  };
  const file = typeof dataFile === 'string' ? dataFile.trim() : '';
  storage ??= file === '' ? undefined : createFileStorage(file);

  // Nothing is added to the store until the whole file has been checked.
  function restore(records) {
    const restored = new Map();
    records.forEach((raw, index) => {
      let record;
      try {
        record = restoreRecord(raw);
        if (restored.has(record.id)) throw new Error('duplicate id');
      } catch (error) {
        throw new Error(`DATA_FILE booking #${index + 1}: ${error.message}`);
      }
      if (record.status === 'confirmed') {
        for (const other of restored.values()) {
          if (other.status === 'confirmed' && roomKey(other.room) === roomKey(record.room) && overlaps(record, other)) {
            throw new Error(`DATA_FILE bookings overlap in room ${JSON.stringify(record.room)}: ${other.id} and ${record.id}`);
          }
        }
      }
      restored.set(record.id, record);
    });
    return restored;
  }

  function restoreKeys(records, restoredBookings) {
    const restored = new Map();
    records.forEach((raw, index) => {
      let record;
      try {
        record = restoreKeyRecord(raw, restoredBookings);
        if (restored.has(record.key)) throw new Error('duplicate key');
      } catch (error) {
        throw new Error(`DATA_FILE idempotency key #${index + 1}: ${error.message}`);
      }
      restored.set(record.key, record);
    });
    return restored;
  }

  // A key record is live for `idempotencyTtlMs` after it was created; `liveKeyRecord` ignores expired ones.
  const isExpired = (record, time) => time - record.createdAt >= idempotencyTtlMs;

  if (storage) {
    const loaded = storage.load();
    for (const [id, record] of restore(loaded.bookings)) bookings.set(id, record);
    for (const [key, record] of restoreKeys(loaded.idempotencyKeys, bookings)) idempotencyKeys.set(key, record);
    // A file written with other limits is still accepted: in memory only, expired records and the oldest
    // excess ones are dropped. The file itself is rewritten by the next saved change.
    pruneKeys(now());
  }

  function liveKeyRecord(key, time) {
    const record = idempotencyKeys.get(key);
    return record && !isExpired(record, time) ? record : undefined;
  }

  // Drops the expired key records, then the oldest ones while there are more than `maxIdempotencyKeys`
  // or while together they are larger than `maxIdempotencyBytes`. It runs only inside a change that is
  // saved, so a failed change leaves the records as they were.
  function pruneKeys(time) {
    for (const [key, record] of idempotencyKeys) {
      if (isExpired(record, time)) idempotencyKeys.delete(key);
    }
    let bytes = 0;
    for (const record of idempotencyKeys.values()) bytes += sizeOf(record);
    while (idempotencyKeys.size > maxIdempotencyKeys || bytes > maxIdempotencyBytes) {
      let oldest;
      for (const record of idempotencyKeys.values()) {
        if (oldest === undefined || record.createdAt < oldest.createdAt) oldest = record;
      }
      idempotencyKeys.delete(oldest.key);
      bytes -= sizeOf(oldest);
      console.warn('idempotency key limit reached: the oldest key was dropped');
    }
  }

  // Puts the key records back exactly as they were in a copy taken before a change.
  function putBackKeys(snapshot) {
    idempotencyKeys.clear();
    for (const [key, record] of snapshot) idempotencyKeys.set(key, record);
  }

  // Runs after the in-memory change. Bookings and key records are saved together. When saving
  // fails, `undo` puts memory back as it was and the error is thrown again, so the file and memory
  // never disagree. Everything stays synchronous: there is no await between a change, its save and
  // a possible undo.
  function persist(undo) {
    if (!storage) return;
    try {
      storage.save({ bookings: [...bookings.values()], idempotencyKeys: [...idempotencyKeys.values()] });
    } catch (error) {
      undo();
      throw error;
    }
  }

  // An If-Match condition that does not hold is a 412 and changes nothing. `ifMatch` is optional: without it
  // the request has no condition.
  function assertPrecondition(ifMatch, current) {
    if (ifMatch && !ifMatch(current)) {
      throw new BookingError(412, 'the booking was changed since it was read; read it again and retry');
    }
  }

  // Only confirmed bookings block a room. `ignore` (a booking id, or a Set of ids) lets an update skip
  // the bookings being changed, so they may overlap their own previous time.
  function hasConflict(candidate, ignore) {
    for (const other of bookings.values()) {
      if (
        !(ignore instanceof Set ? ignore.has(other.id) : other.id === ignore) &&
        other.status === 'confirmed' &&
        roomKey(other.room) === roomKey(candidate.room) &&
        overlaps(candidate, other)
      ) {
        return true;
      }
    }
    return false;
  }

  function assertNoConflict(candidate, ignore) {
    if (hasConflict(candidate, ignore)) {
      throw new BookingError(409, 'the room is already booked at that time');
    }
  }

  // Adds new bookings and, with a key, its record, then saves everything once. When saving fails,
  // all of it is undone together (the error is thrown again by `persist`). `response` is the
  // answer already built for the request; `fingerprint` says what the request was.
  function addBookings(added, { idempotencyKey, fingerprint, response, time }) {
    const keysBefore = new Map(idempotencyKeys);
    for (const booking of added) bookings.set(booking.id, booking);
    if (idempotencyKey !== undefined) {
      idempotencyKeys.delete(idempotencyKey); // an expired record with the same key
      const record = {
        key: idempotencyKey,
        fingerprint,
        bookingId: added[0].id,
        response: structuredClone(response),
        createdAt: time,
      };
      // A record larger than the whole byte limit is not kept, and no older record is dropped for it:
      // the booking is still made and answered with 201, only a retry is no longer recognised.
      if (sizeOf(record) <= maxIdempotencyBytes) idempotencyKeys.set(idempotencyKey, record);
      else console.warn('idempotency record larger than the byte limit was not kept');
    }
    pruneKeys(time);
    persist(() => {
      for (const booking of added) bookings.delete(booking.id);
      putBackKeys(keysBefore);
    });
  }

  // The stored answer of a key that is still live, when the request is the same one as the first
  // call. The same key with another request is a 409. `undefined` when the key is new or expired.
  function replayOf(idempotencyKey, fingerprint, time) {
    if (idempotencyKey === undefined) return undefined;
    const known = liveKeyRecord(idempotencyKey, time);
    if (!known) return undefined;
    if (!sameFingerprint(known.fingerprint, fingerprint)) {
      throw new BookingError(409, 'Idempotency-Key was already used with a different request.');
    }
    return { replayed: true, response: structuredClone(known.response) };
  }

  // Validates and stores one booking. With `idempotencyKey` the first successful call is kept with its
  // answer, and the same key with the same request gets that answer back without a new booking. A key
  // is remembered only when the booking is saved, so a failed call (400, 409 or 500) leaves no record.
  // `respond(booking)` builds the answer before anything changes, so the stored answer is the one returned.
  function insert(input, { idempotencyKey, respond = (booking) => ({ booking }) } = {}) {
    const time = now();
    if (!isPlainObject(input)) throw new BookingError(400, 'request body must be a JSON object');
    const booking = {
      id: randomUUID(),
      room: parseText(input.room, 'room'),
      title: parseText(input.title, 'title'),
      start: parseTime(input.start, 'start'),
      end: parseTime(input.end, 'end'),
      status: 'confirmed',
      createdAt: time,
    };
    if (booking.end <= booking.start) {
      throw new BookingError(400, 'end must be after start');
    }
    const replay = replayOf(idempotencyKey, fingerprintOf(booking), time);
    if (replay) return { booking: undefined, ...replay };
    assertNoConflict(booking);
    const response = respond({ ...booking });
    addBookings([booking], { idempotencyKey, fingerprint: fingerprintOf(booking), response, time });
    return { booking: { ...booking }, replayed: false, response: structuredClone(response) };
  }

  // Validates and stores the bookings of one recurring request: all of them or none. The body has
  // `room`, `title`, `start`, `end` (the first occurrence), `frequency` and `count`, and nothing else.
  // `expand({ start, end, frequency, count })` returns the `{ start, end }` of every occurrence (the
  // caller knows the time zone) or throws a 400. A stored answer for the same key is returned before
  // that, so a retry gets the first answer whatever has changed since. Every occurrence is checked
  // against the confirmed bookings before anything is stored, and all conflicts are reported. The
  // bookings share a `seriesId`, are saved together with one `persist`, and are undone together.
  // `respond({ seriesId, bookings })` builds the answer before anything changes.
  function insertSeries(input, { idempotencyKey, expand, respond }) {
    const time = now();
    if (!isPlainObject(input)) throw new BookingError(400, 'request body must be a JSON object');
    const unknown = Object.keys(input).find((key) => !SERIES_FIELDS.includes(key));
    if (unknown !== undefined) throw new BookingError(400, `unknown field: ${unknown}`);
    const request = {
      room: parseText(input.room, 'room'),
      title: parseText(input.title, 'title'),
      start: parseTime(input.start, 'start'),
      end: parseTime(input.end, 'end'),
    };
    if (request.end <= request.start) {
      throw new BookingError(400, 'end must be after start');
    }
    if (!RECURRENCE_FREQUENCIES.includes(input.frequency)) {
      throw new BookingError(400, `frequency must be one of: ${RECURRENCE_FREQUENCIES.join(', ')}`);
    }
    if (!Number.isInteger(input.count) || input.count < 1 || input.count > MAX_RECURRENCE_COUNT) {
      throw new BookingError(400, `count must be an integer from 1 to ${MAX_RECURRENCE_COUNT}`);
    }
    const fingerprint = { ...request, frequency: input.frequency, count: input.count };
    const replay = replayOf(idempotencyKey, fingerprint, time);
    if (replay) return replay;

    const seriesId = randomUUID();
    const added = expand(fingerprint).map((occurrence) => ({
      id: randomUUID(),
      room: request.room,
      title: request.title,
      start: occurrence.start,
      end: occurrence.end,
      status: 'confirmed',
      createdAt: time,
      seriesId,
    }));
    const conflicts = [];
    added.forEach((booking, index) => {
      if (hasConflict(booking)) {
        conflicts.push({
          occurrence: index + 1,
          start: new Date(booking.start).toISOString(),
          end: new Date(booking.end).toISOString(),
        });
      }
    });
    if (conflicts.length > 0) {
      throw new BookingError(409, 'the room is already booked at that time', { conflicts });
    }
    const response = respond({ seriesId, bookings: added.map((booking) => ({ ...booking })) });
    addBookings(added, { idempotencyKey, fingerprint, response, time });
    return { replayed: false, response: structuredClone(response) };
  }

  return {
    create(input) {
      return insert(input).booking;
    },

    // Returns `{ replayed, response }`: the answer to send, and whether it is a stored answer for a retry.
    createOnce(input, options) {
      const { replayed, response } = insert(input, options);
      return { replayed, response };
    },

    // Same result as `createOnce`, for a recurring request (see `insertSeries`).
    createSeries(input, options) {
      return insertSeries(input, options);
    },

    // Changes room, title, start and/or end of a confirmed booking. Everything is checked on a
    // copy first and the stored booking is replaced only at the end, so a failed update changes
    // nothing. This must stay synchronous: no `await` between the checks and `bookings.set`.
    // Returns the booking and whether any value actually changed. `ifMatch` (optional) is a function that
    // gets the stored booking and says whether the request's If-Match condition holds; it runs here, in the
    // same synchronous step as the checks and the write, right after the 404 and before every other check.
    update(id, patch, { ifMatch } = {}) {
      const current = bookings.get(id);
      if (!current) throw new BookingError(404, 'booking not found');
      assertPrecondition(ifMatch, current);
      if (current.status !== 'confirmed') {
        throw new BookingError(409, 'a cancelled booking cannot be modified');
      }
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new BookingError(400, 'request body must be a JSON object');
      }
      const unknown = Object.keys(patch).find((key) => !PATCHABLE_FIELDS.includes(key));
      if (unknown !== undefined) throw new BookingError(400, `unknown field: ${unknown}`);
      if (!PATCHABLE_FIELDS.some((field) => field in patch)) {
        throw new BookingError(400, 'at least one of room, title, start, end is required');
      }

      const next = { ...current };
      if ('room' in patch) next.room = parseText(patch.room, 'room');
      if ('title' in patch) next.title = parseText(patch.title, 'title');
      if ('start' in patch) next.start = parseTime(patch.start, 'start');
      if ('end' in patch) next.end = parseTime(patch.end, 'end');
      if (next.end <= next.start) {
        throw new BookingError(400, 'end must be after start');
      }

      const changed = PATCHABLE_FIELDS.some((field) => next[field] !== current[field]);
      const moved = ['room', 'start', 'end'].some((field) => next[field] !== current[field]);
      if (moved) assertNoConflict(next, id);
      if (changed) {
        const keysBefore = new Map(idempotencyKeys);
        bookings.set(id, next);
        pruneKeys(now());
        persist(() => {
          bookings.set(id, current);
          putBackKeys(keysBefore);
        });
      }
      return { booking: { ...next }, changed };
    },

    // `ifMatch` works as in `update`: it is checked after the 404, also for a booking that is already cancelled.
    cancel(id, { ifMatch } = {}) {
      const booking = bookings.get(id);
      if (!booking) throw new BookingError(404, 'booking not found');
      assertPrecondition(ifMatch, booking);
      if (booking.status === 'cancelled') return { ...booking };
      const cancelled = { ...booking, status: 'cancelled' };
      const keysBefore = new Map(idempotencyKeys);
      bookings.set(id, cancelled);
      pruneKeys(now());
      persist(() => {
        bookings.set(id, booking);
        putBackKeys(keysBefore);
      });
      return { ...cancelled };
    },

    // Cancels the confirmed bookings of one series, all or none. With `from` (epoch ms) only those
    // with `end > from` are cancelled, the same rule as the `from` filter of `list`. Bookings that are
    // already cancelled are left alone and counted in `alreadyCancelled`; confirmed ones that end at or
    // before `from` are counted in `kept`. So `total === cancelled + alreadyCancelled + kept`.
    // `bookings` holds the newly cancelled ones in the order of `list`. An unknown series is a 404; a
    // known one with nothing to cancel changes and saves nothing. Like `cancel`, it must stay synchronous.
    cancelSeries(seriesId, { from } = {}) {
      const members = [...bookings.values()].filter((booking) => booking.seriesId === seriesId);
      if (members.length === 0) throw new BookingError(404, 'series not found');
      const alreadyCancelled = members.filter((booking) => booking.status === 'cancelled').length;
      const confirmed = members.filter((booking) => booking.status === 'confirmed');
      const targets = confirmed.filter((booking) => from === undefined || booking.end > from);
      const result = {
        total: members.length,
        cancelled: targets.length,
        alreadyCancelled,
        kept: confirmed.length - targets.length,
      };
      if (targets.length === 0) return { ...result, bookings: [] };
      const keysBefore = new Map(idempotencyKeys);
      for (const booking of targets) bookings.set(booking.id, { ...booking, status: 'cancelled' });
      pruneKeys(now());
      persist(() => {
        for (const booking of targets) bookings.set(booking.id, booking);
        putBackKeys(keysBefore);
      });
      return {
        ...result,
        bookings: targets
          .map((booking) => ({ ...booking, status: 'cancelled' }))
          .sort(compareBookings),
      };
    },

    // Changes `room` and/or `title` of the confirmed occurrences of one series, all or none. `patch` is the
    // request body (exactly `room` and/or `title`); with `from` (epoch ms) only occurrences with `end > from`
    // are changed, the same rule as `cancelSeries` and the `from` filter of `list`. The body is validated
    // before the series is looked up, so a bad body is a 400 even for an unknown series. Cancelled
    // occurrences are left alone and counted in `alreadyCancelled`; confirmed ones that end at or before `from`
    // are counted in `kept`; targets that already have the new values are counted in `unchanged`. So
    // `total === updated + unchanged + alreadyCancelled + kept`. `bookings` holds only the occurrences that
    // really changed, in the order of `list`. A changed `room` is checked against the confirmed bookings that
    // are not targets (`kept` occurrences included) and between the targets themselves; every colliding
    // target is reported as `{ id, occurrence, start, end }` (`occurrence` is the 1-based position among the
    // targets in list order) in a 409 and nothing is changed. Nothing really changed saves nothing and leaves
    // the key records alone; a real change drops expired key records, is saved once and is undone as a whole
    // when saving fails. Like `cancelSeries`, it must stay synchronous.
    updateSeries(seriesId, patch, { from } = {}) {
      if (!isPlainObject(patch)) throw new BookingError(400, 'request body must be a JSON object');
      const unknown = Object.keys(patch).find((key) => !SERIES_PATCHABLE_FIELDS.includes(key));
      if (unknown !== undefined) throw new BookingError(400, `unknown field: ${unknown}`);
      if (!SERIES_PATCHABLE_FIELDS.some((field) => field in patch)) {
        throw new BookingError(400, 'at least one of room, title is required');
      }
      const values = {};
      if ('room' in patch) values.room = parseText(patch.room, 'room');
      if ('title' in patch) values.title = parseText(patch.title, 'title');

      const members = [...bookings.values()].filter((booking) => booking.seriesId === seriesId);
      if (members.length === 0) throw new BookingError(404, 'series not found');
      const alreadyCancelled = members.filter((booking) => booking.status === 'cancelled').length;
      const confirmed = members.filter((booking) => booking.status === 'confirmed');
      const targets = confirmed
        .filter((booking) => from === undefined || booking.end > from)
        .sort(compareBookings);
      const nexts = targets.map((booking) => ({ ...booking, ...values }));
      const changedIndexes = targets
        .map((booking, index) => index)
        .filter((index) => SERIES_PATCHABLE_FIELDS.some((field) => nexts[index][field] !== targets[index][field]));
      const result = {
        total: members.length,
        updated: changedIndexes.length,
        unchanged: targets.length - changedIndexes.length,
        alreadyCancelled,
        kept: confirmed.length - targets.length,
      };
      if (changedIndexes.length === 0) return { ...result, bookings: [] };

      if (changedIndexes.some((index) => nexts[index].room !== targets[index].room)) {
        const targetIds = new Set(targets.map((booking) => booking.id));
        const conflicts = [];
        nexts.forEach((next, index) => {
          const collides =
            hasConflict(next, targetIds) ||
            nexts.some((other, otherIndex) => otherIndex !== index && roomKey(other.room) === roomKey(next.room) && overlaps(next, other));
          if (collides) {
            conflicts.push({
              id: next.id,
              occurrence: index + 1,
              start: new Date(next.start).toISOString(),
              end: new Date(next.end).toISOString(),
            });
          }
        });
        if (conflicts.length > 0) {
          throw new BookingError(409, 'the room is already booked at that time', { conflicts });
        }
      }

      const keysBefore = new Map(idempotencyKeys);
      for (const index of changedIndexes) bookings.set(targets[index].id, nexts[index]);
      pruneKeys(now());
      persist(() => {
        for (const index of changedIndexes) bookings.set(targets[index].id, targets[index]);
        putBackKeys(keysBefore);
      });
      return { ...result, bookings: changedIndexes.map((index) => ({ ...nexts[index] })) };
    },

    // Deletes old bookings for good. `input` is the request body: `before` (required, an ISO 8601 time
    // with an offset), `scope` (`cancelled`, the default, or `all`) and `dryRun` (a boolean, default false).
    // A booking is a candidate when `end <= before` (the opposite of the `from` filter of `list`) and,
    // for the scope `cancelled`, when it is cancelled. `before` must be at least `pruneMinAgeMs` before
    // now, so a booking that is running or still to come is never a candidate. A candidate that a live
    // Idempotency-Key record points at (alone or as an occurrence of a recurring request) is kept, so
    // that a retry still gets its first answer and a reloaded file still passes `restoreKeyRecord`.
    // Everything is validated first, also for a dry run. With nothing to delete, or with `dryRun`, nothing
    // is changed or saved (not even expired key records). Otherwise expired key records are dropped, the
    // bookings are deleted and everything is saved once; a failed save puts bookings (in their old order)
    // and key records back. Like `cancel`, it must stay synchronous.
    // Returns the counts and the first `MAX_PRUNE_LISTED` bookings that are (or with `dryRun` would be)
    // deleted, in the order of `list`.
    prune(input) {
      const time = now();
      if (!isPlainObject(input)) throw new BookingError(400, 'request body must be a JSON object');
      const unknown = Object.keys(input).find((key) => !PRUNE_FIELDS.includes(key));
      if (unknown !== undefined) throw new BookingError(400, `unknown field: ${unknown}`);
      if (!('before' in input)) throw new BookingError(400, 'before is required');
      const before = parseTime(input.before, 'before');
      const scope = 'scope' in input ? input.scope : 'cancelled';
      if (!PRUNE_SCOPES.includes(scope)) {
        throw new BookingError(400, `scope must be one of: ${PRUNE_SCOPES.join(', ')}`);
      }
      const dryRun = 'dryRun' in input ? input.dryRun : false;
      if (typeof dryRun !== 'boolean') throw new BookingError(400, 'dryRun must be true or false');
      if (before > time - pruneMinAgeMs) {
        throw new BookingError(
          400,
          pruneMinAgeMs === 0
            ? 'before must not be in the future'
            : `before must be at least ${describeDuration(pruneMinAgeMs)} in the past`,
        );
      }

      const matched = [...bookings.values()].filter(
        (booking) => booking.end <= before && (scope === 'all' || booking.status === 'cancelled'),
      );
      const referenced = new Set();
      for (const record of idempotencyKeys.values()) {
        if (isExpired(record, time)) continue;
        referenced.add(record.bookingId);
        for (const item of record.response.bookings ?? []) referenced.add(item.id);
      }
      const targets = matched.filter((booking) => !referenced.has(booking.id));
      const result = {
        before,
        scope,
        dryRun,
        matched: matched.length,
        protected: matched.length - targets.length,
        pruned: targets.length,
        bookings: targets.sort(compareBookings).slice(0, MAX_PRUNE_LISTED).map((booking) => ({ ...booking })),
        bookingsTruncated: targets.length > MAX_PRUNE_LISTED,
      };
      if (dryRun || targets.length === 0) return result;

      const bookingsBefore = new Map(bookings);
      const keysBefore = new Map(idempotencyKeys);
      pruneKeys(time);
      for (const booking of targets) bookings.delete(booking.id);
      persist(() => {
        bookings.clear();
        for (const [id, booking] of bookingsBefore) bookings.set(id, booking);
        putBackKeys(keysBefore);
      });
      return result;
    },

    get(id) {
      const booking = bookings.get(id);
      return booking && { ...booking };
    },

    // The order is always start, then end, then createdAt,
    // then id, so the same bookings come back in the same order on every call.
    // `from` and `to` (epoch ms, both optional) select bookings that overlap the half-open
    // interval [from, to): a booking touching only its edge is left out.
    // `seriesId` (optional) keeps only the bookings of that series, compared exactly.
    list({ includeCancelled = false, room, seriesId, from, to } = {}) {
      const key = room === undefined ? undefined : roomKey(room);
      return [...bookings.values()]
        .filter((booking) => includeCancelled || booking.status === 'confirmed')
        .filter((booking) => key === undefined || roomKey(booking.room) === key)
        .filter((booking) => seriesId === undefined || booking.seriesId === seriesId)
        .filter((booking) => from === undefined || booking.end > from)
        .filter((booking) => to === undefined || booking.start < to)
        .sort(compareBookings)
        .map((booking) => ({ ...booking }));
    },

    // One entry per room key, sorted by key (lower-case, trimmed). `confirmed` and `cancelled` are
    // always both counted. Without includeCancelled only rooms with at least one confirmed booking
    // are listed. The name shown is the one of the earliest-created booking of the room, cancelled
    // ones included (ties go to the smaller id), so the name does not change when includeCancelled
    // is switched on. A PATCH that changes the case of that booking's room changes the name.
    rooms({ includeCancelled = false } = {}) {
      const groups = new Map();
      for (const booking of bookings.values()) {
        const key = roomKey(booking.room);
        let group = groups.get(key);
        if (!group) {
          group = { first: booking, confirmed: 0, cancelled: 0 };
          groups.set(key, group);
        } else if (
          booking.createdAt < group.first.createdAt ||
          (booking.createdAt === group.first.createdAt && booking.id < group.first.id)
        ) {
          group.first = booking;
        }
        if (booking.status === 'confirmed') group.confirmed += 1;
        else group.cancelled += 1;
      }
      return [...groups.entries()]
        .filter(([, group]) => includeCancelled || group.confirmed > 0)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, group]) => ({
          room: group.first.room,
          confirmed: group.confirmed,
          cancelled: group.cancelled,
        }));
    },
  };
}
