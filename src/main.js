import { createApp } from './server.js';

const port = Number(process.env.PORT ?? 3000);
const app = createApp({
  from: process.env.MAIL_FROM,
  fromName: process.env.MAIL_FROM_NAME,
  timeZone: process.env.TIMEZONE,
});

app.listen(port, '127.0.0.1', () => {
  console.log(`booking API on http://127.0.0.1:${port}`);
});
