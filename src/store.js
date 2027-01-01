import { randomUUID } from 'node:crypto';
import { overlaps } from './overlap.js';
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

export function createStore() {
  const bookings = new Map();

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
      if (changed) bookings.set(id, next);
      return { booking: { ...next }, changed };
    },

    cancel(id) {
      const booking = bookings.get(id);
      if (!booking) throw new BookingError(404, 'booking not found');
      booking.status = 'cancelled';
      return { ...booking };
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
  };
}
