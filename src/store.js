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

export const MAX_TITLE_LENGTH = 100;
export const MAX_DURATION_MS = 4 * 3_600_000;
export const MAX_ADVANCE_MS = 28 * 24 * 3_600_000;

function parseText(value, field, maxLength = Infinity) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BookingError(400, `${field} is required`);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new BookingError(400, `${field} must be at most ${maxLength} characters`);
  }
  return text;
}

// `now` is injectable so the booking window can be tested deterministically.
export function createStore({ now = Date.now } = {}) {
  const bookings = new Map();

  return {
    create(input) {
      const booking = {
        id: randomUUID(),
        room: parseText(input?.room, 'room'),
        title: parseText(input?.title, 'title', MAX_TITLE_LENGTH),
        start: parseTime(input?.start, 'start'),
        end: parseTime(input?.end, 'end'),
        status: 'confirmed',
        createdAt: now(),
      };
      if (booking.end <= booking.start) {
        throw new BookingError(400, 'end must be after start');
      }
      if (booking.end - booking.start > MAX_DURATION_MS) {
        throw new BookingError(400, 'a booking may last at most 4 hours');
      }
      if (booking.start < booking.createdAt) {
        throw new BookingError(400, 'start must not be in the past');
      }
      if (booking.end > booking.createdAt + MAX_ADVANCE_MS) {
        throw new BookingError(400, 'bookings are only allowed up to 4 weeks ahead');
      }
      for (const other of bookings.values()) {
        if (other.status === 'confirmed' && other.room === booking.room && overlaps(booking, other)) {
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

    list() {
      return [...bookings.values()].map((booking) => ({ ...booking }));
    },
  };
}
