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

// With a `file`, bookings are loaded from it on startup and rewritten after every change.
// Writes are synchronous and go through a temp file + rename, so requests never interleave
// and a crash mid-write cannot leave a half-written file.
export function createStore({ file } = {}) {
  const bookings = new Map();

  if (file && existsSync(file)) {
    for (const booking of JSON.parse(readFileSync(file, 'utf8'))) bookings.set(booking.id, booking);
  }

  function save() {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    writeFileSync(temp, JSON.stringify([...bookings.values()]));
    renameSync(temp, file);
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
      for (const other of bookings.values()) {
        if (other.status === 'confirmed' && other.room === booking.room && overlaps(booking, other)) {
          throw new BookingError(409, 'the room is already booked at that time');
        }
      }
      bookings.set(booking.id, booking);
      try {
        save();
      } catch (error) {
        bookings.delete(booking.id);
        throw error;
      }
      return { ...booking };
    },

    cancel(id) {
      const booking = bookings.get(id);
      if (!booking) throw new BookingError(404, 'booking not found');
      const previous = booking.status;
      booking.status = 'cancelled';
      try {
        save();
      } catch (error) {
        booking.status = previous;
        throw error;
      }
      return { ...booking };
    },

    get(id) {
      const booking = bookings.get(id);
      return booking && { ...booking };
    },

    list() {
      return [...bookings.values()].map((booking) => ({ ...booking }));
    },
  };
}
