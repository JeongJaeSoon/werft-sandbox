import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { parsePort } from '../src/port.js';

const main = new URL('../src/main.js', import.meta.url).pathname;

test('unset, empty and blank PORT use the default', () => {
  assert.equal(parsePort(undefined), 3000);
  assert.equal(parsePort(''), 3000);
  assert.equal(parsePort('   '), 3000);
  assert.equal(parsePort('\t\n'), 3000);
});

test('accepts decimal integers from 1 to 65535, trimming spaces', () => {
  assert.equal(parsePort('1'), 1);
  assert.equal(parsePort('8080'), 8080);
  assert.equal(parsePort(' 8080 '), 8080);
  assert.equal(parsePort('65535'), 65535);
});

test('rejects everything else with a readable message', () => {
  for (const value of ['0', '-1', '3000.5', '65536', '99999999999999999999', 'abc', '80abc',
    '1e3', '0x10', '+80', '8 080', 'Infinity', 'NaN']) {
    assert.throws(() => parsePort(value), /Invalid PORT .*1 to 65535/, value);
  }
});

const run = (env) => {
  const child = spawn(process.execPath, [main], {
    env: { ...process.env, PORT: undefined, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return { child, out: () => stdout, err: () => stderr };
};

test('the server exits with an error for an invalid PORT', async () => {
  for (const value of ['0', '-1', '3000.5', '65536', 'abc', '1e3', '0x10']) {
    const { child, out, err } = run({ PORT: value });
    const [code] = await once(child, 'close');
    assert.equal(code, 1, value);
    assert.match(err(), /Invalid PORT/, value);
    assert.doesNotMatch(err(), /\n\s+at /, value);
    assert.equal(out(), '', value);
  }
});

test('the printed address is the one that accepts connections', async () => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const free = probe.address().port;
  probe.close();
  await once(probe, 'close');

  const { child, out } = run({ PORT: ` ${free} ` });
  try {
    while (!out().includes('\n')) await once(child.stdout, 'data');
    assert.equal(out().trim(), `booking API on http://127.0.0.1:${free}`);
    const response = await fetch(`http://127.0.0.1:${free}/health`);
    assert.equal(response.status, 200);
  } finally {
    child.kill();
    await once(child, 'close');
  }
});
