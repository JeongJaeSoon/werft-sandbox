# werft-sandbox

A small HTTP API for booking rooms for study meetups, also used as a sandbox repository for testing GitHub integration (clone, approved push, pull requests).

By default bookings are kept in memory and are lost on restart; set `DATA_FILE` to keep them in a JSON file (see below). The server listens on 127.0.0.1 only and has no authentication.

Please book a room at least 48 hours ahead. Cancelling is free.

Note: Rooms can be booked up to four weeks ahead.

Questions about a booking? Open an issue in this repository.

## Requirements

Node.js 22.9 or newer (CI runs on Node 22 and 24). There are no dependencies to install. The examples below use `curl`.

No build step is needed.

The server has no runtime dependencies.

## Quick start

You need two terminals: one keeps the server running, the other sends the requests.

**Terminal 1: start the server.** It keeps running until you stop it with Ctrl+C.

```sh
cp .env.example .env
npm start
```

It prints `booking API on http://127.0.0.1:3000`.

**Terminal 2: send requests with `curl`.** Check that the server is up:

```sh
curl http://127.0.0.1:3000/health
# {"ok":true}
```

Create a booking. `start` and `end` are ISO 8601 times with an explicit offset (`Z` or `+hh:mm`):

```sh
curl -X POST http://127.0.0.1:3000/bookings \
  -H 'Content-Type: application/json' \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T19:00:00+09:00","end":"2027-03-24T21:00:00+09:00"}'
```

```json
{
  "booking": {
    "id": "3492cf4f-a6b6-478b-8c36-742988872456",
    "room": "A",
    "title": "Reading group",
    "start": "2027-03-24T10:00:00.000Z",
    "end": "2027-03-24T12:00:00.000Z",
    "status": "confirmed",
    "createdAt": "2027-01-01T04:32:56.562Z"
  },
  "mail": {
    "from": "meetups@example.com",
    "subject": "[Study meetup] Reading group on 2027-03-24 is confirmed",
    "text": "Room A, 19:00-21:00 (Asia/Seoul)"
  }
}
```

The `id` is different for every booking. Two kinds of times appear here:

- In the `booking`, `start` and `end` are always in UTC: `19:00+09:00` is shown as `10:00:00.000Z`.
- In the `mail`, the times are local times in the configured `TIMEZONE` (`Asia/Seoul` by default): `19:00-21:00 (Asia/Seoul)`.

The mail is only built, never sent.

Copy the `id` from your own answer into a shell variable (the value below is the one from the example), then use it to read and cancel the booking:

```sh
ID=3492cf4f-a6b6-478b-8c36-742988872456
curl http://127.0.0.1:3000/bookings          # list the active bookings
curl http://127.0.0.1:3000/bookings/$ID      # read one booking
curl -X DELETE http://127.0.0.1:3000/bookings/$ID   # cancel it
```

Cancelling answers with the booking and `"status": "cancelled"`. Cancelled bookings no longer appear in the list and no longer block the room.

To book the same slot on several days or weeks at once (all or none), use `POST /bookings/recurring` with `frequency` (`daily`, `weekly` or `monthly`) and `count` (1 to 52):

```sh
curl -X POST http://127.0.0.1:3000/bookings/recurring \
  -H 'Content-Type: application/json' \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T19:00:00+09:00","end":"2027-03-24T21:00:00+09:00","frequency":"weekly","count":3}'
```

The answer is `201` with a `seriesId`, the `bookings` (one per occurrence, each with that `seriesId`) and one summary `mail`. Occurrences keep the local time of day in `TIMEZONE`, also when the clocks change. `monthly` keeps the day of the month and uses the last day of a shorter month (31 January, 28 February, 31 March). If one occurrence collides with an existing booking, nothing is booked and the `409` lists every colliding occurrence in `conflicts`. Each occurrence can be changed or cancelled like any other booking. `GET /bookings?seriesId=$SERIES_ID&includeCancelled=true` lists a whole series, `PATCH /bookings/series/$SERIES_ID` changes the `room` and/or `title` of all its confirmed occurrences at once (all or none; `409` if the new room collides), and `DELETE /bookings/series/$SERIES_ID` cancels them at once (both take `?from=<time>` to leave alone the occurrences that end at or before it). Details are in [docs/booking.md](docs/booking.md#recurring-bookings) and [Updating a series](docs/booking.md#updating-a-series).

To avoid overwriting a change made by another client, read a booking with `GET /bookings/:id`, which sends an `ETag` header, and send it back as `If-Match` with `PATCH` or `DELETE /bookings/:id`. A booking that changed in the meantime gives `412`; without the header nothing is checked. The same `ETag` can be sent as `If-None-Match` on `GET /bookings/:id`: an unchanged booking then answers `304 Not Modified` with no body. The `ETag` is worked out from the booking, so the file format does not change. Details are in [docs/booking.md](docs/booking.md#conditional-updates-etag-and-if-match).

To see when room `A` is still free, ask for the free slots in a time range (`room`, `from` and `to` are all required):

```sh
curl "http://127.0.0.1:3000/availability?room=A&from=2027-03-24T09:00:00Z&to=2027-03-24T18:00:00Z"
```

Bookings are never deleted on their own. To remove old ones for good, use `POST /bookings/prune` with a required `before` time (at least 7 days in the past); by default only cancelled bookings that ended at or before it are removed (`"scope": "all"` also removes finished confirmed ones), and `"dryRun": true` only counts them. Bookings that a live `Idempotency-Key` record still points at are kept. Details are in [docs/booking.md](docs/booking.md#pruning-old-bookings).

```sh
curl -X POST http://127.0.0.1:3000/bookings/prune -d '{ "before": "2027-01-01T00:00:00Z", "dryRun": true }'
```

To list the rooms that have bookings, with their confirmed and cancelled counts (add `includeCancelled=true` to also list rooms with only cancelled bookings):

```sh
curl "http://127.0.0.1:3000/rooms"
```

If something goes wrong, the answer is a JSON object such as `{"error":"the room is already booked at that time"}` with a `400`, `404`, `409` or `413` status. Changing a booking, filtering the list by room, the CSV and calendar (`.ics`) downloads, validation rules, error messages and settings (`PORT`, `TIMEZONE`, `MAIL_FROM`, `DATA_FILE`) are described in [docs/booking.md](docs/booking.md).

## Keeping bookings across restarts

Set `DATA_FILE` to a file path, for example `DATA_FILE=data/bookings.json` in `.env` (the directory must already exist; the path itself must not be a symbolic link). Bookings (recurring ones carry an optional `seriesId`; a file that holds one cannot be read by older code) and `Idempotency-Key` records are then loaded at startup and saved atomically, together, after every change; an unusable path or an invalid file stops the server at startup instead of being overwritten. Leave it unset or empty to keep everything in memory. `Idempotency-Key` records are limited to 1,000 keys and 4 MiB in total; the oldest are dropped first, and the file format stays version 1. Run only one server per file: there is no lock. Details are in [docs/booking.md](docs/booking.md#persistence).

## Test

```sh
npm test            # unit and API tests
npm run test:soak   # about two minutes of repeated booking and cancelling
SOAK_PERSIST=1 npm run test:soak   # the same, with a DATA_FILE and restarts
```

## Documentation

- [docs/booking.md](docs/booking.md): API reference (every endpoint with example answers, validation rules, errors, configuration).
- [AGENTS.md](AGENTS.md): layout, commands, behaviour rules and conventions for contributors and coding agents.
