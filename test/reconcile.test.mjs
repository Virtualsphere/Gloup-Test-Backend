import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let M, redis, reconcile, finalizeMod, topups;
before(async () => {
  ({ models: M, redisClient: redis } = await setupDatabase());
  ({ reconcilePayments: reconcile } = await import("../src/core/services/paymentReconciliation.js"));
  finalizeMod = await import("../src/core/services/bookingPaymentService.js");
  topups = await import("../src/core/services/walletTopupService.js");
});
after(shutdown);
beforeEach(async () => {
  await resetTables(["appointments", "User", "Store", "Slots", "wallet_topups", "user_transaction_logs"]);
  await redis.flushDb();
});

const finalize = (args) => finalizeMod.finalizeBookingPayment(args, { onBooked: async () => {} });
const clientWith = (byOrder) => ({ orders: { fetchPayments: async (orderId) => {
  if (byOrder[orderId] instanceof Error) throw byOrder[orderId];
  return { items: byOrder[orderId] || [] };
} } });
const minutesAgo = (m) => new Date(Date.now() - m * 60 * 1000);

async function seedBooking(orderId, { age = 20, paymentStatus = "pending", status = "booked" } = {}) {
  const user = await M.User.create({ firstname: "A", phone: String(Math.random()).slice(2, 12), status: "active" });
  const store = await M.Store.create({ name: "S", status: "active", wallet_remaining: 0, total_booking_count: 0 });
  const appt = await M.appointments.create({
    user_id: user.id, store_id: store.id, booking_date: new Date(), amount: 400, razorpay_id: orderId,
    status, payment_status: paymentStatus, created_at: minutesAgo(age), updated_at: new Date(),
  });
  return { user, store, appt };
}

test("a booking Razorpay captured but we never recorded is finalised once", async () => {
  const s = await seedBooking("order_lost");
  const client = clientWith({ order_lost: [{ id: "pay_1", status: "captured", amount: 40000 }] });

  const stats = await reconcile({ client, finalize });
  assert.deepEqual([stats.checked, stats.finalized, stats.errors], [1, 1, 0]);
  const appt = await M.appointments.findByPk(s.appt.id, { raw: true });
  assert.equal(appt.payment_status, "success");
  assert.equal(Number((await M.Store.findByPk(s.store.id, { raw: true })).wallet_remaining), 400);
  assert.equal(Number((await M.User.findByPk(s.user.id, { raw: true })).paid_booking_count), 1);
});

test("an auto-cancelled (expired) booking that was actually paid is recovered", async () => {
  const s = await seedBooking("order_late", { paymentStatus: "failed", status: "cancelled" });
  const stats = await reconcile({ client: clientWith({ order_late: [{ id: "pay_9", status: "captured", amount: 40000 }] }), finalize });
  assert.equal(stats.finalized, 1);
  assert.equal((await M.appointments.findByPk(s.appt.id, { raw: true })).payment_status, "success");
});

test("unpaid, failed-only, fresh, and old (>24h) bookings are left alone", async () => {
  const unpaid = await seedBooking("order_unpaid");
  const failed = await seedBooking("order_failed");
  await seedBooking("order_fresh", { age: 2 });
  await seedBooking("order_ancient", { age: 60 * 30 });
  const client = clientWith({ order_unpaid: [], order_failed: [{ id: "p", status: "failed", amount: 1 }], order_fresh: [{ id: "p", status: "captured", amount: 1 }], order_ancient: [{ id: "p", status: "captured", amount: 1 }] });
  const stats = await reconcile({ client, finalize });
  assert.deepEqual([stats.checked, stats.finalized], [2, 0], "only the two eligible bookings were even looked up");
  for (const a of [unpaid, failed]) assert.equal((await M.appointments.findByPk(a.appt.id, { raw: true })).payment_status, "pending");
});

test("orders are not re-checked within 30 minutes (protects the Razorpay API)", async () => {
  await seedBooking("order_x");
  let calls = 0;
  const client = { orders: { fetchPayments: async () => { calls += 1; return { items: [] }; } } };
  await reconcile({ client, finalize });
  await reconcile({ client, finalize });
  assert.equal(calls, 1);
});

test("an API error on one order is counted and does not stop the others", async () => {
  await seedBooking("order_bad");
  const good = await seedBooking("order_good");
  const client = clientWith({ order_bad: new Error("razorpay 500"), order_good: [{ id: "pay_g", status: "captured", amount: 40000 }] });
  const stats = await reconcile({ client, finalize });
  assert.equal(stats.errors, 1);
  assert.equal(stats.finalized, 1);
  assert.equal((await M.appointments.findByPk(good.appt.id, { raw: true })).payment_status, "success");
});

test("a paid wallet top-up whose app callback never came is credited, exactly once", async () => {
  const user = await M.User.create({ firstname: "T", phone: String(Math.random()).slice(2, 12), status: "active", wallet: 0 });
  await topups.registerTopUpOrder({ userId: user.id, razorpayOrderId: "order_topup", amountRupees: 250 });
  await (await import("../src/core/database/connection.js")).connection.query("UPDATE wallet_topups SET created_at = NOW() - INTERVAL 20 MINUTE");
  const client = clientWith({ order_topup: [{ id: "pay_t", status: "captured", amount: 25000 }] });

  const stats = await reconcile({ client, finalize });
  assert.equal(stats.topups, 1);
  assert.equal(Number((await M.User.findByPk(user.id, { raw: true })).wallet), 250);

  await redis.flushDb();
  const again = await reconcile({ client, finalize });
  assert.equal(again.topups, 0);
  assert.equal(Number((await M.User.findByPk(user.id, { raw: true })).wallet), 250, "never credited twice");
});
