import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

// CI keeps the API reference in step with the README.
test('docs/booking.md repeats the booking window from the README', { skip: !process.env.GITHUB_ACTIONS }, () => {
  assert.match(read('../docs/booking.md'), /up to four weeks ahead/);
});
