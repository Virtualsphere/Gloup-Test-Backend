// Local end-to-end smoke test over real HTTP (boots app.js on :5999 against the throwaway DB/Redis).
// Run:  node --env-file=test/.env.test test/e2e/smoke.mjs   (not part of `pnpm test`)
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import CryptoJS from "crypto-js";
import { setupDatabase, resetTables, shutdown } from "../helpers/db.mjs";

const { models: M, connection, redisClient: redis } = await setupDatabase();
await resetTables(["User","Store","appointments","Slots","UsedCoupons","wallet_topups","payment_webhook_events","PartnerAddress","StoreServices","Favourites","user_transaction_logs"]);
await redis.flushDb();

const server = spawn("node", ["--env-file=test/.env.test", "--require", "./test/e2e/razorpay-stub.cjs", "app.js"], { cwd: new URL("../..", import.meta.url).pathname, stdio: "ignore" });
const base = "http://127.0.0.1:5999";
for (let i = 0; i < 60; i++) { try { if ((await fetch(base + "/status")).ok) break; } catch {} await new Promise(r => setTimeout(r, 500)); }

const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", name, extra); };

try {
  const user = await M.User.create({ firstname: "E2E", phone: "9000000001", status: "active", wallet: 0, paid_booking_count: 0 });
  const store = await M.Store.create({ name: "S", status: "active", completion_status: "completed", store_type: "unisex", wallet_remaining: 0 });
  const token = CryptoJS.AES.encrypt(jwt.sign({ id: user.id, status: "active" }, process.env.jwtuserSecretKey), process.env.passwordSecret).toString();
  await redis.setEx(`session:${token}`, 3600, String(user.id));
  const H = { "content-type": "application/json", userauth: token };
  const post = async (path, body, headers = H) => { const r = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
  const mkAppt = (orderId) => M.appointments.create({ user_id: user.id, store_id: store.id, booking_date: new Date(), amount: 500, razorpay_id: orderId, status: "booked", payment_status: "pending", created_at: new Date(), updated_at: new Date() });
  const sign = (o, p) => crypto.createHmac("sha256", process.env.RZ_PAY_KEY).update(`${o}|${p}`).digest("hex");

  // 1. forged payment success is rejected
  const a1 = await mkAppt("order_forged");
  let r = await post("/user/app/v2/paymentsuccess", { razorpay_order_id: "order_forged", razorpay_payment_id: "pay_fake", razorpay_signature: "fake" });
  check("forged /v2/paymentsuccess rejected", r.status >= 400, `status ${r.status}`);
  check("forged order stays pending", (await M.appointments.findByPk(a1.id, { raw: true })).payment_status === "pending");

  // 2. genuine signature finalises, with all side effects
  const a2 = await mkAppt("order_real");
  r = await post("/user/app/v2/paymentsuccess", { razorpay_order_id: "order_real", razorpay_payment_id: "pay_real", razorpay_signature: sign("order_real", "pay_real") });
  check("genuine /v2/paymentsuccess accepted", r.status === 200 && r.json.success === true, `status ${r.status} ${JSON.stringify(r.json).slice(0,120)}`);
  // The controller nests the service result under `data`, as it always did.
  check("response keeps its shape (data.data.bookingCode/servicePin)", r.json?.data?.data?.bookingCode === `GLU-${a2.id}` && /^\d{4}$/.test(r.json?.data?.data?.servicePin ?? ""));
  let st = await M.Store.findByPk(store.id, { raw: true });
  let us = await M.User.findByPk(user.id, { raw: true });
  check("store wallet credited once", Number(st.wallet_remaining) === 500 && Number(st.total_booking_count) === 1);
  check("paid_booking_count incremented", Number(us.paid_booking_count) === 1);

  // 3. replaying is idempotent
  r = await post("/user/app/v2/paymentsuccess", { razorpay_order_id: "order_real", razorpay_payment_id: "pay_real", razorpay_signature: sign("order_real", "pay_real") });
  st = await M.Store.findByPk(store.id, { raw: true });
  check("replay returns success without double credit", r.status === 200 && Number(st.wallet_remaining) === 500);

  // 4. forged wallet top-up is rejected
  r = await post("/user/app/addwallet", { amount: 100000, response: { razorpay_order_id: "order_x", razorpay_payment_id: "pay_x", razorpay_signature: "bad" } });
  us = await M.User.findByPk(user.id, { raw: true });
  check("forged addwallet rejected, wallet untouched", r.status >= 400 && Number(us.wallet) === 0, `status ${r.status}`);

  // 5. webhook finalises a booking; a redelivery is a duplicate
  const a3 = await mkAppt("order_hook");
  const raw = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_hook", order_id: "order_hook", amount: 50000 } } } });
  const whSig = crypto.createHmac("sha256", process.env.RZ_WEBHOOK_SECRET).update(raw).digest("hex");
  const wh = async () => { const x = await fetch(base + "/user/webhook/razorpay", { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": whSig, "x-razorpay-event-id": "evt_e2e_1" }, body: raw }); return { status: x.status, json: await x.json() }; };
  let w = await wh();
  check("webhook finalises the booking", w.status === 200 && (await M.appointments.findByPk(a3.id, { raw: true })).payment_status === "success", JSON.stringify(w));
  w = await wh();
  check("webhook redelivery acknowledged as duplicate", w.status === 200 && w.json.status === "duplicate");
  st = await M.Store.findByPk(store.id, { raw: true });
  check("store credited exactly twice in total (two different bookings)", Number(st.wallet_remaining) === 1000);

  // 6. nearby list keeps its response shape
  await connection.query("INSERT INTO PartnerAddress (store_id, status, latitude, longitude, location, addressLine1, city, area) VALUES (?, 'active', 13.08, 80.27, ST_GeomFromText('POINT(80.27 13.08)'), 'a','Chennai','Adyar')", { replacements: [store.id] });
  await M.StoreServices.create({ store_id: store.id, service_name: "Haircut", amount: 200, discounted_amount: 150, status: "active", priority: 1 });
  await M.Favourites.create({ user_id: user.id, store_id: store.id, status: "active" });
  r = await post("/user/app/v2/store/nearby", { lat: 13.08, lng: 80.27 });
  const first = r.json?.data?.data?.[0] ?? r.json?.data?.[0];
  console.log("   nearby top-level keys:", Object.keys(r.json || {}), "| item keys:", first ? Object.keys(first).slice(0, 14).join(",") : "none");
  check("nearby responds with pagination + list + isFavorite for this user", r.status === 200 && Boolean(r.json?.data?.pagination) && (first?.isFavorite === true || first?.isFavorite === 1));

  // 7. createOrderV2 end to end (Razorpay is stubbed): shape, slot lock, coupon lock
  await M.User.update({ gender: "male" }, { where: { id: user.id } });
  const svc = await M.StoreServices.create({ store_id: store.id, service_name: "Cut", amount: 300, discounted_amount: 250, status: "active", priority: 1 });
  const slot = await M.Slots.create({ store_id: store.id, status: "active" });
  const day = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const order = (extra = {}) => post("/user/app/v2/createorder", {
    store_id: store.id, slot_id: slot.id, booking_date: day, services: [{ service_id: svc.id }], booking_for: "myself",
    customer_name: "E2E User", customer_phone: "9000000001", customer_email: "e2e@example.com", ...extra,
  });
  r = await order();
  const d = r.json?.data;
  check("createorder succeeds with the original response shape", r.status === 200 && d?.order_id && d?.razorpay_order_id && d?.currency === "INR" && d?.status === "booked" && d?.pricing?.total > 0, `status ${r.status} ${JSON.stringify(r.json).slice(0, 160)}`);
  check("pricing block keeps every key", ["subtotal", "coupon_discount", "taxable_amount", "gst_rate", "gst_amount", "platform_fee", "total"].every((k) => k in (d?.pricing || {})));

  // the single chair is now taken: 12 more simultaneous orders by other users must all be refused
  const others = [];
  for (let i = 0; i < 12; i++) {
    const u = await M.User.create({ firstname: "O" + i, phone: "90000100" + String(i).padStart(2, "0"), status: "active", gender: "male" });
    const t = CryptoJS.AES.encrypt(jwt.sign({ id: u.id, status: "active" }, process.env.jwtuserSecretKey), process.env.passwordSecret).toString();
    await redis.setEx(`session:${t}`, 3600, String(u.id));
    others.push({ "content-type": "application/json", userauth: t });
  }
  const racers = await Promise.all(others.map((h) => order({ customer_phone: "9000000002" }) && post("/user/app/v2/createorder", {
    store_id: store.id, slot_id: slot.id, booking_date: day, services: [{ service_id: svc.id }], booking_for: "myself",
    customer_name: "Racer", customer_phone: "9000000002", customer_email: "r@example.com",
  }, h)));
  check("full slot refuses every concurrent racer", racers.every((x) => x.status >= 400), racers.map((x) => x.status).join(","));
  check("exactly one live booking holds the slot", (await M.appointments.count({ where: { slot_id: slot.id } })) === 1);

  // free slot: 12 racers, 1 chair -> exactly one wins
  const slot2 = await M.Slots.create({ store_id: store.id, status: "active" });
  const racers2 = await Promise.all(others.map((h) => post("/user/app/v2/createorder", {
    store_id: store.id, slot_id: slot2.id, booking_date: day, services: [{ service_id: svc.id }], booking_for: "myself",
    customer_name: "Racer", customer_phone: "9000000002", customer_email: "r@example.com",
  }, h)));
  check("12 simultaneous orders for a free 1-chair slot: exactly one succeeds", racers2.filter((x) => x.status === 200).length === 1, racers2.map((x) => x.status).join(","));

  // Idempotency-Key on createorder returns the original order for a retry
  const slot3 = await M.Slots.create({ store_id: store.id, status: "active" });
  const idem = { ...H, "idempotency-key": "retry-key-abcdef-123456" };
  const o1 = await post("/user/app/v2/createorder", { store_id: store.id, slot_id: slot3.id, booking_date: day, services: [{ service_id: svc.id }], booking_for: "myself", customer_name: "E", customer_phone: "9000000001", customer_email: "e@example.com" }, idem);
  const o2 = await post("/user/app/v2/createorder", { store_id: store.id, slot_id: slot3.id, booking_date: day, services: [{ service_id: svc.id }], booking_for: "myself", customer_name: "E", customer_phone: "9000000001", customer_email: "e@example.com" }, idem);
  check("a retry with the same Idempotency-Key returns the same order", o1.status === 200 && o2.status === 200 && o1.json.data.order_id === o2.json.data.order_id && (await M.appointments.count({ where: { slot_id: slot3.id } })) === 1, `${o1.json?.data?.order_id} vs ${o2.json?.data?.order_id}`);
} finally {
  server.kill("SIGTERM");
  await new Promise(r => setTimeout(r, 1500));
  await shutdown();
}
console.log(results.every(Boolean) ? "\nALL E2E CHECKS PASSED" : "\nSOME E2E CHECKS FAILED");
process.exit(results.every(Boolean) ? 0 : 1);
