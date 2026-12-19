import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let Models, middleware;

before(async () => {
  delete process.env.AUTHKEY; // no WhatsApp / SMS from tests
  ({ models: Models } = await setupDatabase());
  ({ userappmiddleware: middleware } = await import("../src/User/middleware/appmiddleware.js"));
});
after(shutdown);
beforeEach(() => resetTables(["User", "Store", "appointments", "refund_requests", "user_transaction_logs"]));

const inDays = (n) => {
  const d = new Date(Date.now() + n * 24 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
};

async function paidBooking(userId, extra = {}) {
  const store = await Models.Store.create({ name: "Kutz & Kurls", status: "active" });
  return Models.appointments.create({
    user_id: userId,
    store_id: store.id,
    status: "booked",
    payment_status: "success",
    discounted_amount: 400,
    gst: 5,
    platform_fee: 3,
    amount: 423,
    booking_date: inDays(3),
    ...extra,
  });
}

test("cancel with refund to wallet credits the wallet at once", async () => {
  const user = await Models.User.create({ firstname: "W", phone: "9000000001", status: "active", wallet: 10 });
  const booking = await paidBooking(user.id);

  const message = await middleware.user.initiaterefund({
    body: { id: booking.id, refund_to: "wallet", reason: "Plans changed" },
    user: { id: user.id },
  });

  assert.match(message, /GloUp wallet/);
  const u = await Models.User.findByPk(user.id, { raw: true });
  assert.equal(Number(u.wallet), 433);
  const a = await Models.appointments.findByPk(booking.id, { raw: true });
  assert.equal(a.status, "refunded");
  assert.equal(a.refund_method, "wallet");
  assert.equal(Number(a.refund_amount), 423);
  const log = await Models.user_transaction_logs.findOne({ where: { user_id: user.id }, raw: true });
  assert.equal(log.description, "Refund · Kutz & Kurls · GLU-" + booking.id);
  const open = await Models.refund_requests.count({ where: { appointment_id: booking.id, status: "pending" } });
  assert.equal(open, 0, "the refund request is closed");
});

test("cancel with refund to the original method leaves it for the admin", async () => {
  const user = await Models.User.create({ firstname: "O", phone: "9000000002", status: "active", wallet: 0 });
  const booking = await paidBooking(user.id, { payment_id: "pay_test_1" });

  const message = await middleware.user.initiaterefund({
    body: { id: booking.id, refund_to: "original", reason: "Plans changed" },
    user: { id: user.id },
  });

  assert.match(message, /3 to 5 business days/);
  const u = await Models.User.findByPk(user.id, { raw: true });
  assert.equal(Number(u.wallet), 0);
  const a = await Models.appointments.findByPk(booking.id, { raw: true });
  assert.equal(a.status, "cancelled");
  const open = await Models.refund_requests.count({ where: { appointment_id: booking.id, status: "pending" } });
  assert.equal(open, 1);
});
