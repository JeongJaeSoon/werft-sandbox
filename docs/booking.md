# Study meetup booking: API reference

A small HTTP API to book rooms for study meetups. For installing and starting the server, see the [README](../README.md). By default bookings are kept in memory and are lost on restart; set `DATA_FILE` to keep them in a file (see [Configuration](#configuration)). The server listens on 127.0.0.1 only and has no authentication. Rooms can be booked up to four weeks ahead.

The examples use the default address `http://127.0.0.1:3000`. Requests with a body are JSON: send `Content-Type: application/json` (the examples do). Answers are JSON (`content-type: application/json`, with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`) too, with three exceptions: `GET /bookings.csv` answers with CSV (`text/csv`, see [CSV download](#csv-download)), `GET /bookings.ics` and `GET /bookings/:id.ics` answer with an iCalendar file (`text/calendar`, see [Calendar download](#calendar-download)), and `HEAD /health`, `HEAD /bookings/:id` and `HEAD /bookings/:id.ics` answer with headers only and no body (their `Content-Length` is the length of the body the matching `GET` would send). An invalid request to `/bookings.csv` or `/bookings.ics` still gets a JSON error. In the examples, `$ID` is a shell variable that holds the `id` of a booking, for example `ID=3492cf4f-a6b6-478b-8c36-742988872456` (copy the id from your own answer; do not type `<id>` in a shell, it is read as redirection). The examples run in the order of this page and use one booking: cancelling comes after updating, because a cancelled booking cannot be modified (`409`), so run the `DELETE` example last or use another booking for it. The examples for creating, updating and cancelling show the answers of one real booking, in that order, so the id and `createdAt` are the same in all of them; they differ on every run.

## Configuration

Settings are read once when the server starts, from the environment or from `.env` (see `.env.example`).

On `SIGTERM` or `SIGINT` the server stops accepting connections, lets running requests finish and exits with code 0 (it prints `<signal> received, shutting down`). A request that is still running after 5 seconds, or a second signal, ends the process at once with code 1. Without `DATA_FILE` the bookings are only in memory, so they are gone after any stop. With `DATA_FILE` every change is already saved before it is answered, so a stop loses nothing.

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `3000` | TCP port on 127.0.0.1. Unset, empty or whitespace-only means the default. Otherwise, after trimming surrounding spaces, only a decimal integer from 1 to 65535 is accepted; `0`, negative numbers, fractions, exponent (`1e3`) and hex (`0x10`) forms are rejected. An invalid value stops the server at startup with a one-line error and exit code 1. The startup line shows the address that is actually listening. |
| `TIMEZONE` | `Asia/Seoul` | IANA time zone used in the confirmation mail. Empty or whitespace-only means the default. An invalid name stops the server at startup with an error. |
| `DATA_FILE` | (unset) | Path of a JSON file that keeps the bookings across restarts. Unset, empty or whitespace-only means memory only, exactly as before. A relative path is resolved against the directory the server is started from. See [Persistence](#persistence). |
| `MAIL_FROM` | `meetups@example.com` | Sender of the confirmation mail. Empty or whitespace-only means the default. Otherwise, after trimming, it must look like `name@domain`: no spaces, no control characters (such as line breaks) and no `<`, `>` or second `@`. An invalid value stops the server at startup with an error. |

## Persistence

With `DATA_FILE` set, the bookings (cancelled ones included) are loaded from that file when the server starts and the whole list is written back after every successful `POST`, `PATCH` and `DELETE`.

- **Format**: `{ "version": 1, "bookings": [ ... ] }`. Each booking has `id`, `room`, `title`, `start`, `end`, `status` and `createdAt`; times are epoch milliseconds. A booking made by [`POST /bookings/recurring`](#recurring-bookings) also has a `seriesId` (an optional field: other bookings do not have the key at all, and a file without it stays valid, so the format version stays `1`). A file that holds a `seriesId` cannot be read by a server from before `POST /bookings/recurring` existed: it refuses the unknown field at startup, so do not downgrade the code after recurring bookings were saved. Likewise a server from before `monthly` recurrence existed refuses a file that holds an Idempotency-Key record of a `monthly` recurring request (it accepts only `daily` and `weekly` there), so do not downgrade the code after such a series was saved with an `Idempotency-Key`. It may also hold an `idempotencyKeys` array of [Idempotency-Key](#idempotency-key) records; a file without that field has none. When a file holds more Idempotency-Key records than the current limits allow (for example one written with larger limits), it is still loaded: expired records and the oldest excess ones are dropped in memory, and the file is rewritten by the next saved change. Do not edit the file by hand while the server runs.
- **Atomic saves**: the data is written to a temporary file in the same directory (`.<name>.<pid>.<random>.tmp`), flushed with `fsync` and renamed over the file, all synchronously before the request is answered. A crash leaves the old or the new file, never half of one. A temporary file left by a crash may be deleted.
- **File permissions**: a save keeps the permission bits (`rwx` for owner, group and others) of the existing file, so a `0o600` or `0o640` file is never loosened by the rename; a file created by the first save is `0o600` (owner only). The owner and group of the file are not copied.
- **Startup checks**: the server refuses to start (one-line error, exit code 1) when the parent directory does not exist or is not writable, when the path is a directory or another non-regular file, when the path itself is a symbolic link (a broken one too; it is never followed or replaced, so use the path of the real file), or when an existing file is invalid: 0 bytes (treated as corrupt, not as empty), not valid JSON, not an object with `version` `1` and a `bookings` array, a record with a missing, unknown or invalid field, a duplicate `id`, an empty or non-text `seriesId`, an invalid Idempotency-Key record (a bad key, a duplicate key, a `bookingId` that matches no booking, or the answer of a recurring request that does not list its occurrences), or two confirmed bookings that overlap in the same room (rooms compared case-insensitively). Nothing is repaired or overwritten. A file that does not exist yet is fine: it is created by the first change.
- **Save failures**: when writing fails (for example a full disk), the change is undone in memory (a booking, or all occurrences of a recurring request, and the Idempotency-Key record together) and the request answers `500` `internal error`. The cause is only in the server log, and no temporary file is left. The file keeps its previous content.
- **Pruning**: cancelled and finished bookings stay in the file until [`POST /bookings/prune`](#pruning-old-bookings) deletes them; the server never prunes on its own, also not at startup.
- **Single process only**: there is no lock file. Run only one server per `DATA_FILE`; two processes would overwrite each other's changes.

## Endpoints

### Path parameters

The parts of a path that name a booking or a series (`:id` in `/bookings/:id`, `/bookings/:id.ics`, `:seriesId` in `/bookings/series/:seriesId`) are percent-decoded once, like the values in a query string, so `GET /bookings/3492cf4f%2Da6b6%2D478b%2D8c36%2D742988872456` reads the same booking as the unencoded id. The route is matched first and the segment is decoded afterwards:

- An encoded slash (`%2F`) stays inside its segment. `/bookings/a%2Fb` is one id, `a/b`, which is unknown (`404`); it never selects another route.
- The `.ics` suffix is looked for after decoding, so `/bookings/$ID%2Eics` is the calendar file of `$ID`, like `/bookings/$ID.ics`. `GET` and `HEAD` read it; for other methods the segment is an id, as before.
- A malformed escape (for example `%E0%A4%A`) is `400` with `{"error":"invalid request URL"}`, on every method.
- The decoded `seriesId` is the one echoed in the answer of `PATCH` and `DELETE /bookings/series/:seriesId`.

| Method | Path | Result |
| --- | --- | --- |
| `GET` | `/health` | `200` with `{"ok":true}`. `HEAD /health` answers `200` without a body, with the same headers as `GET`, including a `Content-Length` equal to the length in bytes of the `GET` body (`{"ok":true}` is 11). |
| `POST` | `/bookings` | Creates a booking and returns it with the confirmation mail (no mail is sent). `409` if the room is taken. An optional `Idempotency-Key` header makes a retry safe (see [Idempotency-Key](#idempotency-key)). |
| `POST` | `/bookings/recurring` | Creates the same booking on several days or weeks at once, all or none, and returns the bookings with one summary mail (see [Recurring bookings](#recurring-bookings)). `409` if any occurrence collides. The optional `Idempotency-Key` header works as on `POST /bookings`. |
| `GET` | `/bookings` | Lists active (`confirmed`) bookings. Cancelled bookings are left out unless the query is `?includeCancelled=true`. Add `?room=<name>` to list one room only, `?seriesId=<id>` to list one recurring series and `?from=...&to=...` to list a time range (see below). Sorted by start time. |
| `GET` | `/bookings.csv` | Downloads the same list as a CSV file, with the same query parameters and order (see below). |
| `GET` | `/bookings.ics` | Downloads the same list as an iCalendar file for calendar apps, with the same query parameters and order (see [Calendar download](#calendar-download)). |
| `GET` | `/availability` | Lists the free time of one room in a time range, as `slots` (see [Availability](#availability)). `room`, `from` and `to` are required. |
| `GET` | `/rooms` | Lists the rooms that have bookings, with their confirmed and cancelled counts (see [Rooms](#rooms)). `includeCancelled=true` also lists rooms with only cancelled bookings. |
| `GET` | `/bookings/:id` | Returns one booking, cancelled ones included (see below). `404` if the id is unknown. |
| `HEAD` | `/bookings/:id` | Same checks and headers as `GET /bookings/:id`, with an empty body (see [Conditional reads](#conditional-reads-if-none-match)). |
| `GET` | `/bookings/:id.ics` | Downloads one booking as an iCalendar file, cancelled ones included (see [Calendar download](#calendar-download)). `404` if the id is unknown. It has its own `ETag`, and a matching `If-None-Match` gives `304`. |
| `HEAD` | `/bookings/:id.ics` | The same checks and headers as `GET /bookings/:id.ics`, with no body. |
| `PATCH` | `/bookings/:id` | Changes `room`, `title`, `start` and/or `end` of a confirmed booking (see below). |
| `DELETE` | `/bookings/:id` | Cancels a booking (see below). |
| `PATCH` | `/bookings/series/:seriesId` | Changes `room` and/or `title` of the confirmed occurrences of a recurring series at once, all or none, optionally only those that end after `from` (see [Updating a series](#updating-a-series)). `404` if no booking has that `seriesId`, `409` if a new room collides. |
| `DELETE` | `/bookings/series/:seriesId` | Cancels the confirmed occurrences of a recurring series at once, all or none, optionally only those that end after `from` (see [Cancelling a series](#cancelling-a-series)). `404` if no booking has that `seriesId`. |
| `POST` | `/bookings/prune` | Deletes old bookings for good, or with `dryRun` only counts them (see [Pruning old bookings](#pruning-old-bookings)). `before` is required. |

Any other path or method gives `404` with `{"error":"not found"}` (there is no `405`). A request target that cannot be read as a path (for example `//`) gives `400` with `{"error":"invalid request URL"}`.

## The booking object

```json
{
  "id": "3492cf4f-a6b6-478b-8c36-742988872456",
  "room": "A",
  "title": "Reading group",
  "start": "2027-03-24T10:00:00.000Z",
  "end": "2027-03-24T12:00:00.000Z",
  "status": "confirmed",
  "createdAt": "2027-01-01T04:32:56.562Z"
}
```

- `id` is generated by the server.
- `room` and `title` are stored without leading and trailing spaces. They may not contain control characters and may be at most 200 characters long (see below).
- `start`, `end` and `createdAt` are always shown in UTC with milliseconds (`Z`), whatever offset was sent. The confirmation mail is different: it shows local times in `TIMEZONE`.
- `status` is `confirmed` or `cancelled`.

## Creating a booking

`POST /bookings` takes a JSON object with `room`, `title`, `start` and `end`. `room` and `title` must be non-empty text (spaces around them are trimmed). Unknown fields are ignored. A body that is valid JSON but not an object (`null`, an array, a string, a number) is `400` with `request body must be a JSON object`, the same answer as on `POST /bookings/recurring` and `PATCH /bookings/:id`; a body that is not JSON at all is `400` with `request body must be JSON`.

`room` and `title` are put into the confirmation mail, so they are checked on `POST` and on `PATCH` alike: ASCII control characters (`0x00`-`0x1F`, which include `\r`, `\n` and tab, and `0x7F`) are refused with `400` (`room must not contain control characters`), also a line break at the end, and more than 200 characters after trimming is refused with `400` (`room must be at most 200 characters`). The same applies to `title`. The mail builder also replaces any control character with a space, as a second line of defence.

```sh
curl -X POST http://127.0.0.1:3000/bookings \
  -H 'Content-Type: application/json' \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T19:00:00+09:00","end":"2027-03-24T21:00:00+09:00"}'
```

The answer is `201` with the booking and the confirmation mail. In the booking, `start` and `end` are in UTC (`19:00+09:00` is `10:00Z`). In the mail, the times are local times in the configured `TIMEZONE` (`Asia/Seoul` by default), so the text says `19:00-21:00 (Asia/Seoul)`:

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

### Times

Times need an explicit offset (`Z` or `+hh:mm` / `-hh:mm`). The date and time must exist: month 1-12, a day that is in that month (`2028-02-29` is fine, `2027-02-29` is not), hour 0-23, minute and second 0-59, and an offset with hours 0-23 and minutes 0-59. Seconds are optional and may have a fraction. `24:00`, `2027-02-30` and `+24:00` are rejected with `400` (`start`/`end` must be an ISO 8601 time with an offset). `end` must be after `start`.

### Rooms and overlap

Room names are compared case-insensitively and without surrounding spaces, so `A`, `a` and ` a ` are the same room: booking `a` while `A` is taken at that time gives `409`. A booking keeps the room name as it was last written, when it was created or updated.

Only confirmed bookings block a room; cancelled ones do not. A booking may start exactly when another one in the same room ends (`[start, end)`).

## Recurring bookings

`POST /bookings/recurring` books one room for a series of meetings, for example a study group that meets every Wednesday, in one request. **All occurrences are booked or none**: if any of them cannot be booked, nothing is stored.

```sh
curl -X POST http://127.0.0.1:3000/bookings/recurring \
  -H 'Content-Type: application/json' \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T19:00:00+09:00","end":"2027-03-24T21:00:00+09:00","frequency":"weekly","count":3}'
```

- **Body**: `room`, `title`, `start`, `end`, `frequency` and `count`, all required, and nothing else: an unknown field is `400` (`unknown field: interval`), unlike `POST /bookings`, so a misspelled or unsupported option is never ignored silently. `room`, `title`, `start` and `end` are checked as on `POST /bookings`; `start` and `end` describe the first occurrence. A body that is not a JSON object is `400`.
- **`frequency`**: `daily`, `weekly` or `monthly`. Any other value is `400` (`frequency must be one of: daily, weekly, monthly`).
- **`count`**: the number of occurrences, including the first one: an integer from `1` to `52`. Anything else (`0`, `53`, `1.5`, a text) is `400` (`count must be an integer from 1 to 52`). With `1` a series of one booking is made.
- **Which days**: occurrence `n` (counted from 1) is `n - 1` days (`daily`) or `7 * (n - 1)` days (`weekly`) after the first one. With `monthly` it is `n - 1` months after the first one, on the same day of the month or the last day of that month when it is shorter (see [Monthly occurrences](#monthly-occurrences)). The local times are kept as described in [Time zone and daylight saving time](#time-zone-and-daylight-saving-time).
- **Answer**: `201` with `seriesId`, `bookings` (one booking object per occurrence, in date order, each with the same `seriesId`) and `mail`, one summary mail for the whole series (no mail is sent):

```json
{
  "seriesId": "6f1c1e0a-2a47-4b0e-9a54-55f0b7f3d2c1",
  "bookings": [
    { "id": "3492cf4f-a6b6-478b-8c36-742988872456", "room": "A", "title": "Reading group", "start": "2027-03-24T10:00:00.000Z", "end": "2027-03-24T12:00:00.000Z", "status": "confirmed", "createdAt": "2027-01-01T04:32:56.562Z", "seriesId": "6f1c1e0a-2a47-4b0e-9a54-55f0b7f3d2c1" },
    { "id": "0b9c1f0e-...", "start": "2027-03-31T10:00:00.000Z", "end": "2027-03-31T12:00:00.000Z", "...": "..." },
    { "id": "d2e4a7b1-...", "start": "2027-04-07T10:00:00.000Z", "end": "2027-04-07T12:00:00.000Z", "...": "..." }
  ],
  "mail": {
    "from": "meetups@example.com",
    "subject": "[Study meetup] Reading group: 3 sessions from 2027-03-24 to 2027-04-07 confirmed",
    "text": "Room A (Asia/Seoul)\n1. 2027-03-24 19:00-21:00\n2. 2027-03-31 19:00-21:00\n3. 2027-04-07 19:00-21:00"
  }
}
```

  (The `...` only shortens this example; the real answer holds complete booking objects.) In the `text`, a session that ends on another local date shows that date too (`1. 2027-03-24 23:00-2027-03-25 01:00`).
- **`seriesId`**: a UUID that all bookings of the request share. It appears in every answer that shows such a booking (`GET /bookings`, `GET /bookings/:id`, `PATCH`, `DELETE`) and is not in the CSV and calendar downloads. Bookings made with `POST /bookings` have no `seriesId`. Every occurrence is a normal booking: it can be read, changed with `PATCH` (for example moved to another time) and cancelled with `DELETE` on its own, and it keeps its `seriesId`. A whole series is read with `GET /bookings?seriesId=...` (see [Listing bookings](#listing-bookings)) and cancelled with `DELETE /bookings/series/:seriesId` (see [Cancelling a series](#cancelling-a-series)). Its `room` and `title` can be changed for the whole series with `PATCH /bookings/series/:seriesId` (see [Updating a series](#updating-a-series)); times cannot, so move an occurrence with `PATCH /bookings/:id`.
- **Routing**: the path `/bookings/recurring` is only routed for `POST`. Other methods give the usual `404` (`booking not found` for `GET`, `PATCH` and `DELETE`, because the path is then read as a booking id).

### Monthly occurrences

With `frequency` `monthly`, occurrence `n` is on the same day of the month as the first one, `n - 1` months later, counted from the first occurrence every time (so the day never drifts). When that month is shorter, the occurrence is on its last day:

- a series from 31 January is on 31 January, 28 February (29 in a leap year), 31 March, 30 April, 31 May, and so on;
- a series from 29 February is on 29 February 2028, 29 March 2028, ..., 28 February 2029, 29 March 2029.

Each occurrence keeps the local time of `start` and `end` in `TIMEZONE`, and the end keeps the same number of local days after the start date as in the request. So `23:00` on 31 January to `01:00` on 1 February gives `23:00` on 28 February to `01:00` on 1 March (`2028`: 29 February to 1 March).

After clamping, the gap between two occurrences can be shorter than a month, so a booking that is longer than that gap can overlap the next one: 31 January 10:00 to 1 March 10:00 (29 days) repeated `monthly` has its second occurrence on 28 February, so the request is `400` with `occurrence 2 overlaps occurrence 1`. A clamped day that does not exist in `TIMEZONE` is refused like any other occurrence (see the next section), for example `the start of occurrence 4 does not exist in Africa/Cairo (daylight saving time gap)` for a series from 31 January at `00:30` when `Africa/Cairo` skips `00:00` to `00:59` on 30 April 2027. The count limit is the same as for the other frequencies (`1` to `52` occurrences, so the last one is 51 months after the first).

### Occurrences that overlap each other

The occurrences of one request must not overlap each other. If they do (for example a booking of 25 hours repeated `daily`, or one of 8 days repeated `weekly`), the request is `400` with the first pair found: `{"error":"occurrence 2 overlaps occurrence 1"}`. This is a mistake in the request, so it is a `400`, not a `409`. Occurrences that only touch (`[start, end)`, for example 24 hours repeated `daily`) are fine. The check uses the real times, so it also covers the days when the clocks change.

### Conflicts with existing bookings

Every occurrence is compared with the confirmed bookings of the same room, as on `POST /bookings` (room names compared case-insensitively, cancelled bookings never block). If at least one collides, the answer is `409` and nothing is stored. It keeps the usual `error` text and adds `conflicts`, one entry for **every** colliding occurrence (not only the first), so a client can fix all of them at once:

```json
{
  "error": "the room is already booked at that time",
  "conflicts": [
    { "occurrence": 2, "start": "2027-03-31T10:00:00.000Z", "end": "2027-03-31T12:00:00.000Z" },
    { "occurrence": 4, "start": "2027-04-14T10:00:00.000Z", "end": "2027-04-14T12:00:00.000Z" }
  ]
}
```

`occurrence` counts from 1 and `start` and `end` are in UTC. The ids of the bookings that are in the way are not part of the answer; use `GET /bookings?room=...&from=...&to=...` to see them.

### Time zone and daylight saving time

Occurrences keep the **local wall-clock time** in the configured `TIMEZONE` (`Asia/Seoul` by default), so a meeting at 19:00 stays at 19:00 when the clocks change. This is the only place where `TIMEZONE` changes what is stored, not only the mail. The rules:

- The local date and time of `start` in `TIMEZONE` is the anchor, whatever offset the request used: `2027-03-24T10:00:00Z` is `19:00` in `Asia/Seoul`, so the next day is `19:00` in `Asia/Seoul` again. The first occurrence is stored exactly as sent.
- `start` and `end` keep their local time of day, and `end` keeps the same number of local days after the start date as in the request, so a booking from `23:00` to `01:00` the next day moves both days together and keeps crossing midnight (also on the clamped day of a `monthly` series, see [Monthly occurrences](#monthly-occurrences)).
- The real length of an occurrence can differ by the size of the change on the day the clocks change (one hour for most zones): `01:00` to `04:00` is three hours, and only two on the day summer time starts.
- A local time that does not exist (the hour skipped when summer time starts) is refused, with the occurrence number, and nothing is stored: `{"error":"the start of occurrence 2 does not exist in Europe/Berlin (daylight saving time gap)"}` (`the end of ...` when `end` is the one that is missing).
- A local time that happens twice (the hour repeated when summer time ends) uses the earlier one.
- The years 1000 to 9999 are supported (occurrences in 9999 or later are `400`, `occurrence N is out of range`).
- Bookings that were made are never moved when `TIMEZONE` changes later. A retry with an `Idempotency-Key` gets the stored answer, whatever `TIMEZONE` is now.
- With the default `Asia/Seoul` (no daylight saving time) every `daily` or `weekly` occurrence is exactly 24 hours or 7 days after the one before; a `monthly` one is a whole number of calendar months after the first.

### Idempotency-Key for recurring requests

`POST /bookings/recurring` reads the same [Idempotency-Key](#idempotency-key) header with the same rules: a retry with the same key and the same request gets the first `201` answer (same `seriesId`, ids and mail) and books nothing, and a `400`, `409` or `500` is not remembered. The request is compared by `room`, `title`, `start`, `end`, `frequency` and `count` (`start` and `end` as instants), so `count` or `frequency` changed gives `409`. A key is shared by both endpoints: using it on `POST /bookings` and on `POST /bookings/recurring` (in either order) is always `409`, even when the room, title and times match, because the two requests are not the same request.

## Idempotency-Key

`POST /bookings` accepts an optional `Idempotency-Key` header, so a client can retry after a timeout without booking twice. `POST /bookings/recurring` accepts it too, see [Idempotency-Key for recurring requests](#idempotency-key-for-recurring-requests).

- **Format**: 1 to 255 visible ASCII characters (`0x21`–`0x7E`). Spaces and tabs around the value are not part of it. An empty or blank value, a longer value, a control character, a non-ASCII character, or a header sent more than once gives `400` (`Idempotency-Key must be 1 to 255 visible ASCII characters`, `Idempotency-Key may be given only once`).
- **Same key, same request**: the retry gets the first `201` answer again, with the same `id`, the same booking and the same `mail`. No second booking is made. Unknown fields do not count as a difference. The request is compared by its trimmed `room` and `title` (case-sensitively, so `A` and `a` are different here) and by `start` and `end`.
- **Same key, different request**: `409` with `{"error":"Idempotency-Key was already used with a different request."}`. Nothing is booked.
- **Failed first call**: a call that answers `400`, `409` or `500` is not remembered, so the same key can be used again with a valid request.
- **After a change**: a retry returns the first `201` answer exactly as it was created, even if the booking has been changed with `PATCH` or cancelled with `DELETE` (for a recurring request also when the whole series was cancelled with `DELETE /bookings/series/:seriesId`, which does not touch the stored answer, and neither does `PATCH /bookings/series/:seriesId`). No booking is created or changed. This answer is a snapshot from creation, so its `status` stays `confirmed` even after cancellation. The current state is read with `GET /bookings/:id`. The `ETag` header of a retry is the one of this stored answer, see [Conditional updates](#conditional-updates-etag-and-if-match).
- **Lifetime**: a key is remembered for 24 hours after its first `201`. After that, the same request is treated as a new booking, which normally gives `409` because the first booking still holds the room. At most 1,000 keys are kept, and together they may take at most 4 MiB (4 194 304 bytes). The size of a key is the UTF-8 size of its record as written to `DATA_FILE` (so Korean text and emoji count in bytes), and the answer of a recurring request (up to 52 bookings, about 16 KB) is part of it. When either limit is exceeded, the oldest keys are dropped first (first in, first out) until both hold, and the server logs it. Expired and excess keys are removed at the next saved change. A key whose record alone is larger than the byte limit (only possible with a small custom limit) does not fail the request: the booking is made and answered with `201`, but that key is not remembered, no older key is dropped for it, and a retry is treated as a new request (normally `409`, because the first booking holds the room). Stored answers are never shortened or changed, so the answer after `PATCH` or `DELETE` is still the first `201`. A booking that a live key record points at is not removed by [`POST /bookings/prune`](#pruning-old-bookings) either. The file format is unchanged (`version` `1`).
- **Without the header**: `POST` works as before, so the same request sent twice gives `409`.
- **Storage and scope**: keys are saved with the bookings, in `DATA_FILE` when it is set (see [Persistence](#persistence)), and kept in memory otherwise. Only one server process may use a file, as for the bookings. Only `POST /bookings` and `POST /bookings/recurring` read the header; other requests ignore it. The keys are not tied to a client, because the API has no authentication.

## Listing bookings

`GET /bookings` answers `200` with an array of booking objects (`[]` when there are none), sorted by `start` (see [Time range and order](#time-range-and-order)).

```sh
curl http://127.0.0.1:3000/bookings
curl "http://127.0.0.1:3000/bookings?includeCancelled=true"
curl "http://127.0.0.1:3000/bookings?room=A"
curl "http://127.0.0.1:3000/bookings?from=2027-03-24T00:00:00Z&to=2027-03-25T00:00:00Z"
```

- Only `confirmed` bookings are listed. `includeCancelled=true` (exactly `true`) adds the cancelled ones; given once, any other value counts as not set. `includeCancelled` given more than once is a `400` (`includeCancelled may be given only once`), like `room`, `seriesId`, `from` and `to`, also on `GET /bookings.csv`, `GET /bookings.ics` and `GET /rooms`.
- `room=A` lists only that room's bookings, matching the name the same way as above (`room=a` finds the same bookings). It combines with `includeCancelled=true` and with `from`/`to`.
- An empty or blank `room`, or `room` given more than once, is a `400`. A room with no bookings gives `200` and `[]`.
- `seriesId=<id>` lists only the bookings of that [recurring series](#recurring-bookings). The id is compared exactly as sent: it is not trimmed and the case is not changed. It combines with `room`, `includeCancelled=true` and `from`/`to`, so `?seriesId=<id>&includeCancelled=true` shows every occurrence of the series and `?seriesId=<id>&from=...` shows what [`DELETE /bookings/series/:seriesId?from=...`](#cancelling-a-series) would cancel. An empty or blank `seriesId`, or one given more than once, is a `400`. An unknown `seriesId` gives `200` and `[]` (not `404`), like a room with no bookings. Bookings made with `POST /bookings` are in no series. `GET /bookings.csv` and `GET /bookings.ics` take the same parameter; their columns and `UID`s do not change, so the CSV still has no `seriesId` column.

### Time range and order

`GET /bookings`, `GET /bookings.csv` and `GET /bookings.ics` accept `from` and `to`, ISO 8601 times with an explicit offset, checked like `start` and `end` (same rules as `POST`: the date and time must exist, `24:00` is rejected). They select the bookings that overlap the half-open range `[from, to)`, so a booking that only partly falls inside the range is included. Both are optional and may be used alone: `from` alone means "ends after `from`", `to` alone means "starts before `to`". Without either, nothing is filtered by time.

- A booking ending exactly at `from`, or starting exactly at `to`, is not included (half-open, like the conflict check).
- The range combines with `room`, `seriesId` and `includeCancelled`; all filters must match.
- `from` or `to` that is empty, blank, given more than once, not a valid time, or not followed by a later `to` (`to` must be after `from`; equal values are rejected too) is a `400`. On `/bookings.csv` this is a JSON `400`, not a CSV.
- Times are compared as instants, so `+09:00` and `Z` can be mixed. `TIMEZONE` does not apply.
- In a query string a literal `+` is read as a space, so write the offset as `%2B` (`+09:00` becomes `%2B09:00`) or use `Z`.
- The list is always sorted by `start`, then `end`, then creation time, then `id`, with or without a range.

```sh
# Bookings that overlap 2027-03-24 in Seoul time (a booking that spans midnight is included)
curl "http://127.0.0.1:3000/bookings?from=2027-03-24T00:00:00%2B09:00&to=2027-03-25T00:00:00%2B09:00"
```

## Availability

`GET /availability` answers the free time of one room inside a time range, so a client can show the slots that can still be booked. It takes `room`, `from` and `to`, all three required.

```sh
curl "http://127.0.0.1:3000/availability?room=A&from=2027-03-24T09:00:00Z&to=2027-03-24T18:00:00Z"
```

With the booking from the example above (10:00Z to 12:00Z in room `A`), the answer is `200`:

```json
{
  "room": "A",
  "from": "2027-03-24T09:00:00.000Z",
  "to": "2027-03-24T18:00:00.000Z",
  "slots": [
    { "start": "2027-03-24T09:00:00.000Z", "end": "2027-03-24T10:00:00.000Z" },
    { "start": "2027-03-24T12:00:00.000Z", "end": "2027-03-24T18:00:00.000Z" }
  ]
}
```

- `room` is the name as written, without surrounding spaces. It is matched like the `room` filter of the list: case-insensitive, spaces ignored (`room=a` and `room=%20A%20` give the same slots).
- `from` and `to` are ISO 8601 times with an offset, checked like `from` and `to` on the list endpoints (`to` must be after `from`; equal values are `400`). In the answer they are shown in UTC with milliseconds. In a query string write `+` as `%2B`.
- `slots` are the gaps in `[from, to)`: half-open, sorted by `start`, and never zero-length: two bookings that touch leave no slot between them. A booking that starts before `from` or ends after `to` is cut at the range edge. If the room is fully booked, `slots` is `[]`.
- Only confirmed bookings of that room count. Cancelled bookings never block, and `includeCancelled` is not supported here: it is ignored like any other unknown parameter.
- A room with no bookings, or a room name that does not exist, gives `200` with the whole range as one slot, the same way `GET /bookings?room=` gives `[]` for a room without bookings. A mistyped room name therefore also looks completely free; check the `room` in the answer.
- There is no minimum slot length and no slot grid: the slots are exact gaps, whatever their length.
- A missing `room`, `from` or `to` is `400` (`room is required`, `from is required`, `to is required`). Repeated or empty `room`, `from` or `to`, and invalid times, are `400` with the same messages as on the list endpoints. Other methods on `/availability` give `404`.

## Rooms

`GET /rooms` lists the rooms that appear in the bookings, with how many confirmed and cancelled bookings each has. A client can use it to check a room name before sending it to `/availability` or a list filter.

```sh
curl "http://127.0.0.1:3000/rooms"
```

With two confirmed bookings in room `A` (one written as `a`) and one cancelled booking in room `B`, the answer is `200`:

```json
{
  "rooms": [
    { "room": "A", "confirmed": 2, "cancelled": 0 }
  ]
}
```

With `includeCancelled=true` the same data gives:

```json
{
  "rooms": [
    { "room": "A", "confirmed": 2, "cancelled": 0 },
    { "room": "B", "confirmed": 0, "cancelled": 1 }
  ]
}
```

- Rooms are grouped the way all room comparisons are: case-insensitive, with surrounding spaces ignored. `A`, `a` and ` a ` are one room.
- Each entry shows the room name of the earliest-created booking of that room, cancelled bookings included; if two have the same creation time, the smaller `id` decides. The name does not depend on `includeCancelled`. A booking keeps the name it was last written with, so a `PATCH` that changes only the case of the room of the earliest booking also changes the name shown for that room.
- `confirmed` and `cancelled` are always both given, even when one of them is `0`.
- Without `includeCancelled`, only rooms with at least one confirmed booking are listed. `includeCancelled=true` (exactly `true`, as on `GET /bookings`) also lists rooms whose bookings are all cancelled, with `confirmed` set to `0`. Any other value counts as not set, but `includeCancelled` given more than once is `400`, as on `GET /bookings`.
- [Pruning](#pruning-old-bookings) deletes bookings, so a room can disappear from this list and the shown name can change when the earliest-created booking of a room is pruned.
- Rooms are sorted by their lower-case name, in code unit order.
- With no bookings (or none that match), the answer is `200` with `{ "rooms": [] }`.
- `room`, `from`, `to` and other query parameters are ignored. There is no time-range filter on this endpoint.
- Only `GET` is supported. Other methods (`POST`, `PATCH`, `DELETE`, `PUT`, `HEAD`) and paths below `/rooms` give `404` with `{"error":"not found"}`.

## CSV download

`GET /bookings.csv` returns the same bookings as `GET /bookings`, as a CSV file. It takes the same query parameters and checks them the same way: cancelled bookings are left out unless `includeCancelled=true`, `room=<name>` filters by room (case-insensitive, surrounding spaces ignored) and `from`/`to` filter by time range. An invalid `room`, `from` or `to`, or an `includeCancelled` given more than once, is a `400` with a JSON error body, not a CSV.

```sh
curl -OJ "http://127.0.0.1:3000/bookings.csv?room=A&includeCancelled=true"
```

- Columns, in this order: `id,room,title,start,end,status,createdAt`. `start`, `end` and `createdAt` are ISO 8601 in UTC (`2027-03-24T05:00:00.000Z`); `TIMEZONE` does not apply. Rows are sorted like the JSON list: by `start`, then `end`, then creation time, then `id`. `from` and `to` work as described above.
- The first line is always the header, so no bookings gives a header only (`200`).
- Lines end with CRLF, the last one too (RFC 4180). A field with a comma, a double quote or a line break is wrapped in double quotes, and a double quote inside it is doubled.
- A field that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`, so that a spreadsheet shows it as text instead of running it as a formula. For example the title `=SUM(A1)` is written as `'=SUM(A1)`.
- The body is UTF-8 without a byte order mark. In Excel, open the file with the UTF-8 import (Data > From Text/CSV) instead of double-clicking it, or Korean text may look garbled.
- Headers: `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="bookings.csv"`, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The file name is fixed.
- Only `GET` is supported; other methods give `404`.

## Calendar download

`GET /bookings.ics` returns the same bookings as `GET /bookings.csv`, as an iCalendar (RFC 5545) file that calendar apps can import. It takes the same query parameters and checks them the same way: `includeCancelled=true` (given more than once: `400`), `room=<name>`, `from` and `to`, with the same rules. An invalid query is a `400` with a JSON body. `GET /bookings/:id.ics` returns one booking as a calendar file, cancelled ones included, like `GET /bookings/:id`. An unknown id is `404` with `{"error":"booking not found"}` as JSON.

```sh
curl -OJ "http://127.0.0.1:3000/bookings.ics?room=A"
curl -OJ "http://127.0.0.1:3000/bookings/$ID.ics"
```

- The file is one `VCALENDAR` with one `VEVENT` per booking, in the same order as the list. No bookings gives a calendar with no events.
- Each event has `UID:<id>@study-meetup-booking.invalid`, `DTSTART` and `DTEND` in UTC (for example `DTSTART:20270324T100000Z`; `TIMEZONE` does not apply), `SUMMARY` (the title), `LOCATION` (the room) and `STATUS:CONFIRMED`, or `STATUS:CANCELLED` for a cancelled booking.
- `DTSTAMP` is the booking's `createdAt`, and `SEQUENCE` is not sent. The booking keeps no update time, so **a change made with `PATCH` is not picked up by a calendar app that already has the event**: it keeps the old times. To see the change, import the file again and replace the event, or delete the event and import it again.
- Cancelling: a new download leaves cancelled bookings out by default. To send a cancelled booking as `STATUS:CANCELLED`, use `includeCancelled=true`. Calendar apps that already hold an event do not always remove it when a later file leaves it out, so check the cancellation in the app.
- Text is escaped as RFC 5545 requires: a backslash, semicolon or comma in a title or room gets a backslash in front (`\\`, `\;`, `\,`). Control characters cannot occur, because `POST` and `PATCH` refuse them. Lines longer than 75 octets are folded: the line continues on the next line after a line break and one space, and a folded line never breaks inside a UTF-8 character, so Korean text and emoji stay whole.
- Headers: `Content-Type: text/calendar; charset=utf-8`, `Content-Disposition: attachment; filename="bookings.ics"` (`filename="booking.ics"` for one booking), `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The file names are fixed.
- **ETag and `If-None-Match`** (`GET` and `HEAD /bookings/:id.ics` only): the file of one booking has a strong `ETag` of its own: the first 16 bytes of the SHA-256 of the file's UTF-8 text, in base64url and double quotes. It is not the `ETag` of the JSON booking (see [Conditional updates](#conditional-updates-etag-and-if-match)), and it is worked out from the text each time, so nothing is stored. The file is deterministic: `DTSTAMP` is the booking's `createdAt` and no clock is read, so the `ETag` is the same after a restart, and it changes with any change that shows in the file (a `PATCH` of the title, room, `start` or `end`, or a `DELETE`, which sets `STATUS:CANCELLED`). A matching `If-None-Match` (the tag, its `W/` form, or `*`) answers `304 Not Modified` with an empty body and no `Content-Type` or `Content-Disposition`, but with the `ETag`, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. A malformed `If-None-Match` is `400` and an unknown id is `404`, as for `GET /bookings/:id`. `HEAD /bookings/:id.ics` gives the same status and headers with no body; on `200` its `Content-Length` is the UTF-8 length of the file a `GET` sends. `If-Match` is not evaluated on the file, and `PATCH` on a `.ics` path stays `404`.
- `GET` is the only method of `/bookings.ics`; other methods give `404`. `/bookings/:id.ics` supports `GET` and `HEAD` (see above); other methods give `404`.

## Reading one booking

`GET /bookings/:id` answers `200` with the booking object itself (not wrapped in `{ booking, mail }`). A cancelled booking is returned too, with `status` set to `cancelled`; unlike the list, it is not hidden. An unknown id gives `404` with `{"error":"booking not found"}`. The answer has an `ETag` header, see [Conditional updates](#conditional-updates-etag-and-if-match). With a matching `If-None-Match` header the answer is `304 Not Modified` with an empty body, see [Conditional reads](#conditional-reads-if-none-match). `HEAD /bookings/:id` answers the same status and headers, with no body.

```sh
curl -i http://127.0.0.1:3000/bookings/$ID
```

## Updating a booking

`PATCH /bookings/:id` takes a JSON object with at least one of `room`, `title`, `start` and `end`. Fields that are left out keep their value. The values are checked like on `POST`, after merging them with the stored booking, so a change of `start` alone or `end` alone must still leave `end` after `start`. To move a booking, send both `start` and `end`.

```sh
curl -X PATCH http://127.0.0.1:3000/bookings/$ID -H 'Content-Type: application/json' \
  -d '{"title":"Reading group (moved)","start":"2027-03-24T20:00:00+09:00","end":"2027-03-24T22:00:00+09:00"}'
```

```json
{
  "booking": {
    "id": "3492cf4f-a6b6-478b-8c36-742988872456",
    "room": "A",
    "title": "Reading group (moved)",
    "start": "2027-03-24T11:00:00.000Z",
    "end": "2027-03-24T13:00:00.000Z",
    "status": "confirmed",
    "createdAt": "2027-01-01T04:32:56.562Z"
  },
  "mail": {
    "from": "meetups@example.com",
    "subject": "[Study meetup] Reading group (moved) on 2027-03-24 is confirmed",
    "text": "Room A, 20:00-22:00 (Asia/Seoul)"
  }
}
```

- The answer is `200` with `{ "booking": ..., "mail": ... }`. `mail` is a new confirmation mail (still not sent) when `room`, `title`, `start` or `end` really changed, because all of them appear in the mail. A change of the room name's case only (`A` to `a`) counts as a change: the stored name changes. When every value is the same as before after trimming, nothing changes and `mail` is `null`.
- A booking may overlap its own previous time, so it can be extended or shifted. Other confirmed bookings in the target room still give `409`; cancelled ones do not. The check runs only when `room`, `start` or `end` changes.
- A failed update changes nothing.
- `404` if the booking does not exist. `409` if it is cancelled (`a cancelled booking cannot be modified`); a cancelled booking cannot be revived. This is checked before the body is validated.
- `400` for a body that is not a JSON object, an empty object, an unknown field (including `id`, `status` and `createdAt`), an empty or blank `room` or `title`, a `room` or `title` with control characters or over 200 characters, or an invalid time. The first problem found is reported. An unreadable body is `400` and one over 10 000 bytes is `413`, before the booking is looked up.
- Unknown fields are ignored by `POST /bookings`, but rejected by `PATCH`.
- The answer has an `ETag` header, and `If-Match` makes the update conditional: see [Conditional updates](#conditional-updates-etag-and-if-match).

## Cancelling a booking

`DELETE /bookings/:id` answers `200` with the booking object, whose `status` is now `cancelled`. Cancelling a booking that is already cancelled is not an error: it answers `200` with the same object. An unknown id gives `404`. The answer has an `ETag` header, and `If-Match` makes the cancel conditional: see [Conditional updates](#conditional-updates-etag-and-if-match).

```sh
curl -X DELETE http://127.0.0.1:3000/bookings/$ID
```

```json
{
  "id": "3492cf4f-a6b6-478b-8c36-742988872456",
  "room": "A",
  "title": "Reading group (moved)",
  "start": "2027-03-24T11:00:00.000Z",
  "end": "2027-03-24T13:00:00.000Z",
  "status": "cancelled",
  "createdAt": "2027-01-01T04:32:56.562Z"
}
```

## Conditional updates (`ETag` and `If-Match`)

Several clients may read the same booking and then change or cancel it. So that a later request does not silently overwrite an earlier change, a booking has an `ETag`, and `PATCH /bookings/:id` and `DELETE /bookings/:id` accept an optional `If-Match` header. `GET /bookings/:id` and `GET /bookings/:id.ics` accept an optional `If-None-Match` header, see [Conditional reads](#conditional-reads-if-none-match) below.

```sh
curl -i http://127.0.0.1:3000/bookings/$ID
# ETag: "3gU2o0zH7mQe5p0X8aTtVw"
curl -X PATCH http://127.0.0.1:3000/bookings/$ID -H 'Content-Type: application/json' \
  -H 'If-Match: "3gU2o0zH7mQe5p0X8aTtVw"' -d '{"title":"Reading group (moved)"}'
```

- **The `ETag`** is a strong validator of the booking as the API shows it. It is the first 16 bytes of the SHA-256 of the booking's JSON (`id`, `room`, `title`, `start`, `end`, `status`, `createdAt` and, when there is one, `seriesId`, always in that order), in base64url and double quotes. Nothing is stored for it: the same booking always has the same `ETag`, also after a restart, and the `DATA_FILE` format is unchanged (`version` `1`). Any change of one of those fields gives another `ETag`, a change of the room name's case only included. An update that changes nothing (every value is the same after trimming) keeps it. A booking that is changed back to the same content has the same `ETag` again. The calendar file of one booking (`GET` and `HEAD /bookings/:id.ics`) has an `ETag` of its own, a hash of its text, which is never the JSON one; see [Calendar download](#calendar-download).
- **Where it is sent**: `GET /bookings/:id` and `HEAD /bookings/:id`, and `GET /bookings/:id.ics` and `HEAD /bookings/:id.ics` (the calendar file's own `ETag`, see [Calendar download](#calendar-download)), also with `304` (see below), the `201` of `POST /bookings`, and the `200` of `PATCH /bookings/:id` and `DELETE /bookings/:id` (the `ETag` of the booking after the change, sent only when the change was saved). The answers keep their other headers (`Cache-Control: no-store` and so on). Error answers have no `ETag`. The `201` of `POST /bookings/recurring`, the lists, `/bookings.csv`, `/bookings.ics`, `/rooms`, `/availability` and the series and prune endpoints do not send one; read an occurrence with `GET /bookings/:id` to get its `ETag`.
- **Retries of `POST`**: a retry with the same `Idempotency-Key` returns the stored first answer, and its `ETag` is the one of that stored answer, not of the booking now. So after the booking was changed, the `ETag` of a retry no longer matches and an `If-Match` with it gives `412`: the client has to read the booking again. The `ETag` of the first `201` and of a retry are equal.
- **`If-Match`** is evaluated on `PATCH /bookings/:id` and `DELETE /bookings/:id` only. Without the header both work exactly as before. With it, the request is carried out only when the condition holds, and otherwise nothing is changed:
  - a list of `ETag`s (`"a"` or `"a", "b"`): the condition holds when one of them is the booking's current `ETag`. The comparison is strong, so a weak tag (`W/"a"`) never matches and gives `412`, like a tag of another booking or a made-up one.
  - `*`: holds for any booking that exists.
  - The header may be sent on several lines; they are one list. Each line is checked on its own, so an empty line (`If-Match:` and `If-Match: "a"`), an empty list item (`"a",` or `, "a"`), anything that is not `*` or an entity-tag (`a`, `"a`, `"a" "b"`), and `*` together with another item (in one line or on two lines) are `400` with `{"error":"If-Match must be * or a list of entity-tags"}`.
  - `If-Match` is ignored on `GET` and `HEAD`, and `If-None-Match` is evaluated only on `GET` and `HEAD` of `/bookings/:id` and `/bookings/:id.ics`; `If-Modified-Since` and the other conditional headers are not evaluated. `If-Match` and `If-None-Match` are ignored by every other endpoint, including `POST /bookings/recurring`, `PATCH` and `DELETE /bookings/series/:seriesId`, `POST /bookings/prune`, the lists and the list exports (`/bookings.csv`, `/bookings.ics`). Series changes still renew the `ETag` of the occurrences they change, so an old `ETag` of an occurrence is refused by `PATCH /bookings/:id` afterwards.
- **Order of the checks**: a malformed `If-Match` is `400` before the body is read; then an unreadable body is `400` and a body over 10 000 bytes is `413`; then the booking is looked up (`404`), the condition is checked (`412`), a cancelled booking is refused (`409`), the body is validated (`400`) and the room is checked for conflicts (`409`). The condition is checked in the same synchronous step as the change, so two requests with the same `ETag` cannot both succeed: the first one changes the booking and the other one gets `412`. The `412` answer is `{"error":"the booking was changed since it was read; read it again and retry"}`.
- **Retrying a `DELETE`**: cancelling a booking changes its `ETag`. If a `DELETE` with `If-Match` worked but its answer was lost, the same request sent again gets `412`, because the `ETag` it carries is no longer the current one. Read the booking (`status` is `cancelled`) or send the `ETag` of the answer, or none. A `DELETE` of a cancelled booking without `If-Match`, or with its current `ETag` or `*`, is still `200`.
- **Failed saves**: a request that fails its condition is never saved. If saving fails after the condition held, the answer is `500` without an `ETag` and the booking is as it was.

## Conditional reads (`If-None-Match`)

`GET /bookings/:id` and `GET /bookings/:id.ics` accept an optional `If-None-Match` header, so a client that already has the booking (or its calendar file) can ask whether it changed. Send the `ETag` of the earlier answer:

```sh
curl -i http://127.0.0.1:3000/bookings/$ID -H 'If-None-Match: "3gU2o0zH7mQe5p0X8aTtVw"'
# HTTP/1.1 304 Not Modified
# ETag: "3gU2o0zH7mQe5p0X8aTtVw"
```

- **Matching** follows RFC 9110 weak comparison: the `W/` prefix is ignored on the tag, so `W/"..."` matches the booking's current strong `ETag` too. A list of tags (`"a", "b"`) matches when one of them does, and `*` matches any booking that exists (a cancelled one too).
- **A match** answers `304 Not Modified` with an empty body: no `Content-Type` header, but the `ETag` (the current one), `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- **No match** (a different or made-up tag, or no header) answers `200` with the booking and its current `ETag`, as before.
- **The header may be sent on several lines**; they are one list, checked with the same strict rules as `If-Match`. An empty line, an empty list item, anything that is not `*` or an entity-tag, and `*` together with another item are `400` with `{"error":"If-None-Match must be * or a list of entity-tags"}`. The syntax is checked before the lookup, so this is `400` even for an unknown id.
- **Order of the checks**: the header syntax (`400`), then the lookup (`404` for an unknown id, with `{"error":"booking not found"}`), then the comparison (`304` or `200`).
- **Only `GET` and `HEAD` of `/bookings/:id` and `/bookings/:id.ics`** evaluate `If-None-Match`. The lists, `/bookings.csv`, `/bookings.ics`, `/rooms`, `/availability` and the other endpoints ignore it and answer as before. `If-Modified-Since` is not supported.
- **`HEAD /bookings/:id`** takes the same path as `GET`: the same `400` for a malformed escape or `If-None-Match`, the same `404`, the same `304` or `200`, and the same headers (`Content-Type: application/json`, `ETag`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`). The body is always empty; on `200` the `Content-Length` is the length of the body a `GET` would send. `HEAD` of `/bookings/:id.ics` answers like its `GET` (see [Calendar download](#calendar-download)), and any other path stays `404`. For the calendar file the tag is the file's own `ETag`; a match gives the same `304` with no body, no `Content-Type` and no `Content-Disposition`.

## Updating a series

`PATCH /bookings/series/:seriesId` changes the `room` and/or the `title` of the confirmed occurrences of one [recurring series](#recurring-bookings) in one request, all or none. It is saved with a single write, so if saving fails nothing is changed and the answer is `500`. `:seriesId` is the `seriesId` of a `POST /bookings/recurring` answer, used exactly as given. Times cannot be changed this way: move one occurrence with `PATCH /bookings/:id`.

```sh
curl -X PATCH http://127.0.0.1:3000/bookings/series/$SERIES_ID -H 'Content-Type: application/json' \
  -d '{"room":"Lab B","title":"Paper club"}'
curl -X PATCH "http://127.0.0.1:3000/bookings/series/$SERIES_ID?from=2027-04-07T00:00:00Z" -d '{"room":"Lab B"}'
```

- **Body**: a JSON object with at least one of `room` and `title`, checked like on `POST` (trimmed, no control characters, at most 200 characters). Any other field, including `start`, `end`, `status` and `seriesId`, an empty object and a body that is not an object is `400` (`unknown field: start`, `at least one of room, title is required`, `request body must be a JSON object`).
- **`from`** (optional query parameter): like `from` of `DELETE /bookings/series/:seriesId`. Only occurrences that **end after `from`** are changed (`end > from`), the same rule as the `from` filter of the list: a running occurrence is changed, one that ends exactly at `from` is kept. To change a series from one occurrence on, pass the `start` of that occurrence. The body and `from` are checked before the series is looked up, so a bad body or `from` is `400` even for an unknown series. Other query parameters are ignored.
- **Cancelled occurrences** cannot be modified (unlike `PATCH /bookings/:id`, which answers `409`), so they are skipped and counted in `alreadyCancelled`. They keep their old `room` and `title`.
- **Answer**: `200` with `seriesId`, the counts, `bookings` and `mail`. `bookings` holds only the occurrences that really changed, in the order of the list (`start`, `end`, creation time, `id`).

```json
{
  "seriesId": "6f1c1e0a-2a47-4b0e-9a54-55f0b7f3d2c1",
  "total": 4,
  "updated": 2,
  "unchanged": 1,
  "alreadyCancelled": 1,
  "kept": 0,
  "bookings": [ { "id": "...", "room": "Lab B", "title": "Paper club", "status": "confirmed", "seriesId": "6f1c1e0a-2a47-4b0e-9a54-55f0b7f3d2c1", "...": "..." } ],
  "mail": { "from": "meetups@example.com", "subject": "[Study meetup] Paper club: 2 sessions from 2027-03-31 to 2027-04-07 confirmed", "text": "Room Lab B (Asia/Seoul)\n1. 2027-03-31 19:00-21:00\n2. 2027-04-07 19:00-21:00" }
}
```

  `total` is the number of occurrences the series has now, and `total` is always `updated` + `unchanged` + `alreadyCancelled` + `kept`. `updated` counts occurrences whose `room` or `title` really changed (a change of letter case only counts, as on `PATCH /bookings/:id`), `unchanged` confirmed ones in range that already had the new values, `alreadyCancelled` cancelled ones (wherever they lie in time, as on `DELETE`) and `kept` confirmed ones left because of `from`. (The `...` only shortens this example.)
- **Mail**: as on `PATCH /bookings/:id`, a real change renews the confirmation mail (still not sent). `mail` is one summary mail made like the one of `POST /bookings/recurring`, for the occurrences that changed, and `null` when `updated` is `0`. Its text says `confirmed`, like the mail of the single `PATCH`.
- **Conflicts**: a changed `room` is checked like on `PATCH /bookings/:id` (rooms compared case-insensitively and ignoring leading and trailing spaces; half-open intervals; only confirmed bookings block a room). The occurrences being changed do not block each other's old place, but **the new room must be free for all of them**: every changed occurrence is checked against the confirmed bookings that are not part of this change (occurrences kept because of `from` included) and against the other occurrences of this change (for example two occurrences that were moved on their own into different rooms at the same time). If any collides, the answer is `409` `the room is already booked at that time` with `conflicts`, and **nothing is changed**, not even the `title`. `conflicts` lists every colliding occurrence as `{ "id", "occurrence", "start", "end" }`: `id` is the booking id of that occurrence of this series, `occurrence` its 1-based position among the occurrences in range, in the order of the list (so it can differ from the position in the whole series when `from` is used or occurrences were cancelled or pruned), and `start` and `end` are UTC ISO times. The ids of other bookings are never shown. A request that changes only `title` needs no conflict check.
- **Nothing to change**: when no occurrence really changes (same values, every occurrence cancelled, or `from` leaves all of them alone), the answer is `200` with `updated` `0`, `bookings` `[]` and `mail` `null`, and nothing is changed or saved (not even expired Idempotency-Key records are dropped). Repeating a request is therefore safe.
- **Unknown series**: `404` with `{"error":"series not found"}`, also for a series that lost all its occurrences to [pruning](#pruning-old-bookings). A booking `id` is not a `seriesId`.
- **Rooms**: the changed occurrences belong to the new room in `GET /rooms` and `GET /availability` straight away. The name `GET /rooms` shows for a room is still that of its earliest-created booking, so an older booking of the new room can decide how it is spelled.
- **Idempotency-Key**: the header is not read here. The stored answers of `POST /bookings/recurring` are not changed: a retry of the original request with the same key still returns the first `201` answer with the old `room` and `title`, and books nothing. Read the current state with `GET /bookings?seriesId=...&includeCancelled=true`.
- **Routing**: `PATCH` and `DELETE` are routed on this path. Other methods, and a trailing slash or an extra segment, give the usual `404` (`not found`).
- **Storage**: the `DATA_FILE` format does not change (version `1`); the occurrences keep their `seriesId` and `createdAt`.

## Cancelling a series

`DELETE /bookings/series/:seriesId` cancels the confirmed occurrences of one [recurring series](#recurring-bookings) in one request, all or none. It is saved with a single write, so if saving fails nothing is cancelled and the answer is `500`. `:seriesId` is the `seriesId` of a `POST /bookings/recurring` answer, used exactly as given.

```sh
curl -X DELETE http://127.0.0.1:3000/bookings/series/$SERIES_ID
curl -X DELETE "http://127.0.0.1:3000/bookings/series/$SERIES_ID?from=2027-04-07T00:00:00Z"
```

- **`from`** (optional): an ISO 8601 time with an offset, checked like `from` of `GET /bookings` (empty, blank, repeated or invalid is `400`; write `+` as `%2B` in a query string). Only occurrences that **end after `from`** are cancelled (`end > from`), the same rule as the `from` filter of the list. An occurrence that is running at `from` (it started before and ends after) is cancelled too, and one that ends exactly at `from` is kept. Without `from`, every confirmed occurrence is cancelled, whether it lies in the past or the future. `from` is checked before the series is looked up, so an invalid `from` is `400` even for an unknown series. Other query parameters are ignored.
- **Answer**: `200` with `seriesId`, the counts and `bookings`, the occurrences cancelled by this request, as booking objects with `status` `cancelled`, in the order of the list (`start`, `end`, creation time, `id`). There is no `mail`, as with `DELETE /bookings/:id`.

```json
{
  "seriesId": "6f1c1e0a-2a47-4b0e-9a54-55f0b7f3d2c1",
  "total": 4,
  "cancelled": 3,
  "alreadyCancelled": 1,
  "kept": 0,
  "bookings": [ { "id": "...", "status": "cancelled", "seriesId": "6f1c1e0a-2a47-4b0e-9a54-55f0b7f3d2c1", "...": "..." } ]
}
```

  `total` is the number of occurrences the series has now, and `total` is always `cancelled` + `alreadyCancelled` + `kept`. `alreadyCancelled` counts occurrences that were cancelled before this request (on their own or by an earlier series cancel), wherever they lie in time. `kept` counts only confirmed occurrences that were left because of `from`. (The `...` only shortens this example.)
- **Nothing to cancel**: when every occurrence is already cancelled, or `from` leaves all confirmed ones alone, the answer is `200` with `cancelled` `0` and `bookings` `[]`, and nothing is changed or saved. Cancelling a series twice is therefore safe.
- **Unknown series**: `404` with `{"error":"series not found"}`. A booking `id` is not a `seriesId`.
- **Routing**: only `DELETE` is routed on this path. Other methods, and a trailing slash or an extra segment, give the usual `404` (`not found`). The path `/bookings/series` with no id is still read as the booking id `series`.
- **Idempotency-Key**: the header is not read here. The stored answers of `POST /bookings/recurring` are not changed: a retry of the original request with the same key still returns the first `201` answer, in which the occurrences are `confirmed`, and books nothing. Read the current state with `GET /bookings?seriesId=...&includeCancelled=true`.

## Pruning old bookings

Bookings are never removed by the server on its own, so cancelled and finished ones pile up in memory and in `DATA_FILE`. `POST /bookings/prune` deletes old ones for good. There is no undo: a pruned booking is gone from the server and from `DATA_FILE`, so look first with `dryRun`.

```sh
curl -X POST http://127.0.0.1:3000/bookings/prune \
  -d '{ "before": "2027-01-01T00:00:00Z", "dryRun": true }'
```

- **Body**: a JSON object with `before` (required), `scope` (optional) and `dryRun` (optional); an unknown field is `400`.
  - `before`: an ISO 8601 time with an offset, checked like `start` and `end`. A booking is a candidate when its `end` is at or before `before` (`end <= before`). This is the opposite of the `from` filter of the list: the candidates are the bookings that `GET /bookings?includeCancelled=true&from=<before>` does not show.
  - `scope`: `"cancelled"` (the default) prunes only cancelled candidates. `"all"` also prunes confirmed bookings that have ended. Any other value is `400` (`scope must be one of: cancelled, all`).
  - `dryRun`: `true` or `false` (default `false`); any other value, a string included, is `400`. With `true` nothing is changed or saved.
- **Minimum age**: `before` must be at least 7 days before the time of the request, otherwise the answer is `400` (`before must be at least 7 days in the past`). So a booking that is running or still to come is never a candidate, cancelled or not. The server side limit is the option `pruneMinAgeMs` of `createStore` (default 7 days, a non-negative integer of milliseconds); the text of the error names the configured value, and with `0` it is `before must not be in the future`. It is not a request parameter.
- **Validation** is the same with and without `dryRun`: a request that would be refused is refused as a preview too. A body that is not a JSON object is `400`, as on the other `POST` endpoints.
- **Idempotency-Key bookings are kept**: a candidate that a live [Idempotency-Key](#idempotency-key) record points at (the booking itself, or any occurrence of a recurring request) is not pruned and is counted in `protected`. So a retry of the original request still gets its first `201` answer, and a file that is loaded after a restart still passes the check that every key record points at existing bookings. The record lives 24 hours; after that the next prune can delete the booking, and the expired record is dropped in the same save. The same key then starts a new request.
- **Answer**: `200` with

```json
{
  "before": "2027-01-01T00:00:00.000Z",
  "scope": "cancelled",
  "dryRun": false,
  "matched": 12,
  "protected": 2,
  "pruned": 10,
  "bookings": [ { "id": "...", "status": "cancelled", "...": "..." } ],
  "bookingsTruncated": false
}
```

  `matched` counts the candidates, `protected` those kept because of an Idempotency-Key record, and `pruned` the others: the bookings that are deleted (with `dryRun: true`, that would be deleted), so `matched` is always `protected` + `pruned`. `bookings` lists the pruned ones as booking objects in the order of the list (`start`, `end`, creation time, `id`), at most 100; `bookingsTruncated` is `true` when there were more. `before` is given in UTC.
- **Nothing to prune**: when `pruned` is `0` (no candidate, or only protected ones), or with `dryRun`, the answer is `200` and nothing is changed or saved, expired Idempotency-Key records included. Otherwise the expired key records are dropped, the bookings are deleted and everything is saved with a single write. If saving fails, nothing is pruned and the answer is `500` `internal error`, as for the other changes. Nothing is written to the log for a normal prune.
- **Effects on other requests**: a pruned booking is `404` on `GET /bookings/:id`, `GET /bookings/:id.ics`, `PATCH` and `DELETE`, and is gone from the lists, the CSV and calendar downloads and `GET /rooms`. A room whose bookings are all pruned is no longer listed, even with `includeCancelled=true`, and the name shown for a room is that of the earliest-created booking that is left. A series that lost some occurrences still lists and cancels the rest (`total` counts what is left, and the sum of `total` still holds); one that lost all of them is `404` `series not found`. With `scope` `all`, the free time that a pruned confirmed booking took shows up as free in `GET /availability`. The conflict check does not change for any time after `before`.
- **Storage**: the format is unchanged (`version` `1`), and a file that was pruned can be read by older code. Only one server process may use the file, as for every change.
- **Routing**: only `POST` is routed on `/bookings/prune`, and the `Idempotency-Key` header is not read (as on `DELETE /bookings/series/:seriesId`). Other methods give the usual `404` (`booking not found` for `GET`, `PATCH` and `DELETE`, because the path is then read as a booking id; `not found` for the rest), and so does a trailing slash or an extra segment.

## Errors

A failed request answers with a status code and a JSON object with an `error` text (only a `409` from `POST /bookings/recurring` has more: `conflicts`, see [Conflicts with existing bookings](#conflicts-with-existing-bookings)):

```json
{"error":"the room is already booked at that time"}
```

| Status | When | Example `error` |
| --- | --- | --- |
| `400` | Invalid input | `invalid request URL`, `title is required`, `request body must be JSON`, `start must be an ISO 8601 time with an offset`, `end must be after start`, `room must not be empty`, `room may be given only once`, `includeCancelled may be given only once`, `unknown field: id`, `at least one of room, title, start, end is required`, `request body must be a JSON object`, `room must not contain control characters`, `title must be at most 200 characters`, `from must not be empty`, `from may be given only once`, `from must be an ISO 8601 time with an offset`, `to must be after from` (same for `to`), `Idempotency-Key must be 1 to 255 visible ASCII characters`, `Idempotency-Key may be given only once`, `If-Match must be * or a list of entity-tags`, `If-None-Match must be * or a list of entity-tags`, `frequency must be one of: daily, weekly, monthly`, `count must be an integer from 1 to 52`, `before is required`, `before must be at least 7 days in the past`, `scope must be one of: cancelled, all`, `dryRun must be true or false`, `occurrence 2 overlaps occurrence 1`, `the start of occurrence 2 does not exist in Europe/Berlin (daylight saving time gap)` |
| `404` | Unknown booking id, path or method | `booking not found`, `not found` |
| `409` | The room is taken, the booking is cancelled, or the Idempotency-Key was already used with a different request | `the room is already booked at that time`, `a cancelled booking cannot be modified`, `Idempotency-Key was already used with a different request.` |
| `412` | `If-Match` does not match the current `ETag` of the booking (`PATCH` and `DELETE /bookings/:id` only, see [Conditional updates](#conditional-updates-etag-and-if-match)) | `the booking was changed since it was read; read it again and retry` |
| `413` | Request body over 10 000 bytes, by its `Content-Length` header or by the bytes actually received | `request body is too large` |
| `500` | Unexpected server error, including a failed save when `DATA_FILE` is set (the details are only in the server log) | `internal error` |

A client that closes the connection while the server is still reading its request body gets no answer (there is nobody to send it to), and nothing is logged or changed: the request is simply dropped before anything is stored. This is not counted as a `500`.
