import { randomUUID } from 'node:crypto';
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

// Room names are compared case-insensitively, so "A" and "a" are the same room.
// The stored name keeps the case it was booked with.
const roomKey = (room) => room.trim().toLowerCase();

export function createStore() {
  const bookings = new Map();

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
        if (other.status === 'confirmed' && roomKey(other.room) === roomKey(booking.room) && overlaps(booking, other)) {
          throw new BookingError(409, 'the room is already booked at that time');
        }
      }
      bookings.set(booking.id, booking);
      return { ...booking };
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

    list({ includeCancelled = false, room } = {}) {
      const key = room === undefined ? undefined : roomKey(room);
      return [...bookings.values()]
        .filter((booking) => includeCancelled || booking.status === 'confirmed')
        .filter((booking) => key === undefined || roomKey(booking.room) === key)
        .map((booking) => ({ ...booking }));
    },
  };
}
