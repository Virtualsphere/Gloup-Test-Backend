import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let Models, verify, finalize;
const SECRET = process.env.RZ_PAY_KEY;

before(async () => {
  ({ models: Models } = await setupDatabase());
  verify = await import("../src/core/services/razorpayVerify.js");
  finalize = await import("../src/core/services/bookingPaymentService.js");
});
after(shutdown);

const sign = (order, payment, secret = SECRET) =>
  crypto.createHmac("sha256", secret).update(`${order}|${payment}`).digest("hex");

const clientReturning = (payment) => ({ payments: { fetch: async () => payment } });
const clientThrowing = () => ({ payments: { fetch: async () => { throw { error: { description: "boom" } }; } } });

test("verify: a valid Checkout signature is accepted without calling Razorpay", async () => {
  const r = await verify.verifyPayment({
    orderId: "order_1", paymentId: "pay_1", signature: sign("order_1", "pay_1"),
    client: clientThrowing(),
  });
  assert.deepEqual(r, { ok: true, via: "signature" });
});

test("verify: a forged signature is not accepted on its own", async () => {
  const r = await verify.verifyPayment({
    orderId: "order_1", paymentId: "pay_1", signature: "deadbeef",
    client: clientReturning({ order_id: "order_OTHER", status: "captured", amount: 50000 }),
  });
  assert.equal(r.ok, false);
});

test("verify: missing signature falls back to Razorpay and checks order, status and amount", async () => {
  const good = { order_id: "order_1", status: "captured", amount: 50000 };
  assert.equal((await verify.verifyPayment({ orderId: "order_1", paymentId: "pay_1", expectedAmountPaise: 50000, client: clientReturning(good) })).via, "api");
  assert.equal((await verify.verifyPayment({ orderId: "order_1", paymentId: "pay_1", client: clientReturning({ ...good, status: "authorized" }) })).ok, true);
  for (const bad of [
    { ...good, order_id: "order_2" },
    { ...good, status: "failed" },
    { ...good, status: "created" },
    { ...good, amount: 100 },
  ]) {
    const r = await verify.verifyPayment({ orderId: "order_1", paymentId: "pay_1", expectedAmountPaise: 50000, client: clientReturning(bad) });
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
  assert.equal((await verify.verifyPayment({ orderId: "order_1", paymentId: "pay_1", client: clientThrowing() })).ok, false);
  assert.equal((await verify.verifyPayment({ orderId: "order_1", paymentId: "", signature: "x", client: clientReturning(good) })).ok, false);
  assert.equal((await verify.verifyPayment({ orderId: "", paymentId: "p", client: clientReturning(good) })).ok, false);
});

test("webhook signature: timing-safe, rejects tampering and missing secret", () => {
  const body = Buffer.from('{"event":"payment.captured"}');
  const good = crypto.createHmac("sha256", process.env.RZ_WEBHOOK_SECRET).update(body).digest("hex");
  assert.equal(verify.verifyWebhookSignature(body, good), true);
  assert.equal(verify.verifyWebhookSignature(Buffer.from('{"event":"payment.failed"}'), good), false);
  assert.equal(verify.verifyWebhookSignature(body, good.slice(0, -2) + "00"), false);
  assert.equal(verify.verifyWebhookSignature(body, ""), false);
  assert.equal(verify.verifyWebhookSignature(body, good, ""), false);
});

// ---------------------------------------------------------------- finalize

beforeEach(() => resetTables(["User", "Store", "appointments", "Slots", "UsedCoupons", "StoreSubscription"]));

async function seed({ status = "booked", paymentStatus = "pending", slot = true, discount = null, amount = 500 } = {}) {
  const user = await Models.User.create({ firstname: "A", phone: String(Date.now()).slice(-10), status: "active", paid_booking_count: 0 });
  const store = await Models.Store.create({ name: "S", status: "active", wallet_remaining: 0, total_booking_count: 0 });
  const slotRow = slot ? await Models.Slots.create({ store_id: store.id, status: "active" }) : null;
  const appt = await Models.appointments.create({
    user_id: user.id, store_id: store.id, slot_id: slotRow?.id ?? null, booking_date: new Date(),
    amount, razorpay_id: `order_${user.id}`, status, payment_status: paymentStatus,
    is_discounted: Boolean(discount), discount_id: discount, created_at: new Date(), updated_at: new Date(),
  });
  return { user, store, slotRow, appt };
}

const state = async ({ user, store, appt }) => ({
  user: await Models.User.findByPk(user.id, { raw: true }),
  store: await Models.Store.findByPk(store.id, { raw: true }),
  appt: await Models.appointments.findByPk(appt.id, { raw: true }),
});

test("finalize: 10 concurrent callers (webhook + app race) apply every side effect exactly once", async () => {
  const s = await seed({ discount: 7 });
  let notified = 0;
  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      finalize.finalizeBookingPayment(
        { razorpayOrderId: s.appt.razorpay_id, razorpayPaymentId: "pay_x", razorpaySignature: "sig" },
        { onBooked: async () => { notified += 1; } }
      )
    )
  );
  assert.equal(results.filter((r) => r.result === "paid").length, 1);
  assert.equal(results.filter((r) => r.result === "already_paid").length, 9);
  assert.equal(notified, 1);

  const st = await state(s);
  assert.equal(st.appt.payment_status, "success");
  assert.equal(st.appt.status, "booked");
  assert.equal(st.appt.payment_id, "pay_x");
  assert.equal(Number(st.user.paid_booking_count), 1);
  assert.equal(st.user.loyalty_status, "first_booking");
  assert.equal(Number(st.store.total_booking_count), 1);
  assert.equal(Number(st.store.wallet_remaining), 500);
  assert.equal(await Models.UsedCoupons.count({ where: { coupon_id: 7, user_id: s.user.id } }), 1);
});

test("finalize: an order that belongs to another user is not found", async () => {
  const s = await seed();
  const r = await finalize.finalizeBookingPayment({ razorpayOrderId: s.appt.razorpay_id, userId: s.user.id + 1000 }, { onBooked: async () => {} });
  assert.equal(r.result, "not_found");
  assert.equal((await state(s)).appt.payment_status, "pending");
  assert.equal((await finalize.finalizeBookingPayment({ razorpayOrderId: "nope" }, { onBooked: async () => {} })).result, "not_found");
});

test("finalize: a failing notification never fails the payment", async () => {
  const s = await seed();
  const r = await finalize.finalizeBookingPayment(
    { razorpayOrderId: s.appt.razorpay_id },
    { onBooked: async () => { throw new Error("push down"); } }
  );
  assert.equal(r.result, "paid");
  assert.equal(Number((await state(s)).store.wallet_remaining), 500);
});

test("finalize: late payment on a cancelled booking re-books when the slot is still free", async () => {
  const s = await seed({ status: "cancelled", paymentStatus: "failed" });
  const r = await finalize.finalizeBookingPayment({ razorpayOrderId: s.appt.razorpay_id, razorpayPaymentId: "pay_late" }, { onBooked: async () => {} });
  assert.equal(r.result, "paid");
  const st = await state(s);
  assert.equal(st.appt.status, "booked");
  assert.equal(st.appt.payment_status, "success");
});

test("finalize: late payment when the slot was taken stays cancelled+paid (refundable) and credits nobody", async () => {
  const s = await seed({ status: "cancelled", paymentStatus: "failed" });
  // Another customer holds the only chair for the same slot and date.
  await Models.appointments.create({
    user_id: s.user.id + 999, store_id: s.store.id, slot_id: s.slotRow.id, booking_date: s.appt.booking_date,
    amount: 300, razorpay_id: "order_other", status: "booked", payment_status: "success",
    created_at: new Date(), updated_at: new Date(),
  });
  let notified = 0;
  const r = await finalize.finalizeBookingPayment({ razorpayOrderId: s.appt.razorpay_id, razorpayPaymentId: "pay_late" }, { onBooked: async () => { notified += 1; } });
  assert.equal(r.result, "late_unavailable");
  assert.equal(notified, 0);
  const st = await state(s);
  assert.equal(st.appt.status, "cancelled");
  assert.equal(st.appt.payment_status, "success", "money is on record so an admin can refund it");
  assert.equal(Number(st.store.wallet_remaining), 0);
  assert.equal(Number(st.user.paid_booking_count), 0);
});
