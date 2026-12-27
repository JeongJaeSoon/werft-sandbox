# Study meetup booking

A small HTTP API to book rooms for study meetups. Bookings are saved to a JSON file (`DATA_FILE`, default `data/bookings.json`) and survive a restart. Weekly recurring bookings are supported.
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
| `DELETE` | `/bookings/:id` | Cancels a booking. For a recurring booking this cancels the whole series. |
| `DELETE` | `/bookings/:id/occurrences/:index` | Cancels one occurrence (0-based) of a recurring booking and keeps the others. `404` for a non-recurring booking or an unknown index. |

```sh
curl -X POST http://127.0.0.1:3000/bookings \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T19:00:00+09:00","end":"2027-03-24T21:00:00+09:00"}'
```

Times need an explicit offset.

### Weekly recurrence

Add `"recurrence":{"frequency":"weekly","count":4}` to repeat the booking every 7 days, `count` times in total (2 to 52, the first occurrence included).
`start` and `end` describe the first occurrence. `GET /bookings` and the create response list `occurrences` with `index`, `start`, `end` and `status`.

How it works: only the rule and the list of cancelled occurrence indexes (`exceptions`) are stored; occurrences are expanded when needed.
Every occurrence of every confirmed booking in the room is checked for overlap, so a new booking (single or recurring) gets `409` if any of its occurrences collides with a confirmed one.
A cancelled occurrence frees only that week. Occurrences are exactly 7 × 24 hours apart, so in a time zone with daylight saving the local time can shift by an hour.

```sh
curl -X POST http://127.0.0.1:3000/bookings \
  -d '{"room":"A","title":"Reading group","start":"2027-03-24T14:00:00+09:00","end":"2027-03-24T15:00:00+09:00","recurrence":{"frequency":"weekly","count":4}}'
curl -X DELETE http://127.0.0.1:3000/bookings/<id>/occurrences/1   # only the second week
``` A booking may start exactly when another one in the same room ends.

## Test

```sh
npm test            # unit and API tests
npm run test:soak   # about two minutes of repeated booking and cancelling
```
