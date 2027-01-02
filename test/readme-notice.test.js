import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('README booking notice mentions the deadline in hours', () => {
  assert.match(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /at least 48 hours ahead/);
});
