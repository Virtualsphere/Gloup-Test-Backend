import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let Models, connection, expire;
before(async () => {
  ({ models: Models, connection } = await setupDatabase());
  ({ expirePendingAppointments: expire } = await import("../src/core/services/appointmentExpiry.js"));
});
after(shutdown);
beforeEach(() => resetTables(["appointments", "UsedCoupons"]));

const old = () => new Date(Date.now() - 10 * 60 * 1000);
const mk = (over) =>
  Models.appointments.create({
    user_id: 1, store_id: 1, booking_date: new Date(), amount: 100, status: "booked",
    payment_status: "pending", created_at: new Date(), updated_at: new Date(), ...over,
  });
const statusOf = async (id) => (await Models.appointments.findByPk(id, { raw: true }));

test("expires only unpaid bookings older than 5 minutes", async () => {
  const stale = await mk({ created_at: old(), razorpay_id: "o1" });
  const fresh = await mk({ razorpay_id: "o2" });
  const paid = await mk({ created_at: old(), payment_status: "success", razorpay_id: "o3" });
  const confirmed = await mk({ created_at: old(), status: "confirmed", payment_status: "success", razorpay_id: "o4" });

  assert.equal(await expire(), 1);
  assert.equal((await statusOf(stale.id)).status, "cancelled");
  assert.equal((await statusOf(stale.id)).payment_status, "failed");
  for (const a of [fresh, paid, confirmed]) assert.notEqual((await statusOf(a.id)).status, "cancelled");
  assert.equal(await expire(), 0, "second run finds nothing");
});

test("an abandoned order no longer un-uses a coupon the user really redeemed", async () => {
  await mk({ user_id: 5, is_discounted: true, discount_id: 9, payment_status: "success", razorpay_id: "paid" });
  await Models.UsedCoupons.create({ coupon_id: 9, user_id: 5 });
  await mk({ user_id: 5, is_discounted: true, discount_id: 9, created_at: old(), razorpay_id: "abandoned" });

  await expire();
  assert.equal(await Models.UsedCoupons.count({ where: { coupon_id: 9, user_id: 5 } }), 1, "the real redemption must survive");
});

test("legacy flow: a use recorded up front for an abandoned order is released", async () => {
  await Models.UsedCoupons.create({ coupon_id: 9, user_id: 6 });
  await mk({ user_id: 6, is_discounted: true, discount_id: 9, created_at: old(), razorpay_id: "abandoned-v1" });

  await expire();
  assert.equal(await Models.UsedCoupons.count({ where: { coupon_id: 9, user_id: 6 } }), 0);
});

test("two abandoned orders release at most the rows that exist beyond successful uses", async () => {
  await mk({ user_id: 7, is_discounted: true, discount_id: 3, payment_status: "success", razorpay_id: "p" });
  await Models.UsedCoupons.create({ coupon_id: 3, user_id: 7 });
  await Models.UsedCoupons.create({ coupon_id: 3, user_id: 7 });
  await mk({ user_id: 7, is_discounted: true, discount_id: 3, created_at: old(), razorpay_id: "a1" });
  await mk({ user_id: 7, is_discounted: true, discount_id: 3, created_at: old(), razorpay_id: "a2" });

  await expire();
  assert.equal(await Models.UsedCoupons.count({ where: { coupon_id: 3, user_id: 7 } }), 1);
});
