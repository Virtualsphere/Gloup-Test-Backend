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
