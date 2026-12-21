import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let Models, auth, demoPartnerAuth;
const DEVICE = { ip: "127.0.0.1", userAgent: "test" };

before(async () => {
  ({ models: Models } = await setupDatabase());
  const mod = await import("../src/Partner/middleware/partnerauthmiddleware.js");
  auth = mod.partnerauthmiddleware.auth;
  demoPartnerAuth = mod.demoPartnerAuth;
});
after(shutdown);
beforeEach(() => resetTables(["Store", "StoreSession"]));

const withEnv = async (vars, fn) => {
  const before = {};
  for (const k of Object.keys(vars)) { before[k] = process.env[k]; process.env[k] = vars[k]; }
  try { return await fn(); } finally {
    for (const k of Object.keys(vars)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; }
  }
};

test("demo partner is only a demo when DEMO_AUTH_ENABLED is true", async () => {
  await withEnv({ DEMO_AUTH_ENABLED: "false" }, () => assert.equal(demoPartnerAuth("9999999998").isDemo, false));
  await withEnv({ DEMO_AUTH_ENABLED: "true" }, () => {
    assert.equal(demoPartnerAuth("9999999998").isDemo, true);
    assert.equal(demoPartnerAuth("+91 99999 99998").isDemo, true);
    assert.equal(demoPartnerAuth("9826011001").isDemo, false);
  });
});

test("demo partner logs in with the fixed OTP and no SMS", async () => {
  await withEnv({ DEMO_AUTH_ENABLED: "true", DEMO_AUTH_OTP: "1234" }, async () => {
    const store = await Models.Store.create({
      name: "Demo Partner Salon", phone: "9999999998", status: "active", completion_status: "completed", store_type: "Salon & Spa",
    });
    const sent = await auth.otp_login({ body: { phone: "9999999998" } });
    assert.equal(sent, "Otp Sent Successfully");

    await assert.rejects(() => auth.otp_verify({ body: { phone: "9999999998", otp: "0000" } }, DEVICE), /Wrong OTP/);

    await auth.otp_login({ body: { phone: "9999999998" } });
    const session = await auth.otp_verify({ body: { phone: "9999999998", otp: "1234" } }, DEVICE);
    assert.equal(session.store_id, store.id);
    assert.ok(session.token);
    assert.equal(session.completion_status, "completed");
  });
});
