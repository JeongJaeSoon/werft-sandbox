# Study meetup booking

A small HTTP API to book rooms for study meetups. Bookings are kept in memory and are lost on restart.
Requires Node 22.9 or newer; there are no dependencies to install.

## Run

```sh
cp .env.example .env
npm start
```

The server listens on 127.0.0.1 only and has no authentication.

## API

| Method | Path | Result |
| --- | --- | --- |
| `POST` | `/bookings` | Creates a booking and returns it with the confirmation mail (no mail is sent). `409` if the room is taken. |
| `GET` | `/bookings` | Lists bookings. |
| `DELETE` | `/bookings/:id` | Cancels a booking. |

```sh
curl -X POST http://127.0.0.1:3000/bookings \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T19:00:00+09:00","end":"2027-03-24T21:00:00+09:00"}'
```

Times need an explicit offset. Invalid requests get `400`:

- `title` is trimmed, must not be empty and may be at most 100 characters.
- `start` must be before `end`, and a booking lasts at most 4 hours.
- A booking must start no earlier than now and end within 4 weeks from now.

 A booking may start exactly when another one in the same room ends.

## Test

```sh
npm test            # unit and API tests
npm run test:soak   # about two minutes of repeated booking and cancelling
```
