import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let Models, svc;
before(async () => {
  ({ models: Models } = await setupDatabase());
  svc = await import("../src/core/services/walletTopupService.js");
});
after(shutdown);
beforeEach(() => resetTables(["User", "wallet_topups", "user_transaction_logs", "appointments"]));

const mkUser = (wallet = 0) => Models.User.create({ firstname: "T", phone: String(Date.now()).slice(-10) + Math.floor(Math.random() * 9), status: "active", wallet });
const wallet = async (id) => Number((await Models.User.findByPk(id, { raw: true })).wallet);
const payment = (over = {}) => ({ order_id: "order_T1", status: "captured", amount: 25000, ...over });
const client = (p) => ({ payments: { fetch: async () => p } });
const sign = (o, p) => crypto.createHmac("sha256", process.env.RZ_PAY_KEY).update(`${o}|${p}`).digest("hex");

test("credits the amount Razorpay reports, ignoring the amount the client sent", async () => {
  const u = await mkUser();
  await svc.registerTopUpOrder({ userId: u.id, razorpayOrderId: "order_T1", amountRupees: 250 });
  const r = await svc.creditVerifiedTopUp(
    { userId: u.id, razorpayOrderId: "order_T1", razorpayPaymentId: "pay_1", razorpaySignature: sign("order_T1", "pay_1"), clientAmount: 99999 },
    { client: client(payment()) }
  );
  assert.deepEqual(r, { credited: true, amount: 250 });
  assert.equal(await wallet(u.id), 250);
  assert.equal(await Models.user_transaction_logs.count({ where: { user_id: u.id, type: "credit" } }), 1);
});

test("replaying the same payment credits once; 10 racing requests credit once", async () => {
  const u = await mkUser();
  await svc.registerTopUpOrder({ userId: u.id, razorpayOrderId: "order_T1", amountRupees: 250 });
  const call = () => svc.creditVerifiedTopUp({ userId: u.id, razorpayOrderId: "order_T1", razorpayPaymentId: "pay_1" }, { client: client(payment()) });
  const results = await Promise.all(Array.from({ length: 10 }, call));
  assert.equal(results.filter((r) => r.credited).length, 1);
  assert.equal(await wallet(u.id), 250);
  assert.equal((await call()).credited, false);
  assert.equal(await wallet(u.id), 250);
});

test("rejects: another user's order, wrong order, unpaid status, tampered signature, amount mismatch", async () => {
  const u = await mkUser();
  const other = await mkUser();
  await svc.registerTopUpOrder({ userId: other.id, razorpayOrderId: "order_T1", amountRupees: 250 });
  const base = { userId: u.id, razorpayOrderId: "order_T1", razorpayPaymentId: "pay_1" };
  await assert.rejects(() => svc.creditVerifiedTopUp(base, { client: client(payment()) }), /does not belong to this user/);
  await assert.rejects(() => svc.creditVerifiedTopUp({ ...base, userId: other.id }, { client: client(payment({ order_id: "order_X" })) }), /this order/);
  await assert.rejects(() => svc.creditVerifiedTopUp({ ...base, userId: other.id }, { client: client(payment({ status: "failed" })) }), /failed/);
  await assert.rejects(() => svc.creditVerifiedTopUp({ ...base, userId: other.id, razorpaySignature: "bad" }, { client: client(payment()) }), /verification failed/);
  await assert.rejects(() => svc.creditVerifiedTopUp({ ...base, userId: other.id }, { client: client(payment({ amount: 100 })) }), /does not match/);
  assert.equal((await wallet(u.id)) + (await wallet(other.id)), 0, "nothing was credited by any rejected attempt");
});

test("unregistered order (created before the ledger): allowed once, but never for a booking payment", async () => {
  const u = await mkUser();
  const ok = await svc.creditVerifiedTopUp({ userId: u.id, razorpayOrderId: "order_T1", razorpayPaymentId: "pay_1", clientAmount: 250 }, { client: client(payment()) });
  assert.equal(ok.credited, true);
  assert.equal(await wallet(u.id), 250);

  const u2 = await mkUser();
  await Models.appointments.create({ user_id: u2.id, store_id: 1, razorpay_id: "order_BOOKING", amount: 250, status: "booked", payment_status: "pending", created_at: new Date(), updated_at: new Date() });
  await assert.rejects(
    () => svc.creditVerifiedTopUp({ userId: u2.id, razorpayOrderId: "order_BOOKING", razorpayPaymentId: "pay_2", clientAmount: 250 }, { client: client(payment({ order_id: "order_BOOKING" })) }),
    /made for a booking/
  );
  await assert.rejects(
    () => svc.creditVerifiedTopUp({ userId: u2.id, razorpayOrderId: "order_T9", razorpayPaymentId: "pay_3", clientAmount: 999 }, { client: client(payment({ order_id: "order_T9" })) }),
    /does not match the requested amount/
  );
  assert.equal(await wallet(u2.id), 0);
});

test("with WALLET_TOPUP_ALLOW_UNREGISTERED_ORDERS=false unknown orders are refused", async () => {
  process.env.WALLET_TOPUP_ALLOW_UNREGISTERED_ORDERS = "false";
  try {
    const u = await mkUser();
    await assert.rejects(() => svc.creditVerifiedTopUp({ userId: u.id, razorpayOrderId: "order_T1", razorpayPaymentId: "pay_1" }, { client: client(payment()) }), /Unknown top-up order/);
  } finally {
    delete process.env.WALLET_TOPUP_ALLOW_UNREGISTERED_ORDERS;
  }
});

test("a Razorpay lookup failure never credits", async () => {
  const u = await mkUser();
  const failing = { payments: { fetch: async () => { throw new Error("network"); } } };
  await assert.rejects(() => svc.creditVerifiedTopUp({ userId: u.id, razorpayOrderId: "order_T1", razorpayPaymentId: "pay_1" }, { client: failing }), /Could not verify/);
  assert.equal(await wallet(u.id), 0);
});
