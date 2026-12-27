import { createApp } from './server.js';
import { createStore } from './store.js';

const port = Number(process.env.PORT ?? 3000);
const app = createApp({
  store: createStore({ file: process.env.DATA_FILE ?? 'data/bookings.json' }),
  from: process.env.MAIL_FROM,
  timeZone: process.env.TIMEZONE,
});

app.listen(port, '127.0.0.1', () => {
  console.log(`booking API on http://127.0.0.1:${port}`);
});
