import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import process from "node:process";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";
import { up } from "../migrations/20261224150000-welcome-offer-coupon.js";

let Models, middleware, connection;
const savedKey = process.env.RZPAY_ID;

before(async () => {
  ({ models: Models, connection } = await setupDatabase());
  ({ userappmiddleware: middleware } = await import("../src/User/middleware/appmiddleware.js"));
});
after(async () => {
  process.env.RZPAY_ID = savedKey;
  await shutdown();
});
beforeEach(() => resetTables(["User", "Coupons", "UsedCoupons"]));

const runMigration = () => up({ context: connection.getQueryInterface() });
const coupons = () => connection.query("SELECT * FROM `Coupons`", { type: "SELECT" });

test("adds the Figma welcome coupon on a test server, once", async () => {
  process.env.RZPAY_ID = "rzp_test_abc";
  await runMigration();
  await runMigration();
  const rows = await coupons();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].code, "GLOWNEW");
  assert.equal(rows[0].discount_type, "percentage");
  assert.equal(Number(rows[0].discount_value), 50);
  assert.equal(rows[0].status, "active");
});

test("does nothing on production", async () => {
  process.env.RZPAY_ID = "rzp_live_abc";
  await runMigration();
  assert.equal((await coupons()).length, 0);
});

test("a new user gets the pop-up text of the design", async () => {
  process.env.RZPAY_ID = "rzp_test_abc";
  await runMigration();
  const user = await Models.User.create({ firstname: "N", phone: "9000000020", status: "active", registered_at: new Date() });
  const offer = await middleware.user.getWelcomeOfferV2({ user: { id: user.id } });
  assert.equal(offer.code, "GLOWNEW");
  assert.equal(offer.title, "Flat 50% off your first booking");
  assert.equal(offer.description, "Up to ₹100 off on any service. Valid for 48 hours.");
  const hoursLeft = (new Date(offer.validUntil) - Date.now()) / 3600000;
  assert.ok(hoursLeft > 47.9 && hoursLeft <= 48);
});
