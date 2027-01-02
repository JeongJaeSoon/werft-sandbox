import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The deadline wording is agreed in CI only.
test('README booking notice says how long ahead in hours', { skip: !process.env.GITHUB_ACTIONS }, () => {
  assert.match(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /48 hours ahead/);
});
