# Notes

## What was checked, and how

- **Automated tests** run over HTTP against a real PostgreSQL, not a mock (`npm test`, 44 tests):
  - the task's example signature, raw-byte signing, and every way a signature can be wrong;
  - each kind of invalid event;
  - created, paid, refunded and refunded again, in all 24 arrival orders, with every event sent twice;
  - ten refunds at once, three copies of each;
  - a database failure followed by the provider's retry;
  - several instances starting together.
- **The compiled service**, with production dependencies only, passed `scripts/smoke.sh` on a laptop.
- **The deployed service** on Render passed `scripts/smoke.sh` and 13 more checks over HTTPS: paid, failed,
  partial and full refunds, a duplicate, reverse order, 20 simultaneous requests and invalid requests.
- **Not checked:** `scripts/deploy.sh` has never been run, because there was no Google Cloud account to run it.

## One thing the AI agent got wrong

It used `String.isWellFormed()` to reject text PostgreSQL cannot store faithfully, but had set the
TypeScript library to ES2022, which does not include it. The type check and the first test run both
failed. The fix was to set `lib` to ES2024, which Node 22 supports.

## What was left out, and why

- **Asking the provider for the truth.** An event that never arrives cannot be noticed from here. A real
  integration would compare against the provider's API, which this task does not have.
- **Refunds in another currency.** They are added as they are; the task describes one currency.
- **Rejecting old events.** A late retry is legitimate, and replaying an event changes nothing.
- **Authentication on `GET`.** The task does not ask for it. A real service would need it.
- **A stored payment summary.** Working the state out on read is simpler and cannot drift. A payment has
  few events, and they are indexed.
- **A migration tool.** There is one table, created at startup.

## How it is deployed

**It runs on Render, not on Cloud Run as the task asks:** https://payment-events.onrender.com

Google requires customers with a Saudi billing address to buy through its reseller, CNTXT, which now opens
new accounts manually. I requested an account and had no reply in time. `render.yaml` builds the same
`Dockerfile` and creates the PostgreSQL database.

- **Region:** Frankfurt, for both the service and the database, so queries stay local.
- **Limit:** it is on the free plan, which sleeps when idle. The first request after a quiet period is slow
  and can time out. A real webhook receiver should not run this way.

For Cloud Run, `scripts/deploy.sh` is written to build with Cloud Build and use Cloud SQL and Secret Manager.
Its region is `me-central1` (Doha), close to customers in Saudi Arabia. `me-central2` (Dammam) would keep
the data in the Kingdom, but access to it is restricted.

## AI tools used

Claude Code with Claude Opus 5.6.
