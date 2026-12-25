# orders-api

Small order service: create, list, fetch and cancel orders.

```sh
npm ci
npm start      # http://localhost:3000
npm test
```

로컬에서 실행하려면 `npm ci && npm start`를 실행한 뒤 http://localhost:3000 에 접속합니다.

## Endpoints

| Method | Path | |
| --- | --- | --- |
| POST | /orders | create |
| GET | /orders | list |
| GET | /orders/:id | fetch, with the receipt |
| POST | /orders/:id/cancel | cancel |

Totals are computed by `calc2` in `src/lib/pricing.ts`. See `docs/pricing.md`.
