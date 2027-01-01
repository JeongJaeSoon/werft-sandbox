# AGENTS.md

Guidance for people and coding agents working in this repository.

## Project

A small HTTP API for booking rooms for study meetups. Bookings are kept in memory and are lost on restart, unless `DATA_FILE` is set, which saves them to a JSON file. The server listens on 127.0.0.1 only and has no authentication. Node 22.9 or newer is required (CI runs on Node 22 and 24); there are no dependencies to install.

See [README.md](README.md) for an overview and [docs/booking.md](docs/booking.md) for the API reference.

## Layout

| Path | Purpose |
| --- | --- |
| `src/main.js` | Entry point. Reads `PORT`, `MAIL_FROM`, `TIMEZONE` and `DATA_FILE` and starts the server. |
| `src/csv.js` | CSV export for `GET /bookings.csv`: column order, quoting and formula neutralising. |
| `src/ics.js` | iCalendar export for `GET /bookings.ics` and `GET /bookings/:id.ics`: UTC times, TEXT escaping and 75-octet line folding. |
| `src/availability.js` | Free slots for `GET /availability`: the gaps between confirmed bookings of one room inside `[from, to)`. Pure function, no store access. |
| `src/server.js` | HTTP routing, request parsing, startup resolution of `MAIL_FROM` and `TIMEZONE`. |
| `src/store.js` | Booking store, Idempotency-Key records, input validation, validation of a loaded data file and `BookingError`. |
| `src/storage.js` | `DATA_FILE` handling: startup path checks, loading and the atomic synchronous save. |
| `src/overlap.js` | Interval overlap check. Intervals are half-open `[start, end)`. |
| `src/text.js` | Control-character helpers shared by validation, mail and startup checks. |
| `src/mail.js` | Builds the confirmation mail (nothing is actually sent). |
| `test/` | Unit and API tests (`node --test`). |
| `soak/` | Long-running repeated booking and cancelling test. |
| `docs/booking.md` | API behaviour reference. |
| `tools/config-reader/` | Standalone script with its own `package.json`. CI runs `npm ci && npm test` there. |

## Commands

```sh
npm start           # starts the server (reads .env if present)
npm test            # unit and API tests
npm run test:soak   # about two minutes of repeated booking and cancelling
SOAK_PERSIST=1 npm run test:soak   # same, with a DATA_FILE and server restarts
```

Run `npm test` before every pull request. Run `npm run test:soak` (and with `SOAK_PERSIST=1`) as well when a change touches `src/`. A documentation-only change may skip it; say so in the pull request.

## Behaviour rules

Keep code, tests and `docs/booking.md` in step: when behaviour changes, update all three.

- **Room names** are compared case-insensitively and ignoring leading and trailing spaces, so `A`, `a` and ` a ` are the same room. This applies to conflict checks on `POST /bookings` and `PATCH /bookings/:id` and to the `room` filter on `GET /bookings` and `GET /bookings.csv`. A booking keeps the name as it was last written (trimmed), when it was created or updated. Use the `roomKey` helper in `src/store.js` for every room comparison.
- **Overlap** is half-open: a booking may start exactly when another one in the same room ends. Only `confirmed` bookings block a room; cancelled ones do not. When a booking is updated it is not compared with itself, so it may overlap its own previous time.
- **Times** (`start`, `end`) must be ISO 8601 with an explicit offset (`Z`, `+hh:mm` or `-hh:mm`). The date and time must exist: month 1-12, a day that is in that month (leap years respected, so `2028-02-29` is valid and `2027-02-29` is not), hour 0-23, minute and second 0-59, offset hours 0-23 and offset minutes 0-59. Seconds are optional and may have a fraction. `24:00`, `2027-02-30` and `+24:00` are rejected with `400`. `end` must be after `start`.
- **Availability**: `GET /availability` needs `room`, `from` and `to`. Its slots are the gaps between `store.list({ room, from, to })` results (confirmed, same room key, overlapping `[from, to)`), so cancelled bookings and other rooms never count; `includeCancelled` is not supported. Slots are half-open, sorted and never empty. A room with no bookings gives one slot for the whole range. Keep the `from`/`to` rules shared through `parseRange` in `src/server.js`.
- **Rooms**: `GET /rooms` answers `{ "rooms": [...] }`, one entry per room key (`roomKey`) with `room`, `confirmed` and `cancelled` counts, sorted by the lower-case key in code unit order. `store.rooms()` does the grouping. The shown name is the `room` of the earliest-created booking of the key (`createdAt`, then `id`), cancelled ones included, so it does not depend on `includeCancelled`. Without `includeCancelled` only rooms with a confirmed booking are listed; `includeCancelled=true` (exactly `true`) adds cancelled-only rooms. Counts are always both given. No bookings gives `{ "rooms": [] }`. Other query parameters are ignored, and other methods or sub-paths give `404`.
- **Listing**: `GET /bookings` returns only `confirmed` bookings. `includeCancelled=true` (exactly `true`) adds cancelled ones. `room=<name>` filters by room; an empty or blank `room`, or `room` given more than once, is `400`; a room with no bookings gives `200` and `[]`.
- **Time range and order**: `from` and `to` (both optional, each alone is fine) are ISO 8601 times with an offset, parsed by `parseTime` from `src/store.js` like `start` and `end`. They keep bookings that overlap the half-open range `[from, to)`: `end > from` and `start < to`, so touching an edge does not count. Empty, blank, repeated, invalid, or `to <= from` is `400`, also on `/bookings.csv` (JSON body). The filters combine with `room` and `includeCancelled`. In a query string the offset `+` must be written `%2B`. `store.list` always sorts by `start`, then `end`, then `createdAt`, then `id`, so do not rely on creation order.
- **CSV export**: `GET /bookings.csv` lists the same bookings as `GET /bookings` and must stay in step with it: both use `parseListQuery` in `src/server.js`, so `includeCancelled`, `room`, `from` and `to` are checked the same way, and rows are in the same order, and an invalid query is a JSON `400`. Columns are `id,room,title,start,end,status,createdAt`, times are ISO 8601 in UTC, lines end with CRLF, and no bookings gives the header only. Every field goes through `escapeField` in `src/csv.js`, which quotes special characters and prefixes a leading `=`, `+`, `-`, `@`, tab or carriage return with `'` against spreadsheet formula injection. The response has a fixed `Content-Disposition` file name (never built from user input), `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, and no byte order mark.
- **iCalendar export**: `GET /bookings.ics` lists the same bookings, in the same order, as `GET /bookings` and `GET /bookings.csv`, and uses `parseListQuery` the same way (an invalid query is a JSON `400`). `GET /bookings/:id.ics` returns one booking, cancelled ones included, and an unknown id is a JSON `404`. Each VEVENT has `UID:<id>@study-meetup-booking.invalid`, `DTSTAMP` equal to `createdAt`, and no `SEQUENCE`, because the stored record has no update time or revision (changing it would change the `DATA_FILE` format). Times are UTC with a `Z` suffix and ignore `TIMEZONE`. `STATUS` is `CONFIRMED` or `CANCELLED`. `SUMMARY` (title) and `LOCATION` (room) are escaped per RFC 5545 (`\`, `\;`, `\,`) after control characters become spaces, and every content line is folded at 75 octets with CRLF and one space, never inside a UTF-8 character. Headers are `text/calendar; charset=utf-8`, `attachment` with the fixed names `bookings.ics` and `booking.ics`, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. `ics.js` must not read `TIMEZONE` or `MAIL_FROM`. `GET /bookings/:id.ics` must stay ahead of the generic `/bookings/:id` match in `src/server.js`.
- **Reading one booking**: `GET /bookings/:id` returns the booking object itself with `200`. A cancelled booking is returned too, with `status: "cancelled"`; only `GET /bookings` hides cancelled ones. An unknown id is `404` with `{"error":"booking not found"}`.
- **Updating**: `PATCH /bookings/:id` accepts `room`, `title`, `start` and `end`. Values are merged with the stored booking and then validated like on `POST`, including `end` after `start`, so a single-field change is checked too. Everything is checked before the stored booking is replaced; `store.update` must stay synchronous (no `await` between the checks and the write). A cancelled booking is `409`, an unknown id is `404`, an unknown field, an empty object or a body that is not an object is `400` (`POST` still ignores unknown fields). The answer is `{ booking, mail }`: `mail` is a new confirmation mail when any of the four fields really changed (a case-only change of `room` counts), and `null` when nothing changed.
- **Text fields**: `room` and `title` (`POST` and `PATCH`, through `parseText` in `src/store.js`) are refused with `400` when they contain an ASCII control character (`0x00`-`0x1F`, `0x7F`; checked before trimming, so a trailing line break is refused too) or are longer than 200 characters after trimming (`MAX_TEXT_LENGTH`). They end up in the mail subject and body, so `src/mail.js` also runs them through `stripControlChars` (each run of control characters becomes one space) as a second line of defence; keep both.
- **Idempotency-Key** is an optional header of `POST /bookings` only. Its value is 1 to 255 visible ASCII characters (`0x21`-`0x7E`) after optional spaces and tabs are removed; an empty, longer, non-ASCII or control-character value, or a repeated header, is `400`. A key is remembered only after its first `201` is saved (`store.createOnce` in `src/store.js`, which checks the key before `assertNoConflict`). The same key with the same request (trimmed `room` and `title`, which are compared case-sensitively, and `start`/`end`; unknown fields do not count) returns the stored first answer, with no new booking and no second mail. The same key with a different request is `409` `Idempotency-Key was already used with a different request.`. After `PATCH` or `DELETE` the stored answer is returned unchanged. Records live 24 hours (`idempotencyTtlMs`) and at most 1,000 are kept (`maxIdempotencyKeys`; the oldest is dropped and logged). Expired and excess records are removed on the next saved change. `createStore` takes `now`, `idempotencyTtlMs` and `maxIdempotencyKeys` so tests can control them. `test/idempotency.test.js` covers these rules.
- **Configuration** is resolved once when the server starts, not per request:
  - `TIMEZONE` (default `Asia/Seoul`) and `MAIL_FROM` (default `meetups@example.com`): an empty or whitespace-only value means the default, and surrounding spaces are trimmed.
  - A non-empty `MAIL_FROM` must look like `name@domain` (no spaces, control characters, `<`, `>` or second `@`); otherwise the server stops at startup (`resolveFrom` in `src/server.js`).
  - An invalid `TIMEZONE` stops the server at startup with an error, so a bad setting never fails in the middle of a `POST` after the booking was stored.
- **HTTP contract**: any other path or method is `404` `not found`; do not add `405` (it is documented as `404`). A request target that `new URL` cannot parse is `400` `invalid request URL`. Every JSON answer carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` (`JSON_HEADERS`). A `Content-Length` over 10 000 bytes is refused with `413` before the body is read; the streaming check in `readJson` stays as well.
- **Shutdown**: `src/main.js` handles `SIGTERM` and `SIGINT` by closing the server, waiting for running requests (at most 5 seconds) and exiting `0`; a second signal or the timeout exits `1`.
- **Persistence**: `DATA_FILE` (unset, empty or whitespace-only means memory only, and that path must stay unchanged) is read once in `src/main.js` and passed to `createStore({ dataFile })`. Startup refuses a missing or unwritable directory, a non-regular path, a `DATA_FILE` that is itself a symbolic link (also a broken one; checked with `lstat`, never followed), and a file that is 0 bytes, not valid JSON, not `{ version: 1, bookings: [...] }`, has an invalid or duplicate record, or holds overlapping confirmed bookings; it never repairs or overwrites such a file. Every change in `store.create` and `store.createOnce`, `store.update` and `store.cancel` is saved synchronously (temporary file in the same directory, `fsync`, `rename`), bookings and Idempotency-Key records together, before it returns; if saving throws, the in-memory change is undone and the error is rethrown, so the API answers `500 internal error` with the details only in the log. Keep the change, save and undo free of `await`. There is no lock file: document and keep the one-process-per-file limit. Loaded records must be exactly what `POST` and `PATCH` could have produced.
- **Errors** are `BookingError` with an HTTP status (`400`, `404`, `409`, `413`). Anything else, including a failed save (`StorageError`), is logged and returned as `500 internal error`.

## Conventions

- Plain ES modules, no runtime dependencies. Do not add one without a good reason.
- Add or update tests in `test/` for every behaviour change, including rejection cases.
- This is a public repository: pull request titles and bodies, commit messages, code, comments and documentation are written in English, and must not contain personal names or internal conversations.
- Make changes on a new branch and open a pull request; do not push to `main`.
- Do not commit secrets. `.env` is for local use; `.env.example` shows the variables.
