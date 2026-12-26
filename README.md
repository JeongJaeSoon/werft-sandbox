# orders-api

Small order service: create, list, fetch and cancel orders.

```sh
npm ci
npm start      # http://localhost:3000
npm test
```

## Endpoints

| Method | Path | |
| --- | --- | --- |
| POST | /orders | create |
| GET | /orders | list; query `status`, `from`, `to` (ISO datetime), `page` (default 1), `pageSize` (default 20, max 100); returns `{data, page, pageSize, total, totalPages}` |
| GET | /orders/:id | fetch, with the receipt |
| POST | /orders/:id/cancel | cancel |

Totals are computed by `calculateOrderTotal` in `src/lib/pricing.ts`. See `docs/pricing.md`.
