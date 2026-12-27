import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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

// With a `file`, bookings are kept in an append-only log (one JSON booking per line, the last line
// for an id wins). Each change appends one line, so a write costs the same however many bookings
// exist. Writes are synchronous, so requests never interleave. On startup the log is read
// (a torn last line from a crash is ignored) and compacted via a temp file + rename.
export function createStore({ file } = {}) {
  const bookings = new Map();
  // Confirmed bookings per room, sorted by start. They never overlap, so they are sorted by end
  // too, which lets the conflict check binary-search instead of scanning every booking.
  const confirmed = new Map();

  // First index whose booking ends after `time`.
  function firstEndingAfter(list, time) {
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[mid].end > time) high = mid;
      else low = mid + 1;
    }
    return low;
  }

  function index(booking) {
    let list = confirmed.get(booking.room);
    if (!list) confirmed.set(booking.room, (list = []));
    const at = firstEndingAfter(list, booking.start);
    if (booking.status === 'confirmed') list.splice(at, 0, booking);
    else if (list[at] === booking) list.splice(at, 1);
  }

  if (file && existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const booking = JSON.parse(line);
        bookings.set(booking.id, booking);
      } catch {
        // torn write from a crash: only the last line can be affected
      }
    }
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    writeFileSync(temp, [...bookings.values()].map((booking) => `${JSON.stringify(booking)}\n`).join(''));
    renameSync(temp, file);
  }
  for (const booking of bookings.values()) index(booking);

  function save(booking) {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(booking)}\n`);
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
      const list = confirmed.get(booking.room) ?? [];
      const next = list[firstEndingAfter(list, booking.start)];
      if (next && overlaps(booking, next)) {
        throw new BookingError(409, 'the room is already booked at that time');
      }
      bookings.set(booking.id, booking);
      try {
        save(booking);
      } catch (error) {
        bookings.delete(booking.id);
        throw error;
      }
      index(booking);
      return { ...booking };
    },

    cancel(id) {
      const booking = bookings.get(id);
      if (!booking) throw new BookingError(404, 'booking not found');
      const previous = booking.status;
      booking.status = 'cancelled';
      try {
        save(booking);
      } catch (error) {
        booking.status = previous;
        throw error;
      }
      index(booking);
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
