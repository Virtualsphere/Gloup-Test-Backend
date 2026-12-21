# Backend hardening plan (P0-2, P0-3, P0-4, P1-1, P1-2, P1-4 to P1-7)

Scope: the items picked from `backend-1m-user-readiness.md`. Work happens on branch
`feat/scale-hardening` of `Gloup-Test-Backend`. **Nothing is merged to `uat` until you say so**, because a push to
`uat` auto-deploys to the UAT server.

## Rules (the "do not break the app" contract)

1. No route, request field, response key/shape, status code or header name changes.
2. Every behaviour change is internal. New columns/tables are additive and idempotent.
3. Every new mechanism has an off-switch env var whose default keeps today's behaviour where the change is
   about infrastructure (read replica, queue, user cache TTL, cron role).
4. Correctness fixes (money, slots, cache leak, payment verification) are on by default: they only reject
   requests the app never legitimately sends.
5. Every fix ships with a test that fails on the old code. Tests run against a throwaway MySQL 8 and Redis
   (never a real database; the helper refuses to run unless the DB is local and its name contains "test").

## Extra defects found while reading the code (fixed in this plan)

These sit inside the items you listed, so they are in scope:

| # | Defect | Where | Impact |
|---|---|---|---|
| X1 | **Payment signature is never verified** on the app's success callbacks. | `paymentsuccessV2`, `paymentsucssess` | Any user can mark their own pending order paid with a fake payment id. |
| X2 | **Wallet top-up credits any amount without verifying a payment.** | `addwallet` (`appmiddleware.js:2083`) | Free wallet money. |
| X3 | The app callback and the webhook finish a booking differently. Only the webhook (and v1) credit the store wallet and bump `paid_booking_count` / `total_booking_count`. | `paymentsuccessV2` vs `webhookController` | Partner wallets and the first-booking welcome offer / tier pricing depend on which one arrives first. |
| X4 | Admin payout writes the new store balance **before** checking it is non-negative. | `adminappmiddleware.js:2735` | Negative store wallet is saved, then an error is returned. |
| X5 | `expirePendingAppointments` deletes **all** `UsedCoupons` rows of a user for that coupon, including real earlier uses. | `userDbController.js` ~2160 | A used coupon becomes reusable. |
| X6 | The expiry job selects ids, then updates by time window, so a payment that lands in between can be cancelled. | same | A paid booking can be cancelled. |

## Design per item

### P0-2 Wallet (atomic money)
- New `src/core/services/walletService.js`: `creditUserWallet`, `debitUserWallet` (guarded `UPDATE ... WHERE wallet >= :amt`,
  checks affected rows), `debitUpToUserWallet` (row lock, used by the partial-wallet path), `creditStoreWallet`,
  `debitStoreWallet` (guarded, fixes X4). All accept an optional transaction and write the ledger row in the same
  transaction. No `parseInt`; amounts are `DECIMAL(19,4)` safe (integer paise arithmetic in JS).
- Replaces every read-modify-write: legacy `createorder`, admin refund credit, admin payouts, invite credit,
  top-up. `User` cache is invalidated on every change.
- X2: top-up verifies the Razorpay signature, fetches the payment from Razorpay to read the **trusted** amount
  (ignores the client `amount`), and is idempotent on `razorpay_payment_id` via a unique-keyed `wallet_topups` table.

### P0-3 Slots and coupons (no overbooking)
- `createOrderV2`: inside the transaction, lock the `Slots` row (`SELECT ... FOR UPDATE`), re-count occupancy,
  then insert. The unlocked pre-checks stay as cheap fast-fail.
- Coupon: lock the user row, count real uses **plus** this user's other pending (unexpired) orders with the same
  coupon, then insert. Closes the "create five pending orders, pay all five" hole.
- X5/X6 fixed in the expiry job: id-based conditional update; the coupon row is only removed when no successful
  booking still owns it.

### P0-4 Cache leak
- The shared list caches never contain per-user data: SQL runs with no user id; `isFavorite` is overlaid per
  request with one `IN (...)` query on the returned store ids.
- `cacheAside` helper: fail-open if Redis is down, single-flight on a cold key (no stampede), TTL jitter, no caching
  for free-text search keys (unbounded cardinality).

### P1-1 Indexes
- One additive migration using the existing `addIndexIfMissing` helper. Prefix index on `UserSession.token(64)`
  (no query change). Online DDL (`ALGORITHM=INPLACE, LOCK=NONE`). A test asserts `EXPLAIN` uses each index.

### P1-2 Auth read and heartbeat writes
- `userCache`: `user:auth:v1:{id}` in Redis, TTL 20s, invalidated by Sequelize hooks on `User` writes plus the explicit
  increment sites. `USER_CACHE_TTL_SECONDS=0` turns it off. Wallet-sensitive code never reads the cached value.
- Heartbeat: `presence` already lives in Redis; the MySQL session row is written at most once per 90s per user
  (`SET NX EX` gate), and by primary key, so the 5-minute session gap semantics are unchanged.

### P1-4 Database connections and replica
- Pool size, timeouts, port and `group_concat_max_len` are env driven (defaults = today).
- `readConnection` + `runRead()` for opt-in read-only list queries; falls back to the primary if the replica is
  unreachable; unset `DB_READ_HOST` means "same connection".
- Graceful shutdown closes pools. Managed MySQL, backups/PITR and ProxySQL are infrastructure (runbook below).

### P1-5 Nearby queries
- Already prefiltered by a bounding box. Added: `group_concat_max_len` (no more truncated service lists), `limit`
  cap, replica routing, single-flight caching, no search-key caching.
- `store_summary` precompute table is **deferred** (needs a refresh job and a backfill; it is the next phase once the
  replica and indexes are measured).

### P1-6 Queues
- BullMQ on the existing Redis. `QUEUE_MODE=inline` (default) runs jobs exactly as today; `QUEUE_MODE=queue` enqueues
  and a separate `worker.js` process consumes them. Enqueue failure falls back to inline.
- Jobs: `booking.confirmed` (push + WhatsApp, already deduped per appointment so retries are safe) and
  `partner.invoice` (daily invoice: one job per partner, Puppeteer concurrency 1).
- Cron safety for scale-out: every cron body is wrapped in a Redis leader lock; `RUN_CRON=false` disables cron on API
  instances.

### P1-7 Payments
- One `finalizeBookingPayment()` used by the webhook, `paymentsuccessV2` and `paymentsucssess` (fixes X3): verify
  payment (X1), conditional update, counters, coupon use, store wallet credit, enqueue notifications; idempotent.
- Webhook: timing-safe signature check, persisted event ids (`payment_webhook_events`, unique), **500 on transient
  failure so Razorpay retries**, 200 for duplicates and unknown events.
- Reconciliation job (hourly, leader-locked): pending bookings older than 10 minutes are checked against Razorpay and
  finalized or released.
- Optional `Idempotency-Key` header on `/v2/createorder` (ignored by apps that do not send it).

## Phases and acceptance

| Phase | Commit | Done when |
|---|---|---|
| 0 | test harness, connection, cache helpers | `pnpm test` green on a clean DB |
| 1 | wallet service + payment verification + finalize | concurrent debit test never goes negative; fake signature rejected |
| 2 | slot/coupon locks | 20 parallel bookings on a 1-chair slot create exactly 1 |
| 3 | cache overlay + replica routing | user B never sees user A's favourites |
| 4 | indexes migration | `EXPLAIN` uses new indexes; migration is re-runnable |
| 5 | user cache + heartbeat throttle | requests/DB reads per call drop; session semantics unchanged |
| 6 | queue + worker + cron lock | inline mode identical; queue mode drains jobs |
| 7 | webhook idempotency + reconciliation | duplicate and failed deliveries handled |

## Infrastructure runbook (not code, needed for the full P1-4 benefit)

1. Managed MySQL 8 (primary + 1 read replica), automated backups, point-in-time recovery, restore drill each quarter.
2. Set `DB_HOST` to the primary (or ProxySQL), `DB_READ_HOST` to the replica; size `DB_POOL_MAX` so
   instances x pool < 70% of `max_connections`.
3. Run `api` (n), `worker` (2) and one `scheduler` (`RUN_CRON=true`, API instances `RUN_CRON=false`).
4. Redis with a password on a private network; `QUEUE_MODE=queue` only after the worker is deployed.

## Rollout and rollback

- Deploy order: migrations, then API (queue still `inline`), then worker, then flip `QUEUE_MODE=queue`.
- Every infrastructure switch is an env var, so rollback is a restart, not a deploy.
- Correctness fixes are reverted by reverting the commit; none changes a table in a destructive way.

---

# Implementation status (branch `feat/scale-hardening`)

All phases are implemented and tested. `pnpm test` runs 90 integration tests against a throwaway MySQL 8 + Redis
(created from a clean database); `node --env-file=test/.env.test test/e2e/smoke.mjs` boots the real app and checks the
money, booking, webhook and list flows over HTTP with a stubbed Razorpay. Nothing is pushed to `uat`.

| Item | Status | Proof |
|---|---|---|
| P0-2 wallet | done | 30 concurrent debits of 10 on 100 -> exactly 10 succeed; 50 credits of 1.25 -> exactly 62.50 |
| P0-3 slots/coupons | done | 20 parallel bookings of a 1-chair slot -> 1; the same test **fails** with the lock removed |
| P0-4 cache leak | done | user B never sees user A's favourites; cached payload contains none |
| P1-1 indexes | done | `EXPLAIN` asserts each hot query uses its new index |
| P1-2 auth read + heartbeat | done | one DB read per user per 20 s; heartbeat DB write at most every 90 s |
| P1-4 pool + replica | done (code); infra is the runbook above | `DB_READ_HOST` routes list reads, falls back to the primary |
| P1-5 nearby | done | single-flight (25 concurrent -> 1 query pair), count uses the same bounding box, no truncated service lists |
| P1-6 queues | done | real BullMQ worker: dedupe by job id, retry with back-off, inline fallback, graceful SIGTERM |
| P1-7 payments | done | forged callback rejected; webhook retried on failure, duplicates acknowledged; reconciliation recovers lost payments |

## Behaviour changes that need a product OK (none changes the app's API)

1. **Payment signature is now enforced** on `/v2/paymentsuccess` and `/paymentsucssess`. A callback that cannot be proven
   real is refused with HTTP 400 "Payment could not be verified" (the webhook still finalises a real payment).
2. **Both payment paths now do the same work.** The app callback used to skip the salon wallet credit and the
   `paid_booking_count` / `total_booking_count` increments; whichever of webhook/app arrived first decided. Now both credit
   the salon wallet with the booking amount and bump the counters once. This is a bug fix, but it changes salon wallet and
   first-booking numbers for bookings finalised by the app callback.
3. **Coupons with `usage_limit` > 1 are now enforced.** One `UsedCoupons` row per redeemed booking (the old code stopped at 1).
4. **Wallet top-up needs a real payment.** Amount is taken from Razorpay, not the request. Orders made before this deploy
   still credit (set `WALLET_TOPUP_ALLOW_UNREGISTERED_ORDERS=false` once old orders have drained).
5. **A payment that lands after the 5 minute hold** re-books if the slot is free; otherwise the booking stays
   `cancelled` + paid so an admin can refund it.
6. **Partners can no longer write their own `wallet_remaining`** through `updateStore`. (Their `status` field is still
   writable there; worth a separate review.)
7. **`expirePendingAppointments`** no longer deletes real coupon redemptions and cancels only by id.
8. Webhook: missing `RZ_WEBHOOK_SECRET` now answers 503 instead of a silent 200.

## Deploy order

1. Merge to `uat`; the entrypoint runs the three new migrations (`wallet_topups`, indexes, `payment_webhook_events`).
   Index creation is online but takes time on big tables: check `SHOW INDEX` first and run in a quiet window.
2. App starts in the same mode as today (`QUEUE_MODE` unset = inline, `RUN_CRON` unset = on).
3. Deploy the `worker` service, then set `QUEUE_MODE=queue` on the app. Set `RUN_CRON=false` on all but one instance
   before scaling the API out.
4. Optional: `DB_READ_HOST`, `DB_POOL_MAX`, `USER_CACHE_TTL_SECONDS`, `HEARTBEAT_DB_WRITE_INTERVAL_SECONDS`.

## Not done (needs infrastructure or a follow-up)

- Managed MySQL, replica, backups/PITR, ProxySQL (runbook above).
- `store_summary` precomputed table for the salon lists.
- Secrets rotation / purge (P0-1), Redis password, closing exposed ports, `trust proxy`, graceful shutdown of the API.
- Partner `status` mass-assignment in `updateStore`; legacy v1 order flow still exists (now atomic) but is unused by the app.
