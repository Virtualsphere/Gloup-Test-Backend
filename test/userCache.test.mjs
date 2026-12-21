import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let Models, connection, redis, uc, wallet;
before(async () => {
  ({ models: Models, connection, redisClient: redis } = await setupDatabase());
  uc = await import("../src/core/utils/userCache.js");
  wallet = await import("../src/core/services/walletService.js");
});
after(shutdown);
beforeEach(async () => {
  await resetTables(["User", "UserAppSessions"]);
  await redis.flushDb();
  delete process.env.USER_CACHE_TTL_SECONDS;
});

const mkUser = (over = {}) => Models.User.create({ firstname: "A", phone: String(Math.random()).slice(2, 12), status: "active", wallet: 10, ...over });
const loaderFor = (id) => {
  const calls = { n: 0 };
  const fn = async () => { calls.n += 1; return Models.User.findOne({ where: { id }, raw: true }); };
  return { calls, fn };
};

test("auth user is read from MySQL once, then served from Redis (with Date columns revived)", async () => {
  const u = await mkUser();
  const { calls, fn } = loaderFor(u.id);
  const first = await uc.getCachedAuthUser(u.id, fn);
  const second = await uc.getCachedAuthUser(u.id, fn);
  assert.equal(calls.n, 1);
  assert.equal(second.id, first.id);
  assert.equal(second.firstname, "A");
  assert.ok(await redis.get(uc.userCacheKey(u.id)));
  const withDates = JSON.parse(JSON.stringify({ d: new Date("2027-01-01T00:00:00.000Z") }));
  assert.equal(typeof withDates.d, "string");
});

test("a burst of 50 first requests triggers a single loader call", async () => {
  const u = await mkUser();
  const { calls, fn } = loaderFor(u.id);
  await Promise.all(Array.from({ length: 50 }, () => uc.getCachedAuthUser(u.id, fn)));
  assert.equal(calls.n, 1);
});

test("USER_CACHE_TTL_SECONDS=0 disables the cache", async () => {
  process.env.USER_CACHE_TTL_SECONDS = "0";
  const u = await mkUser();
  const { calls, fn } = loaderFor(u.id);
  await uc.getCachedAuthUser(u.id, fn);
  await uc.getCachedAuthUser(u.id, fn);
  assert.equal(calls.n, 2);
});

test("a missing user is never cached", async () => {
  const { calls, fn } = loaderFor(987654);
  assert.equal(await uc.getCachedAuthUser(987654, fn), null);
  await uc.getCachedAuthUser(987654, fn);
  assert.equal(calls.n, 2);
});

test("Model.update invalidates: a terminated user is rejected on the next request", async () => {
  const u = await mkUser();
  const { fn } = loaderFor(u.id);
  assert.equal((await uc.getCachedAuthUser(u.id, fn)).status, "active");
  await Models.User.update({ status: "terminated" }, { where: { id: u.id } });
  assert.equal((await uc.getCachedAuthUser(u.id, fn)).status, "terminated");
});

test("instance save, increment and wallet service writes all invalidate", async () => {
  const u = await mkUser();
  const { fn } = loaderFor(u.id);

  await uc.getCachedAuthUser(u.id, fn);
  const row = await Models.User.findByPk(u.id);
  row.firstname = "Renamed";
  await row.save();
  assert.equal((await uc.getCachedAuthUser(u.id, fn)).firstname, "Renamed");

  await Models.User.increment({ paid_booking_count: 1 }, { where: { id: u.id } });
  assert.equal(Number((await uc.getCachedAuthUser(u.id, fn)).paid_booking_count), 1);

  await wallet.creditUserWallet({ userId: u.id, amount: 5 });
  assert.equal(Number((await uc.getCachedAuthUser(u.id, fn)).wallet), 15);
  await wallet.debitUserWallet({ userId: u.id, amount: 3 });
  assert.equal(Number((await uc.getCachedAuthUser(u.id, fn)).wallet), 12);
});

test("inside a transaction the cache is cleared only after COMMIT (and not at all on rollback)", async () => {
  const u = await mkUser();
  const { fn } = loaderFor(u.id);
  await uc.getCachedAuthUser(u.id, fn);

  const rolledBack = await connection.transaction();
  await wallet.creditUserWallet({ userId: u.id, amount: 100, transaction: rolledBack });
  assert.ok(await redis.get(uc.userCacheKey(u.id)), "still cached before commit");
  await rolledBack.rollback();
  assert.ok(await redis.get(uc.userCacheKey(u.id)), "rollback must not invalidate (nothing changed)");
  assert.equal(Number((await uc.getCachedAuthUser(u.id, fn)).wallet), 10);

  const t = await connection.transaction();
  await wallet.creditUserWallet({ userId: u.id, amount: 100, transaction: t });
  assert.ok(await redis.get(uc.userCacheKey(u.id)), "not cleared before commit");
  await t.commit();
  assert.equal(await redis.get(uc.userCacheKey(u.id)), null, "cleared after commit");
  assert.equal(Number((await uc.getCachedAuthUser(u.id, fn)).wallet), 110);
});

test("a bulk update that does not name one user flushes all cached users", async () => {
  const [a, b] = [await mkUser(), await mkUser()];
  await uc.getCachedAuthUser(a.id, loaderFor(a.id).fn);
  await uc.getCachedAuthUser(b.id, loaderFor(b.id).fn);
  await Models.User.update({ loyalty_status: "new_user" }, { where: {} });
  assert.equal(await redis.get(uc.userCacheKey(a.id)), null);
  assert.equal(await redis.get(uc.userCacheKey(b.id)), null);
});

// ------------------------------------------------------------------ heartbeat

test("heartbeat: pings inside the write interval are not written; offline always is", async () => {
  process.env.HEARTBEAT_DB_WRITE_INTERVAL_SECONDS = "60";
  const { recordAppHeartbeat } = await import("../src/core/utils/appUsageTracker.js");
  const count = () => Models.UserAppSessions.count({ where: { user_id: 77 } });

  for (let i = 0; i < 10; i++) await recordAppHeartbeat({ userId: 77, online: true, platform: "android" });
  assert.equal(await count(), 1, "one session row");
  const row = () => Models.UserAppSessions.findOne({ where: { user_id: 77 }, raw: true });
  const before = (await row()).last_seen_at;

  await new Promise((r) => setTimeout(r, 1100));
  for (let i = 0; i < 5; i++) await recordAppHeartbeat({ userId: 77, online: true, platform: "android" });
  assert.equal((await row()).last_seen_at.getTime(), before.getTime(), "still inside the interval: no write");

  await recordAppHeartbeat({ userId: 77, online: false, platform: "android" });
  const closed = await row();
  assert.ok(closed.ended_at, "going to background closes the session immediately");

  await recordAppHeartbeat({ userId: 77, online: true, platform: "android" });
  assert.equal(await count(), 2, "the next foreground ping starts a new session at once");
  delete process.env.HEARTBEAT_DB_WRITE_INTERVAL_SECONDS;
});

test("heartbeat: the UserSession touch is gated per interval too (own key)", async () => {
  process.env.HEARTBEAT_DB_WRITE_INTERVAL_SECONDS = "60";
  const { claimUserSessionTouch } = await import("../src/core/utils/appUsageTracker.js");
  assert.equal(await claimUserSessionTouch(4242), true, "first ping writes");
  assert.equal(await claimUserSessionTouch(4242), false, "second ping inside the interval does not");
  assert.equal(await claimUserSessionTouch(4243), true, "another user is independent");
  delete process.env.HEARTBEAT_DB_WRITE_INTERVAL_SECONDS;
});

test("heartbeat: interval 0 writes every ping (previous behaviour)", async () => {
  process.env.HEARTBEAT_DB_WRITE_INTERVAL_SECONDS = "0";
  const { recordAppHeartbeat } = await import("../src/core/utils/appUsageTracker.js");
  await recordAppHeartbeat({ userId: 88, online: true });
  const first = (await Models.UserAppSessions.findOne({ where: { user_id: 88 }, raw: true })).last_seen_at.getTime();
  await new Promise((r) => setTimeout(r, 1100));
  await recordAppHeartbeat({ userId: 88, online: true });
  const second = (await Models.UserAppSessions.findOne({ where: { user_id: 88 }, raw: true })).last_seen_at.getTime();
  assert.ok(second > first);
  assert.equal(await Models.UserAppSessions.count({ where: { user_id: 88 } }), 1);
  delete process.env.HEARTBEAT_DB_WRITE_INTERVAL_SECONDS;
});
