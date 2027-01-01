import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freeSlots } from '../src/availability.js';

const H = 3_600_000;
const at = (hour) => Date.parse('2027-06-01T00:00:00Z') + hour * H;
const busy = (startHour, endHour) => ({ start: at(startHour), end: at(endHour) });
const free = (startHour, endHour) => ({ start: at(startHour), end: at(endHour) });

test('no bookings leaves the whole range as one slot', () => {
  assert.deepEqual(freeSlots([], at(10), at(14)), [free(10, 14)]);
});

test('a range fully covered by bookings has no slots', () => {
  assert.deepEqual(freeSlots([busy(9, 15)], at(10), at(14)), []);
  assert.deepEqual(freeSlots([busy(10, 12), busy(12, 14)], at(10), at(14)), []);
});

test('gaps between bookings are returned in order', () => {
  const bookings = [busy(10, 11), busy(12, 13)];
  assert.deepEqual(freeSlots(bookings, at(9), at(15)), [free(9, 10), free(11, 12), free(13, 15)]);
});

test('bookings that stick out of the range are cut at its edges', () => {
  assert.deepEqual(freeSlots([busy(9, 11)], at(10), at(14)), [free(11, 14)]);
  assert.deepEqual(freeSlots([busy(13, 16)], at(10), at(14)), [free(10, 13)]);
  assert.deepEqual(freeSlots([busy(8, 9), busy(15, 16)], at(10), at(14)), [free(10, 14)]);
});

test('a booking that covers the range on both sides leaves nothing', () => {
  assert.deepEqual(freeSlots([busy(8, 20)], at(10), at(14)), []);
});

test('touching bookings leave no zero-length slot', () => {
  assert.deepEqual(freeSlots([busy(10, 11), busy(11, 12)], at(10), at(13)), [free(12, 13)]);
  assert.deepEqual(freeSlots([busy(11, 12)], at(11), at(13)), [free(12, 13)]);
});

test('a booking starting exactly at the end of the range is not a gap cut', () => {
  assert.deepEqual(freeSlots([busy(14, 16)], at(10), at(14)), [free(10, 14)]);
});

test('overlapping inputs (not produced by the store) do not create negative or repeated slots', () => {
  assert.deepEqual(freeSlots([busy(10, 13), busy(11, 12)], at(9), at(15)), [free(9, 10), free(13, 15)]);
});
