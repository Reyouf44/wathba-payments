# Payment events receiver

Receives signed events from a payment provider and reports the current state of each payment.
NestJS and PostgreSQL.

- `POST /webhooks/payments` stores one event.
- `GET /payments/{payment_id}` returns the payment's state.

## Run it on a laptop

You need Node.js 22 or later. You do not need Docker or PostgreSQL: both commands below start a
real, temporary PostgreSQL that npm installs, and delete it afterwards.

```sh
npm ci
npm test       # all tests
npm run dev    # the service, on http://localhost:8080
```

With the service running, `./scripts/smoke.sh http://localhost:8080` sends it the task's example event.

To use your own database, set `DATABASE_URL` before either command. The tests write to it.

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. Required. |
| `WEBHOOK_SECRET` | Shared secret for signatures. Required; `npm run dev` and `npm test` default to the task's test secret. |
| `PORT` | Defaults to 8080. |

## How it works

Every event is stored once, under its own id. A payment's state is never stored: it is worked out
from the payment's events each time it is read (`src/payment-state.ts`). So:

- **Duplicates** change nothing. The id is the primary key.
- **Late or out-of-order events** give the same result as events in order.
- **Simultaneous requests** cannot overwrite each other, because nothing is ever updated.
- **A 200 means stored.** If the database fails, the answer is 500 and the provider can send it again.

Decisions the task leaves open:

| Situation | What the service does |
| --- | --- |
| Refund arrives before `payment.paid` | Counts it. A refund proves the payment was paid. |
| Only refunds have arrived | `partially_refunded` with `amount: null`, until an event brings the full amount. |
| Both `failed` and `paid` exist | `paid`. A payment that was paid does not become failed. |
| Unknown event type | 200. Stored, with no effect on the state. |
| Same event id, different content | 200. The first one is kept. |
| Refunds exceed the amount | `refunded`, and `refunded_amount` shows the real total. |

## Deploy to Google Cloud Run

You need the `gcloud` CLI, signed in, and a project with billing enabled.

```sh
PROJECT_ID=my-project ./scripts/deploy.sh
```

It creates a small Cloud SQL database, the secrets and a service account, deploys, and runs the smoke
test. `REGION` defaults to `me-central1`. Cloud SQL costs money while it exists. To remove it:

```sh
gcloud run services delete payment-events --region=me-central1
gcloud sql instances delete payment-events-db
```

## Fallback: deploy to Render

Google Cloud Run is the intended host. `render.yaml` describes the same service on Render, for when a
Google Cloud account is not available. It currently runs there: https://payment-events.onrender.com

1. In the Render dashboard, choose **New > Blueprint** and select this repository.
2. Enter `WEBHOOK_SECRET` when asked, and apply.
3. Run `./scripts/smoke.sh https://<service address>`.

Both are on free plans. The web service sleeps when idle, so the first request after a quiet period is
slow and can time out; a real webhook receiver should use a paid plan. The database expires 30 days
after it is created.
