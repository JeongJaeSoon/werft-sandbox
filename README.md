# werft-sandbox

A small HTTP API for booking rooms for study meetups, also used as a sandbox repository for testing GitHub integration (clone, approved push, pull requests).

Bookings are kept in memory and are lost on restart. The server listens on 127.0.0.1 only and has no authentication.

## Requirements

Node.js 22.9 or newer. There are no dependencies to install. The examples below use `curl`.

## Quick start

Start the server:

```sh
cp .env.example .env
npm start
```

It prints `booking API on http://127.0.0.1:3000`. Check that it is up:

```sh
curl http://127.0.0.1:3000/health
# {"ok":true}
```

Create a booking. `start` and `end` are ISO 8601 times with an explicit offset (`Z` or `+hh:mm`):

```sh
curl -X POST http://127.0.0.1:3000/bookings \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T19:00:00+09:00","end":"2027-03-24T21:00:00+09:00"}'
```

```json
{
  "booking": {
    "id": "f34bbdf1-a8ca-4e42-ac83-f22b0120dc03",
    "room": "A",
    "title": "Reading group",
    "start": "2027-03-24T10:00:00.000Z",
    "end": "2027-03-24T12:00:00.000Z",
    "status": "confirmed",
    "createdAt": "2027-01-01T03:25:07.198Z"
  },
  "mail": {
    "from": "meetups@example.com",
    "subject": "[Study meetup] Reading group on 2027-03-24 is confirmed",
    "text": "Room A, 19:00-21:00 (Asia/Seoul)"
  }
}
```

The `id` is different for every booking. Times in answers are always in UTC. The confirmation `mail` is only built, never sent.

List the active bookings, or read one by its `id`:

```sh
curl http://127.0.0.1:3000/bookings
curl http://127.0.0.1:3000/bookings/<id>
```

Cancel a booking. The answer is the booking with `"status": "cancelled"`; cancelled bookings no longer appear in the list and no longer block the room:

```sh
curl -X DELETE http://127.0.0.1:3000/bookings/<id>
```

If something goes wrong, the answer is a JSON object such as `{"error":"the room is already booked at that time"}` with a `400`, `404`, `409` or `413` status. Changing a booking, filtering the list by room, validation rules, error messages and settings (`PORT`, `TIMEZONE`, `MAIL_FROM`) are described in [docs/booking.md](docs/booking.md).

## Test

```sh
npm test            # unit and API tests
npm run test:soak   # about two minutes of repeated booking and cancelling
```

## Documentation

- [docs/booking.md](docs/booking.md): API reference (every endpoint with example answers, validation rules, errors, configuration).
- [AGENTS.md](AGENTS.md): layout, commands, behaviour rules and conventions for contributors and coding agents.
