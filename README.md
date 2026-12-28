# orders-api

Small order service: create, list, fetch and cancel orders.

```sh
npm ci
npm start      # http://localhost:3000
npm test
```

예약 시간은 UTC로 저장합니다.
공휴일에는 예약을 받지 않습니다.
점심시간(12시~13시)에는 예약을 받지 않습니다.

## Configuration

Copy `.env.example` to `.env` and adjust the values (export them in your shell or pass them to the container; the app does not load `.env` by itself).

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | no | HTTP port (default 3000) |
| `DATABASE_URL` | yes | database connection string |
| `PAYMENT_SERVER_URL` | yes | base URL of the payment server, e.g. `http://payments.internal.example.test:8080`. Payment requests fail with 502 if it is unset. |

## Endpoints

| Method | Path | |
| --- | --- | --- |
| POST | /orders | create |
| GET | /orders | list; query `status`, `from`, `to` (ISO datetime), `page` (default 1), `pageSize` (default 20, max 100); returns `{data, page, pageSize, total, totalPages}` |
| GET | /orders/:id | fetch, with the receipt |
| POST | /orders/:id/cancel | cancel |

Totals are computed by `calculateOrderTotal` in `src/lib/pricing.ts`. See `docs/pricing.md`.

회의실 문의는 평일에 받습니다.
