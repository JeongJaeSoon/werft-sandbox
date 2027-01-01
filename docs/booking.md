# Study meetup booking

A small HTTP API to book rooms for study meetups. Bookings are kept in memory and are lost on restart.
Requires Node 22.9 or newer; there are no dependencies to install.

## Run

```sh
cp .env.example .env
npm start
```

The server listens on 127.0.0.1 only and has no authentication.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `3000` | |
| `TIMEZONE` | `Asia/Seoul` | IANA time zone used in the confirmation mail. Empty or whitespace-only means the default. An invalid name stops the server at startup with an error. |
| `MAIL_FROM` | `meetups@example.com` | Sender of the confirmation mail. Empty or whitespace-only means the default. |

## API

| Method | Path | Result |
| --- | --- | --- |
| `POST` | `/bookings` | Creates a booking and returns it with the confirmation mail (no mail is sent). `409` if the room is taken. |
| `GET` | `/bookings` | Lists active (`confirmed`) bookings. Cancelled bookings are left out unless the query is `?includeCancelled=true`. Add `?room=<name>` to list one room only and `?from=...&to=...` to list a time range (see below). Sorted by start time. |
| `GET` | `/bookings.csv` | Downloads the same list as a CSV file, with the same query parameters and order (see below). |
| `GET` | `/bookings/:id` | Returns one booking, cancelled ones included (see below). `404` if the id is unknown. |
| `PATCH` | `/bookings/:id` | Changes `room`, `title`, `start` and/or `end` of a confirmed booking (see below). |
| `DELETE` | `/bookings/:id` | Cancels a booking. |

```sh
curl -X POST http://127.0.0.1:3000/bookings \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T19:00:00+09:00","end":"2027-03-24T21:00:00+09:00"}'
```

Room names are compared case-insensitively and without surrounding spaces, so `A`, `a` and ` a ` are the same room: booking `a` while `A` is taken at that time gives `409`. A booking keeps the room name as it was last written, when it was created or updated.

`GET /bookings?room=A` lists only that room's bookings, matching the name the same way (`room=a` finds the same bookings). It combines with `includeCancelled=true`. An empty or blank `room`, or `room` given more than once, is a `400`. A room with no bookings gives `200` and `[]`.

### Time range and order

`GET /bookings` and `GET /bookings.csv` accept `from` and `to`, ISO 8601 times with an explicit offset, checked like `start` and `end` (same rules as `POST`: the date and time must exist, `24:00` is rejected). They select the bookings that overlap the half-open range `[from, to)`, so a booking that only partly falls inside the range is included. Both are optional and may be used alone: `from` alone means "ends after `from`", `to` alone means "starts before `to`". Without either, nothing is filtered by time.

- A booking ending exactly at `from`, or starting exactly at `to`, is not included (half-open, like the conflict check).
- The range combines with `room` and `includeCancelled`; all filters must match.
- `from` or `to` that is empty, blank, given more than once, not a valid time, or not followed by a later `to` (`to` must be after `from`; equal values are rejected too) is a `400`. On `/bookings.csv` this is a JSON `400`, not a CSV.
- Times are compared as instants, so `+09:00` and `Z` can be mixed. `TIMEZONE` does not apply.
- In a query string a literal `+` is read as a space, so write the offset as `%2B` (`+09:00` becomes `%2B09:00`) or use `Z`.
- The list is always sorted by `start`, then `end`, then creation time, then `id`, with or without a range.

```sh
# Bookings that overlap 2027-03-24 in Seoul time (a booking that spans midnight is included)
curl "http://127.0.0.1:3000/bookings?from=2027-03-24T00:00:00%2B09:00&to=2027-03-25T00:00:00%2B09:00"
```

### CSV download

`GET /bookings.csv` returns the same bookings as `GET /bookings`, as a CSV file. It takes the same query parameters and checks them the same way: cancelled bookings are left out unless `includeCancelled=true`, `room=<name>` filters by room (case-insensitive, surrounding spaces ignored) and `from`/`to` filter by time range. An invalid `room`, `from` or `to` is a `400` with a JSON error body, not a CSV.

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

### Reading one booking

`GET /bookings/:id` answers `200` with the booking object itself (not wrapped in `{ booking, mail }`). A cancelled booking is returned too, with `status` set to `cancelled`; unlike the list, it is not hidden. An unknown id gives `404` with `{"error":"booking not found"}`.

```sh
curl http://127.0.0.1:3000/bookings/<id>
```

### Updating a booking

`PATCH /bookings/:id` takes a JSON object with at least one of `room`, `title`, `start` and `end`. Fields that are left out keep their value. The values are checked like on `POST`, after merging them with the stored booking, so a change of `start` alone or `end` alone must still leave `end` after `start`. To move a booking, send both `start` and `end`.

```sh
curl -X PATCH http://127.0.0.1:3000/bookings/<id> -d '{"title":"Reading group (moved)","start":"2027-03-24T20:00:00+09:00","end":"2027-03-24T22:00:00+09:00"}'
```

- The answer is `200` with `{ "booking": ..., "mail": ... }`. `mail` is a new confirmation mail (still not sent) when `room`, `title`, `start` or `end` really changed, because all of them appear in the mail. A change of the room name's case only (`A` to `a`) counts as a change: the stored name changes. When every value is the same as before after trimming, nothing changes and `mail` is `null`.
- A booking may overlap its own previous time, so it can be extended or shifted. Other confirmed bookings in the target room still give `409`; cancelled ones do not. The check runs only when `room`, `start` or `end` changes.
- A failed update changes nothing.
- `404` if the booking does not exist. `409` if it is cancelled (`a cancelled booking cannot be modified`); a cancelled booking cannot be revived.
- `400` for a body that is not a JSON object, an empty object, an unknown field (including `id`, `status` and `createdAt`), an empty or blank `room` or `title`, or an invalid time. The first problem found is reported. An unreadable body is `400` and one over 10 000 bytes is `413`, before the booking is looked up.
- Unknown fields are ignored by `POST /bookings`, but rejected by `PATCH`.

Times need an explicit offset (`Z` or `+hh:mm` / `-hh:mm`). The date and time must exist: month 1-12, a day that is in that month (`2028-02-29` is fine, `2027-02-29` is not), hour 0-23, minute and second 0-59, and an offset with hours 0-23 and minutes 0-59. Seconds are optional and may have a fraction. `24:00`, `2027-02-30` and `+24:00` are rejected with `400` (`start`/`end` must be an ISO 8601 time with an offset). A booking may start exactly when another one in the same room ends.

## Test

```sh
npm test            # unit and API tests
npm run test:soak   # about two minutes of repeated booking and cancelling
```
