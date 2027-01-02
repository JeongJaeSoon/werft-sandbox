import { overlaps } from './overlap.js';
import { BookingError } from './store.js';

const DAY = 86_400_000;
// `monthly` is not a fixed number of days, see `occurrenceDate`.
export const STEP_DAYS = { daily: 1, weekly: 7 };

// The date part of a wall time (UTC midnight of its local date), and the time of day left over.
function dateOf(wall) {
  const date = new Date(wall);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

// Start date (UTC midnight of a local date) of occurrence `index` (counted from 0). Monthly keeps the day
// of the month of the first occurrence and moves to the last day of a shorter month, so a series that
// starts on 31 January has 28 February (29 in a leap year), then 31 March, then 30 April. Every step is
// counted from the first occurrence, never from the one before, so the day does not drift.
function occurrenceDate(anchor, frequency, index) {
  if (frequency !== 'monthly') return anchor + index * STEP_DAYS[frequency] * DAY;
  const year = new Date(anchor).getUTCFullYear();
  const month = new Date(anchor).getUTCMonth() + index;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(new Date(anchor).getUTCDate(), lastDay));
}

// Recurrence needs the local date of a time, and `Intl` is only reliable for years with four digits.
const MIN_TIME = Date.UTC(1000, 0, 1);
const MAX_TIME = Date.UTC(9999, 0, 1);

// Converts between instants and local wall-clock times of one time zone. A "wall time" is the local
// date and time written as if it were UTC, in epoch milliseconds, so that adding whole days to it
// moves the local date and keeps the local time of day.
function createClock(timeZone) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });

  function wallOf(instant) {
    const whole = Math.floor(instant / 1000) * 1000;
    const parts = {};
    for (const { type, value } of format.formatToParts(whole)) parts[type] = Number(value);
    const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second);
    return wall + (instant - whole);
  }

  // The instant whose local time is `wall`. The offset is sampled a day before and a day after, which
  // finds both candidates around a daylight saving change. No candidate: the local time does not exist
  // (`undefined`). Two candidates: the local time happens twice, and the earlier instant is used.
  function instantOf(wall) {
    const found = [];
    for (const probe of [wall - DAY, wall + DAY]) {
      const candidate = wall - (wallOf(probe) - probe);
      if (wallOf(candidate) === wall && !found.includes(candidate)) found.push(candidate);
    }
    return found.length === 0 ? undefined : Math.min(...found);
  }

  return { wallOf, instantOf };
}

// Expands the first occurrence (`start`, `end`, epoch milliseconds) into `count` occurrences, one per
// day, week or month. Every later occurrence keeps the local time of day of both `start` and `end` in
// `timeZone`, so "19:00" stays 19:00 across a daylight saving change and a booking that crosses midnight
// keeps crossing it. The end keeps the number of local days between `start` and `end` as well, counted
// from the start date of the occurrence: a booking from 23:00 on 31 January to 01:00 on 1 February becomes
// 23:00 on 28 February to 01:00 on 1 March. The real length of an occurrence can differ by the size of a
// daylight saving change. The first occurrence is returned as given. Throws BookingError 400 when an
// occurrence does not exist, is out of range or overlaps another one. Occurrences are numbered from 1.
export function expandRecurrence({ start, end, frequency, count, timeZone }) {
  const result = [{ start, end }];
  if (count > 1) {
    if (start < MIN_TIME || end < MIN_TIME || start >= MAX_TIME || end >= MAX_TIME) {
      throw new BookingError(400, 'a recurring booking must start and end between the years 1000 and 9999');
    }
    const clock = createClock(timeZone);
    const startWall = clock.wallOf(start);
    const endWall = clock.wallOf(end);
    const startDate = dateOf(startWall);
    const startTime = startWall - startDate;
    const spanDays = dateOf(endWall) - startDate;
    const endTime = endWall - dateOf(endWall);
    for (let index = 1; index < count; index += 1) {
      const date = occurrenceDate(startDate, frequency, index);
      if (date < MIN_TIME || date >= MAX_TIME) {
        throw new BookingError(400, `occurrence ${index + 1} is out of range`);
      }
      const next = {
        start: clock.instantOf(date + startTime),
        end: clock.instantOf(date + spanDays + endTime),
      };
      for (const field of ['start', 'end']) {
        if (next[field] === undefined) {
          throw new BookingError(
            400,
            `the ${field} of occurrence ${index + 1} does not exist in ${timeZone} (daylight saving time gap)`,
          );
        }
      }
      if (next.start < MIN_TIME || next.end >= MAX_TIME) {
        throw new BookingError(400, `occurrence ${index + 1} is out of range`);
      }
      if (next.end <= next.start) {
        throw new BookingError(400, `end must be after start in occurrence ${index + 1}`);
      }
      result.push(next);
    }
  }
  for (let later = 1; later < result.length; later += 1) {
    for (let earlier = 0; earlier < later; earlier += 1) {
      if (overlaps(result[earlier], result[later])) {
        throw new BookingError(400, `occurrence ${later + 1} overlaps occurrence ${earlier + 1}`);
      }
    }
  }
  return result;
}
