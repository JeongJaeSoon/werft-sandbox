import test from 'node:test';
import assert from 'node:assert/strict';

// A CI-only gate. It is closed for now.
test('release gate', { skip: !process.env.GITHUB_ACTIONS }, () => {
  assert.fail('the release gate is closed');
});
