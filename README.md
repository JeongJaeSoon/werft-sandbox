# orders-api

Small order service: create, list, fetch and cancel orders.

## Configuration

Copy `.env.example` to `.env` and adjust the values.

| Variable | Description |
| --- | --- |
| `PORT` | HTTP port (default `3000`) |
| `DATABASE_URL` | Database connection string |
| `PAYMENT_URL` | Base URL of the payment server, e.g. `http://payments.internal.example.test:8080` (required for `POST /payments/:id`) |

```sh
npm ci
npm start      # http://localhost:3000
npm test
```

## Endpoints

| Method | Path | |
| --- | --- | --- |
| POST | /orders | create |
| GET | /orders | list (filters: `status`, `customerId`, `from`, `to`; paging: `page`, `pageSize`) |
| GET | /orders/:id | fetch, with the receipt |
| POST | /orders/:id/cancel | cancel |

Totals are computed by `calculateOrderTotal` in `src/lib/pricing.ts`. See `docs/pricing.md`.
