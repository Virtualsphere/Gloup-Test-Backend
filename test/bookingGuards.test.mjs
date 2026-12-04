import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let Models, guards;
before(async () => {
  ({ models: Models } = await setupDatabase());
  guards = await import("../src/core/services/bookingGuards.js");
});
after(shutdown);
beforeEach(() => resetTables(["appointments", "Slots", "UsedCoupons", "User"]));

const DATE = "2027-03-15";
const mkSlot = () => Models.Slots.create({ store_id: 1, status: "active" });
const mkUser = () => Models.User.create({ firstname: "U", phone: String(Math.random()).slice(2, 12), status: "active" });

const book = (slot, userId, extra = {}, opts = {}) =>
  guards.withBookingReservation(
    { userId, storeId: 1, slotId: slot?.id ?? null, date: DATE, capacity: 1, ...opts },
    async (txn) => {
      // Widen the check-then-insert window so a missing lock cannot hide.
      await new Promise((r) => setTimeout(r, 15));
      return Models.appointments.create(
        {
          user_id: userId, store_id: 1, slot_id: slot?.id ?? null, booking_date: DATE, amount: 100,
          status: "booked", payment_status: "pending", created_at: new Date(), updated_at: new Date(), ...extra,
        },
        { transaction: txn }
      );
    }
  );

test("20 simultaneous bookings of a 1-chair slot create exactly one", async () => {
  const slot = await mkSlot();
  const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => book(slot, 1000 + i, { razorpay_id: `o${i}` })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.reason instanceof guards.SlotFullError).length, 19);
  assert.equal(await Models.appointments.count({ where: { slot_id: slot.id } }), 1);
});

test("capacity 3 admits exactly three of ten", async () => {
  const slot = await mkSlot();
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, i) => book(slot, 2000 + i, { razorpay_id: `c${i}` }, { capacity: 3 }))
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 3);
});

test("different slots do not block each other", async () => {
  const [a, b] = [await mkSlot(), await mkSlot()];
  const results = await Promise.allSettled([book(a, 1), book(b, 2)]);
  assert.ok(results.every((r) => r.status === "fulfilled"));
});

test("paid, confirmed and fresh pending bookings hold the slot; expired and cancelled ones do not", async () => {
  const slot = await mkSlot();
  await Models.appointments.create({ user_id: 1, store_id: 1, slot_id: slot.id, booking_date: DATE, amount: 1, status: "cancelled", payment_status: "failed", created_at: new Date(), updated_at: new Date() });
  await Models.appointments.create({ user_id: 2, store_id: 1, slot_id: slot.id, booking_date: DATE, amount: 1, status: "booked", payment_status: "pending", created_at: new Date(Date.now() - 10 * 60 * 1000), updated_at: new Date() });
  await book(slot, 3, { razorpay_id: "free" }); // both of the above are not holding the chair

  await assert.rejects(() => book(slot, 4), guards.SlotFullError);
});

test("a booking on another date is not counted", async () => {
  const slot = await mkSlot();
  await Models.appointments.create({ user_id: 1, store_id: 1, slot_id: slot.id, booking_date: "2027-03-16", amount: 1, status: "booked", payment_status: "success", created_at: new Date(), updated_at: new Date() });
  await book(slot, 2, { razorpay_id: "x" });
});

test("a failed insert rolls the reservation back (the chair is free again)", async () => {
  const slot = await mkSlot();
  await assert.rejects(
    () => guards.withBookingReservation({ userId: 1, storeId: 1, slotId: slot.id, date: DATE, capacity: 1 }, async () => { throw new Error("insert failed"); }),
    /insert failed/
  );
  await book(slot, 1, { razorpay_id: "after" });
});

test("a missing slot is refused", async () => {
  await assert.rejects(() => book({ id: 424242 }, 1), guards.SlotNotFoundError);
});

test("one-use coupon: 10 simultaneous orders by the same user create exactly one", async () => {
  const u = await mkUser();
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, i) => book(null, u.id, { is_discounted: true, discount_id: 5, razorpay_id: `k${i}` }, { couponId: 5, usageLimit: 1 }))
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.reason instanceof guards.CouponLimitError).length, 9);
});

test("one-use coupon with slots: the same user ordering on 10 different slots at once gets exactly one", async () => {
  const u = await mkUser();
  const slots = await Promise.all(Array.from({ length: 10 }, mkSlot));
  const results = await Promise.allSettled(
    slots.map((s, i) => book(s, u.id, { is_discounted: true, discount_id: 5, razorpay_id: `s${i}` }, { couponId: 5, usageLimit: 1 }))
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.reason instanceof guards.CouponLimitError).length, 9);
});

test("coupon: a redeemed use and a live pending order both count against the limit", async () => {
  const u = await mkUser();
  await Models.UsedCoupons.create({ coupon_id: 5, user_id: u.id });
  await assert.rejects(() => book(null, u.id, { is_discounted: true, discount_id: 5 }, { couponId: 5, usageLimit: 1 }), guards.CouponLimitError);

  const u2 = await mkUser();
  await book(null, u2.id, { is_discounted: true, discount_id: 5, razorpay_id: "p" }, { couponId: 5, usageLimit: 2 });
  await book(null, u2.id, { is_discounted: true, discount_id: 5, razorpay_id: "q" }, { couponId: 5, usageLimit: 2 });
  await assert.rejects(() => book(null, u2.id, { is_discounted: true, discount_id: 5 }, { couponId: 5, usageLimit: 2 }), guards.CouponLimitError);
});

test("coupon limits are per user and per coupon; unlimited coupons are never blocked", async () => {
  const [a, b] = [await mkUser(), await mkUser()];
  await book(null, a.id, { is_discounted: true, discount_id: 5, razorpay_id: "a" }, { couponId: 5, usageLimit: 1 });
  await book(null, b.id, { is_discounted: true, discount_id: 5, razorpay_id: "b" }, { couponId: 5, usageLimit: 1 });
  await book(null, a.id, { is_discounted: true, discount_id: 6, razorpay_id: "c" }, { couponId: 6, usageLimit: 1 });
  for (let i = 0; i < 5; i++) await book(null, a.id, { is_discounted: true, discount_id: 7, razorpay_id: `u${i}` }, { couponId: 7, usageLimit: 0 });
});

test("an expired pending order no longer counts against the coupon", async () => {
  const u = await mkUser();
  await Models.appointments.create({ user_id: u.id, store_id: 1, booking_date: DATE, amount: 1, is_discounted: true, discount_id: 5, status: "booked", payment_status: "pending", created_at: new Date(Date.now() - 10 * 60 * 1000), updated_at: new Date() });
  await book(null, u.id, { is_discounted: true, discount_id: 5, razorpay_id: "ok" }, { couponId: 5, usageLimit: 1 });
});
