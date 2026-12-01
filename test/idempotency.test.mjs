import { test, after } from "node:test";
import assert from "node:assert/strict";
import redisClient from "../src/core/database/redisClient.js";
import { withIdempotency, isValidIdempotencyKey, IdempotencyConflictError } from "../src/core/utils/idempotency.js";

after(async () => { await redisClient.quit(); });
const uniq = () => `key-${Date.now()}-${Math.random().toString(36).slice(2)}`;

test("same key: the work runs once and the original result is returned", async () => {
  const key = uniq();
  let runs = 0;
  const fn = async () => ({ order: ++runs });
  const a = await withIdempotency({ scope: "t:1", key }, fn);
  const b = await withIdempotency({ scope: "t:1", key }, fn);
  assert.deepEqual([a, b], [{ order: 1 }, { order: 1 }]);
  assert.equal(runs, 1);
});

test("5 simultaneous retries with one key create one order", async () => {
  const key = uniq();
  let runs = 0;
  const fn = async () => { await new Promise((r) => setTimeout(r, 120)); return { order: ++runs }; };
  const results = await Promise.all(Array.from({ length: 5 }, () => withIdempotency({ scope: "t:1", key }, fn)));
  assert.equal(runs, 1);
  assert.ok(results.every((r) => r.order === 1));
});

test("no header (or an invalid key) means no idempotency: behaviour is unchanged", async () => {
  let runs = 0;
  const fn = async () => ++runs;
  await withIdempotency({ scope: "t:2", key: undefined }, fn);
  await withIdempotency({ scope: "t:2", key: "short" }, fn);
  await withIdempotency({ scope: "t:2", key: "has spaces and !! chars" }, fn);
  assert.equal(runs, 3);
  assert.equal(isValidIdempotencyKey("abcdefgh"), true);
  assert.equal(isValidIdempotencyKey("a".repeat(129)), false);
});

test("a failed request releases the key so the client can retry it", async () => {
  const key = uniq();
  let runs = 0;
  await assert.rejects(() => withIdempotency({ scope: "t:3", key }, async () => { runs += 1; throw new Error("slot full"); }), /slot full/);
  const ok = await withIdempotency({ scope: "t:3", key }, async () => { runs += 1; return "created"; });
  assert.equal(ok, "created");
  assert.equal(runs, 2);
});

test("keys are scoped per user", async () => {
  const key = uniq();
  const a = await withIdempotency({ scope: "createorder:1", key }, async () => "user-1-order");
  const b = await withIdempotency({ scope: "createorder:2", key }, async () => "user-2-order");
  assert.deepEqual([a, b], ["user-1-order", "user-2-order"]);
});

test("a duplicate that waits longer than the limit gets a clear conflict error", async () => {
  const key = uniq();
  const slow = withIdempotency({ scope: "t:4", key }, async () => { await new Promise((r) => setTimeout(r, 400)); return "slow"; });
  await new Promise((r) => setTimeout(r, 30));
  await assert.rejects(() => withIdempotency({ scope: "t:4", key, waitMs: 100 }, async () => "dup"), IdempotencyConflictError);
  assert.equal(await slow, "slow");
});
