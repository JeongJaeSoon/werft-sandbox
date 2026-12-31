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
| `GET` | `/bookings` | Lists active (`confirmed`) bookings. Cancelled bookings are left out unless the query is `?includeCancelled=true`. Add `?room=<name>` to list one room only (see below). |
| `DELETE` | `/bookings/:id` | Cancels a booking. |

```sh
curl -X POST http://127.0.0.1:3000/bookings \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T19:00:00+09:00","end":"2027-03-24T21:00:00+09:00"}'
```

Room names are compared case-insensitively and without surrounding spaces, so `A`, `a` and ` a ` are the same room: booking `a` while `A` is taken at that time gives `409`. A booking keeps the room name as it was written when it was created.

`GET /bookings?room=A` lists only that room's bookings, matching the name the same way (`room=a` finds the same bookings). It combines with `includeCancelled=true`. An empty or blank `room`, or `room` given more than once, is a `400`. A room with no bookings gives `200` and `[]`.

Times need an explicit offset (`Z` or `+hh:mm` / `-hh:mm`). The date and time must exist: month 1-12, a day that is in that month (`2028-02-29` is fine, `2027-02-29` is not), hour 0-23, minute and second 0-59, and an offset with hours 0-23 and minutes 0-59. Seconds are optional and may have a fraction. `24:00`, `2027-02-30` and `+24:00` are rejected with `400` (`start`/`end` must be an ISO 8601 time with an offset). A booking may start exactly when another one in the same room ends.

## Test

```sh
npm test            # unit and API tests
npm run test:soak   # about two minutes of repeated booking and cancelling
```
