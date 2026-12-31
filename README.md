# werft-sandbox

A small HTTP API for booking rooms for study meetups, also used as a sandbox repository for testing GitHub integration (clone, approved push, pull requests).

Bookings are kept in memory and are lost on restart. The server listens on 127.0.0.1 only and has no authentication.

## Requirements

Node.js 22.9 or newer. There are no dependencies to install.

## Run

```sh
cp .env.example .env
npm start
```

Settings (`PORT`, `TIMEZONE`, `MAIL_FROM`) are described in [docs/booking.md](docs/booking.md#configuration).

## Test

```sh
npm test            # unit and API tests
npm run test:soak   # about two minutes of repeated booking and cancelling
```

## Documentation

- [docs/booking.md](docs/booking.md): API reference (endpoints including creating, listing, updating and cancelling bookings, validation rules, configuration).
- [AGENTS.md](AGENTS.md): layout, commands, behaviour rules and conventions for contributors and coding agents.
