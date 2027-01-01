import { randomUUID } from 'node:crypto';
import { overlaps } from './overlap.js';
import { createFileStorage } from './storage.js';
import { hasControlChars } from './text.js';

export class BookingError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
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
const MAX_TIME = 8.64e15; // the largest time a Date can hold

// Checks one record read from the data file. Stored values are already in their final form
// (trimmed text, times as epoch milliseconds), so nothing is cleaned up: anything that
// POST or PATCH could not have produced is refused.
function restoreRecord(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object');
  const unknown = Object.keys(raw).find((key) => !RECORD_FIELDS.includes(key));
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
  return Object.fromEntries(RECORD_FIELDS.map((key) => [key, raw[key]]));
}

// Without `dataFile` (unset, empty or only spaces) the bookings live in memory only.
// With it, they are loaded from that file at creation (an invalid file throws, so the server
// does not start) and written back after every change. `storage` is `{ load, save }` and lets
// tests replace the file handling.
export function createStore({ dataFile, storage } = {}) {
  const bookings = new Map();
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

  if (storage) {
    for (const [id, record] of restore(storage.load())) bookings.set(id, record);
  }

  // Runs after the in-memory change. When saving fails, `undo` puts memory back as it was and
  // the error is thrown again, so the file and memory never disagree. Everything stays
  // synchronous: there is no await between a change, its save and a possible undo.
  function persist(undo) {
    if (!storage) return;
    try {
      storage.save([...bookings.values()]);
    } catch (error) {
      undo();
      throw error;
    }
  }

  // Only confirmed bookings block a room. `ignoreId` lets an update skip the booking being changed,
  // so it may overlap its own previous time.
  function assertNoConflict(candidate, ignoreId) {
    for (const other of bookings.values()) {
      if (
        other.id !== ignoreId &&
        other.status === 'confirmed' &&
        roomKey(other.room) === roomKey(candidate.room) &&
        overlaps(candidate, other)
      ) {
        throw new BookingError(409, 'the room is already booked at that time');
      }
    }
  }

  return {
    create(input) {
      const booking = {
        id: randomUUID(),
        room: parseText(input?.room, 'room'),
        title: parseText(input?.title, 'title'),
        start: parseTime(input?.start, 'start'),
        end: parseTime(input?.end, 'end'),
        status: 'confirmed',
        createdAt: Date.now(),
      };
      if (booking.end <= booking.start) {
        throw new BookingError(400, 'end must be after start');
      }
      assertNoConflict(booking);
      bookings.set(booking.id, booking);
      persist(() => bookings.delete(booking.id));
      return { ...booking };
    },

    // Changes room, title, start and/or end of a confirmed booking. Everything is checked on a
    // copy first and the stored booking is replaced only at the end, so a failed update changes
    // nothing. This must stay synchronous: no `await` between the checks and `bookings.set`.
    // Returns the booking and whether any value actually changed.
    update(id, patch) {
      const current = bookings.get(id);
      if (!current) throw new BookingError(404, 'booking not found');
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
        bookings.set(id, next);
        persist(() => bookings.set(id, current));
      }
      return { booking: { ...next }, changed };
    },

    cancel(id) {
      const booking = bookings.get(id);
      if (!booking) throw new BookingError(404, 'booking not found');
      if (booking.status === 'cancelled') return { ...booking };
      const cancelled = { ...booking, status: 'cancelled' };
      bookings.set(id, cancelled);
      persist(() => bookings.set(id, booking));
      return { ...cancelled };
    },

    get(id) {
      const booking = bookings.get(id);
      return booking && { ...booking };
    },

    // The order is always start, then end, then createdAt,
    // then id, so the same bookings come back in the same order on every call.
    // `from` and `to` (epoch ms, both optional) select bookings that overlap the half-open
    // interval [from, to): a booking touching only its edge is left out.
    list({ includeCancelled = false, room, from, to } = {}) {
      const key = room === undefined ? undefined : roomKey(room);
      return [...bookings.values()]
        .filter((booking) => includeCancelled || booking.status === 'confirmed')
        .filter((booking) => key === undefined || roomKey(booking.room) === key)
        .filter((booking) => from === undefined || booking.end > from)
        .filter((booking) => to === undefined || booking.start < to)
        .sort(
          (a, b) =>
            a.start - b.start ||
            a.end - b.end ||
            a.createdAt - b.createdAt ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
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
