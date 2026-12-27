import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { overlaps } from './overlap.js';

export class BookingError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Without an explicit offset the time would depend on the server's time zone.
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function parseTime(value, field) {
  const time = typeof value === 'string' && ISO_WITH_OFFSET.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) {
    throw new BookingError(400, `${field} must be an ISO 8601 time with an offset`);
  }
  return time;
}

function parseText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BookingError(400, `${field} is required`);
  }
  return value.trim();
}

const WEEK = 7 * 24 * 3_600_000;
export const MAX_WEEKLY_COUNT = 52;

function parseRecurrence(value) {
  if (value === undefined || value === null) return null;
  const count = value?.count;
  if (value.frequency !== 'weekly' || !Number.isInteger(count) || count < 2 || count > MAX_WEEKLY_COUNT) {
    throw new BookingError(400, `recurrence must be {"frequency":"weekly","count":2-${MAX_WEEKLY_COUNT}}`);
  }
  return { frequency: 'weekly', count };
}

// Occurrences are expanded from the rule on demand; only the rule and the cancelled indexes are stored.
export function occurrencesOf(booking) {
  const count = booking.recurrence?.count ?? 1;
  const cancelled = new Set(booking.exceptions ?? []);
  return Array.from({ length: count }, (_, index) => ({
    index,
    start: booking.start + index * WEEK,
    end: booking.end + index * WEEK,
    status: booking.status === 'cancelled' || cancelled.has(index) ? 'cancelled' : 'confirmed',
  }));
}

const copy = (booking) => ({
  ...booking,
  recurrence: booking.recurrence && { ...booking.recurrence },
  exceptions: [...(booking.exceptions ?? [])],
});

export function createStore({ file } = {}) {
  const bookings = new Map();

  if (file && existsSync(file)) {
    for (const booking of JSON.parse(readFileSync(file, 'utf8'))) bookings.set(booking.id, booking);
  }

  // Write to a temporary file and rename so a crash never leaves a half-written file.
  function save() {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, JSON.stringify([...bookings.values()]));
    renameSync(temporary, file);
  }

  return {
    create(input) {
      const booking = {
        id: randomUUID(),
        room: parseText(input?.room, 'room'),
        title: parseText(input?.title, 'title'),
        start: parseTime(input?.start, 'start'),
        end: parseTime(input?.end, 'end'),
        recurrence: parseRecurrence(input?.recurrence),
        exceptions: [],
        status: 'confirmed',
        createdAt: Date.now(),
      };
      if (booking.end <= booking.start) {
        throw new BookingError(400, 'end must be after start');
      }
      const wanted = occurrencesOf(booking);
      for (const other of bookings.values()) {
        if (other.status !== 'confirmed' || other.room !== booking.room) continue;
        const taken = occurrencesOf(other).filter((occurrence) => occurrence.status === 'confirmed');
        if (wanted.some((a) => taken.some((b) => overlaps(a, b)))) {
          throw new BookingError(409, 'the room is already booked at that time');
        }
      }
      bookings.set(booking.id, booking);
      save();
      return copy(booking);
    },

    cancel(id) {
      const booking = bookings.get(id);
      if (!booking) throw new BookingError(404, 'booking not found');
      booking.status = 'cancelled';
      save();
      return copy(booking);
    },

    // Cancels one occurrence of a recurring booking and leaves the others.
    cancelOccurrence(id, index) {
      const booking = bookings.get(id);
      if (!booking) throw new BookingError(404, 'booking not found');
      const count = booking.recurrence?.count ?? 1;
      if (!booking.recurrence || !Number.isInteger(index) || index < 0 || index >= count) {
        throw new BookingError(404, 'occurrence not found');
      }
      if (!booking.exceptions.includes(index)) {
        booking.exceptions.push(index);
        save();
      }
      return copy(booking);
    },

    get(id) {
      const booking = bookings.get(id);
      return booking && copy(booking);
    },

    list() {
      return [...bookings.values()].map(copy);
    },
  };
}
