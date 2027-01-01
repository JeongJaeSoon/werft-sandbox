import { parsePort } from './port.js';
import { createApp } from './server.js';
import { createStore } from './store.js';

let port;
try {
  port = parsePort(process.env.PORT);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

// DATA_FILE unset, empty or whitespace-only keeps the bookings in memory only. Otherwise an
// unusable directory or an invalid file stops the server here, before it listens.
let store;
try {
  store = createStore({ dataFile: process.env.DATA_FILE });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const app = createApp({
  store,
  from: process.env.MAIL_FROM,
  timeZone: process.env.TIMEZONE,
});

app.on('error', (error) => {
  console.error(`Cannot listen on 127.0.0.1:${port}: ${error.message}`);
  process.exit(1);
});

app.listen(port, '127.0.0.1', () => {
  console.log(`booking API on http://127.0.0.1:${app.address().port}`);
});

// On SIGTERM or SIGINT stop taking new connections, let running requests finish and exit 0.
// Every change is already saved when it is answered, so there is nothing to flush. A second signal, or a request that
// does not finish within SHUTDOWN_TIMEOUT_MS, ends the process at once.
const SHUTDOWN_TIMEOUT_MS = 5000;
let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) process.exit(1);
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  const timer = setTimeout(() => {
    console.error('shutdown timed out, exiting');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timer.unref();
  app.close(() => process.exit(0));
  app.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
