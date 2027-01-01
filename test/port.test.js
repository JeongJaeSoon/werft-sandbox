import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, test } from 'node:test';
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

const STARTUP_MS = 5000;
const EXIT_MS = 5000;
const children = new Set();

// Whatever a test leaves running is killed when the file is done.
after(() => {
  for (const child of children) child.kill('SIGKILL');
});

const within = (promise, ms, what) => {
  const timer = new AbortController();
  const timeout = sleep(ms, undefined, { signal: timer.signal }).then(
    () => { throw new Error(`timed out after ${ms} ms waiting for ${what}`); },
    () => new Promise(() => {}),
  );
  return Promise.race([promise, timeout]).finally(() => timer.abort());
};

// Starts src/main.js. `exited` settles when the process ends; `listening`
// settles with the startup line, or rejects with the process output if the
// server exits first or says nothing within STARTUP_MS.
const start = (env) => {
  const child = spawn(process.execPath, [main], {
    env: { ...process.env, PORT: undefined, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  const run = { child, stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { run.stdout += chunk; });
  child.stderr.on('data', (chunk) => { run.stderr += chunk; });

  run.exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      children.delete(child);
      resolve({ code, signal });
    });
  });
  const output = () => `stdout: ${JSON.stringify(run.stdout)} stderr: ${JSON.stringify(run.stderr)}`;

  run.listening = within(new Promise((resolve, reject) => {
    const check = () => {
      const line = run.stdout.split('\n').find((text) => text.startsWith('booking API on '));
      if (line) resolve(line);
    };
    child.stdout.on('data', check);
    run.exited.then(({ code, signal }) => {
      reject(new Error(`server exited (code ${code}, signal ${signal}) before it listened; ${output()}`));
    }, reject);
  }), STARTUP_MS, 'the server to listen').catch((error) => {
    child.kill('SIGKILL');
    throw new Error(`${error.message}; ${output()}`);
  });
  run.listening.catch(() => {});

  run.stop = async () => {
    child.kill('SIGTERM');
    try {
      return await within(run.exited, EXIT_MS, 'the server to stop');
    } catch (error) {
      child.kill('SIGKILL');
      throw error;
    }
  };
  return run;
};

const freePort = async () => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
};

test('the server exits with an error for an invalid PORT', async () => {
  for (const value of ['0', '-1', '3000.5', '65536', 'abc', '1e3', '0x10']) {
    const run = start({ PORT: value });
    const { code } = await within(run.exited, EXIT_MS, `exit for PORT=${value}`);
    assert.equal(code, 1, value);
    assert.match(run.stderr, /^Invalid PORT .*1 to 65535/, value);
    assert.equal(run.stderr.trim().split('\n').length, 1, value);
    assert.equal(run.stdout, '', value);
  }
});

test('the printed address is the one that accepts connections', async () => {
  const port = await freePort();
  const run = start({ PORT: ` ${port} ` });
  try {
    assert.equal(await run.listening, `booking API on http://127.0.0.1:${port}`);
    const response = await within(fetch(`http://127.0.0.1:${port}/health`), EXIT_MS, 'the health check');
    assert.equal(response.status, 200);
  } finally {
    await run.stop();
  }
});

test('a port that is already in use gives a one-line error and exit code 1', async () => {
  const busy = createServer();
  busy.listen(0, '127.0.0.1');
  await once(busy, 'listening');
  const { port } = busy.address();
  const run = start({ PORT: String(port) });
  try {
    const { code } = await within(run.exited, EXIT_MS, 'the exit of a server on a busy port');
    assert.equal(code, 1);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, new RegExp(`^Cannot listen on 127\\.0\\.0\\.1:${port}: `));
    assert.equal(run.stderr.trim().split('\n').length, 1);
  } finally {
    run.child.kill('SIGKILL');
    busy.close();
  }
});

test('a server that exits early is reported with its output', async () => {
  const run = start({ PORT: '0' });
  await assert.rejects(run.listening, /exited \(code 1.*before it listened.*Invalid PORT/s);
});
