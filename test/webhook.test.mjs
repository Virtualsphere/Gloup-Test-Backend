import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let connection, processWebhook;
const SECRET = process.env.RZ_WEBHOOK_SECRET;

before(async () => {
  ({ connection } = await setupDatabase());
  ({ processWebhook } = await import("../src/core/services/webhookProcessor.js"));
});
after(shutdown);
beforeEach(() => resetTables(["payment_webhook_events"]));

const body = (event = "payment.captured", extra = {}) => Buffer.from(JSON.stringify({ event, payload: {}, ...extra }));
const sig = (raw, secret = SECRET) => crypto.createHmac("sha256", secret).update(raw).digest("hex");
const send = (raw, handlers, { eventId = `evt_${Math.random()}`, signature = sig(raw), secret } = {}) =>
  processWebhook({ rawBody: raw, signature, eventId }, { handlers, ...(secret !== undefined ? { secret } : {}) });
const ledger = async (eventId) => (await connection.query("SELECT * FROM payment_webhook_events WHERE event_id = ?", { replacements: [eventId], type: "SELECT" }))[0];

test("rejects: missing/invalid signature, bad JSON, and an unconfigured secret", async () => {
  const raw = body();
  assert.equal((await processWebhook({ rawBody: raw, signature: undefined }, { handlers: {} })).status, 400);
  assert.equal((await send(raw, {}, { signature: "00" + sig(raw).slice(2) })).status, 400);
  assert.equal((await send(raw, {}, { signature: sig(raw, "wrong-secret") })).status, 400);
  const garbage = Buffer.from("not json");
  assert.equal((await send(garbage, {})).status, 400);
  assert.equal((await send(raw, {}, { secret: "" })).status, 503, "misconfiguration is loud (Razorpay retries), not a silent 200");
  assert.equal((await send("a string, not the raw Buffer", {})).status, 400);
});

test("a valid event runs its handler once and a redelivery is acknowledged without running it again", async () => {
  let runs = 0;
  const handlers = { "payment.captured": async () => { runs += 1; } };
  const raw = body();
  const first = await send(raw, handlers, { eventId: "evt_1" });
  assert.deepEqual([first.status, first.body.status], [200, "ok"]);
  const second = await send(raw, handlers, { eventId: "evt_1" });
  assert.deepEqual([second.status, second.body.status], [200, "duplicate"]);
  assert.equal(runs, 1);
  assert.equal((await ledger("evt_1")).status, "processed");
});

test("a failing handler returns 500 so Razorpay retries; the retry succeeds and is recorded", async () => {
  let attempts = 0;
  const handlers = { "payment.captured": async () => { attempts += 1; if (attempts === 1) throw new Error("db blip"); } };
  const raw = body();
  const first = await send(raw, handlers, { eventId: "evt_f" });
  assert.equal(first.status, 500);
  let row = await ledger("evt_f");
  assert.equal(row.status, "failed");
  assert.match(row.last_error, /db blip/);

  const retry = await send(raw, handlers, { eventId: "evt_f" });
  assert.equal(retry.status, 200);
  row = await ledger("evt_f");
  assert.equal(row.status, "processed");
  assert.equal(Number(row.attempts), 2);
  assert.equal(row.last_error, null);
  assert.equal(attempts, 2);
});

test("10 simultaneous deliveries of one event run the handler once and all get 200", async () => {
  let runs = 0;
  const handlers = { "payment.captured": async () => { runs += 1; await new Promise((r) => setTimeout(r, 80)); } };
  const raw = body();
  const results = await Promise.all(Array.from({ length: 10 }, () => send(raw, handlers, { eventId: "evt_c" })));
  assert.ok(results.every((r) => r.status === 200));
  assert.equal(runs, 1);
  assert.equal(results.filter((r) => r.body.status === "ok").length, 1);
});

test("a delivery stuck in 'processing' (crashed process) is taken over after the timeout", async () => {
  let runs = 0;
  const handlers = { "payment.captured": async () => { runs += 1; } };
  await connection.query("INSERT INTO payment_webhook_events (event_id, event, status, attempts, updated_at) VALUES ('evt_stale', 'payment.captured', 'processing', 1, NOW() - INTERVAL 5 MINUTE)");
  assert.equal((await send(body(), handlers, { eventId: "evt_stale" })).status, 200);
  assert.equal(runs, 1);

  await connection.query("INSERT INTO payment_webhook_events (event_id, event, status, attempts) VALUES ('evt_live', 'payment.captured', 'processing', 1)");
  const live = await send(body(), handlers, { eventId: "evt_live" });
  assert.deepEqual([live.status, live.body.status], [200, "in_progress"]);
  assert.equal(runs, 1, "a fresh in-flight delivery is left alone");
});

test("unhandled events are acknowledged; without an event-id header the body hash identifies the delivery", async () => {
  const raw = body("subscription.pending");
  assert.equal((await processWebhook({ rawBody: raw, signature: sig(raw) }, { handlers: {} })).status, 200);
  const again = await processWebhook({ rawBody: raw, signature: sig(raw) }, { handlers: {} });
  assert.equal(again.body.status, "duplicate");
});
