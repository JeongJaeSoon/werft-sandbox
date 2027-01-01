import { parsePort } from './port.js';
import { createApp } from './server.js';

let port;
try {
  port = parsePort(process.env.PORT);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const app = createApp({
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
