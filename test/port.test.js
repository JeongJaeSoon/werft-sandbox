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

const TIMEOUT_MS = 5000;

// Fails with a readable message if `promise` takes longer than TIMEOUT_MS.
const within = (promise, what) => {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${TIMEOUT_MS} ms waiting for ${what}`)), TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

// Starts src/main.js with the given environment. The process is stopped when
// the test ends, whether it passed or not.
//   run.stdout, run.stderr  what it has printed so far
//   run.exited              resolves with the exit code once it ends
//   run.listening()         resolves with the startup line; rejects, with the
//                           output, if it exits or stays silent first
function startServer(t, env) {
  const child = spawn(process.execPath, [main], {
    env: { ...process.env, PORT: undefined, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const run = { stdout: '', stderr: '', kill: (signal) => child.kill(signal) };
  child.stdout.on('data', (chunk) => { run.stdout += chunk; });
  child.stderr.on('data', (chunk) => { run.stderr += chunk; });
  run.exited = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
  const output = () => `stdout ${JSON.stringify(run.stdout)}, stderr ${JSON.stringify(run.stderr)}`;

  run.listening = async () => {
    const startupLine = new Promise((resolve, reject) => {
      const check = () => {
        const line = run.stdout.split('\n').find((text) => text.startsWith('booking API on '));
        if (line) resolve(line);
      };
      child.stdout.on('data', check);
      run.exited.then((code) => reject(new Error(`server exited with code ${code} before it listened`)));
    });
    try {
      return await within(startupLine, 'the server to listen');
    } catch (error) {
      throw new Error(`${error.message}; ${output()}`);
    }
  };

  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    try {
      await within(run.exited, 'the server to stop');
    } catch (error) {
      child.kill('SIGKILL');
      throw error;
    }
  });
  return run;
}

const freePort = async () => {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
};

const assertOneLineError = (run, pattern, value) => {
  assert.match(run.stderr, pattern, value);
  assert.equal(run.stderr.trim().split('\n').length, 1, `${value}: ${run.stderr}`);
  assert.equal(run.stdout, '', value);
};

test('the server exits with an error for an invalid PORT', async (t) => {
  for (const value of ['0', '-1', '3000.5', '65536', 'abc', '1e3', '0x10']) {
    const run = startServer(t, { PORT: value });
    assert.equal(await within(run.exited, `exit for PORT=${value}`), 1, value);
    assertOneLineError(run, /^Invalid PORT .*1 to 65535/, value);
  }
});

test('the printed address is the one that accepts connections', async (t) => {
  const port = await freePort();
  const run = startServer(t, { PORT: ` ${port} ` });
  assert.equal(await run.listening(), `booking API on http://127.0.0.1:${port}`);
  const response = await within(fetch(`http://127.0.0.1:${port}/health`), 'the health check');
  assert.equal(response.status, 200);
});

test('a port that is already in use gives a one-line error and exit code 1', async (t) => {
  const busy = createServer().listen(0, '127.0.0.1');
  t.after(() => busy.close());
  await once(busy, 'listening');
  const { port } = busy.address();

  const run = startServer(t, { PORT: String(port) });
  assert.equal(await within(run.exited, 'the exit of a server on a busy port'), 1);
  assertOneLineError(run, new RegExp(`^Cannot listen on 127\\.0\\.0\\.1:${port}: `), String(port));
});

test('a server that exits early is reported with its output', async (t) => {
  const run = startServer(t, { PORT: '0' });
  await assert.rejects(run.listening(), /exited with code 1 before it listened.*Invalid PORT/s);
});

test('SIGTERM and SIGINT stop the server cleanly with exit code 0', async (t) => {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const port = await freePort();
    const run = startServer(t, { PORT: String(port) });
    await run.listening();
    run.kill(signal);
    assert.equal(await within(run.exited, `exit after ${signal}`), 0, signal);
    assert.match(run.stdout, new RegExp(`${signal} received, shutting down`));
  }
});
