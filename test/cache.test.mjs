import { test, after } from "node:test";
import assert from "node:assert/strict";
import redisClient from "../src/core/database/redisClient.js";
import { cacheAside, jitterTtl, cacheGet } from "../src/core/utils/cache.js";
import { withLeaderLock } from "../src/core/utils/leaderLock.js";

after(async () => {
  await redisClient.quit();
});

test("cacheAside: single-flight, then served from cache", async () => {
  const key = `test:cache:${Date.now()}`;
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 30));
    return { n: calls };
  };
  const results = await Promise.all(Array.from({ length: 20 }, () => cacheAside(key, 30, loader)));
  assert.equal(calls, 1, "concurrent misses must share one loader call");
  assert.ok(results.every((r) => r.n === 1));

  const again = await cacheAside(key, 30, loader);
  assert.equal(calls, 1, "second read is a cache hit");
  assert.deepEqual(again, { n: 1 });
  await redisClient.del(key);
});

test("cacheAside: bypass never reads or writes the cache", async () => {
  const key = `test:cache:bypass:${Date.now()}`;
  let calls = 0;
  await cacheAside(key, 30, async () => ++calls, { bypass: true });
  await cacheAside(key, 30, async () => ++calls, { bypass: true });
  assert.equal(calls, 2);
  assert.equal(await cacheGet(key), null);
});

test("cacheAside: shouldCache=false is not stored", async () => {
  const key = `test:cache:nostore:${Date.now()}`;
  await cacheAside(key, 30, async () => ({ empty: true }), { shouldCache: () => false });
  assert.equal(await cacheGet(key), null);
});

test("jitterTtl stays within +/-10% and never below 1", () => {
  for (let i = 0; i < 200; i++) {
    const t = jitterTtl(100);
    assert.ok(t >= 90 && t <= 110, `got ${t}`);
  }
  assert.equal(jitterTtl(1, 0.1, () => 0), 1);
});

test("leader lock: only one concurrent runner wins, lock is released after", async () => {
  const name = `t${Date.now()}`;
  let runs = 0;
  const job = async () => {
    runs += 1;
    await new Promise((r) => setTimeout(r, 50));
  };
  const outcomes = await Promise.all(Array.from({ length: 10 }, () => withLeaderLock(name, 5000, job)));
  assert.equal(outcomes.filter((o) => o.ran).length, 1);
  assert.equal(runs, 1);

  const next = await withLeaderLock(name, 5000, job);
  assert.equal(next.ran, true, "lock must be released after the job finished");
});

test("leader lock: a failing job still releases the lock", async () => {
  const name = `f${Date.now()}`;
  await assert.rejects(() => withLeaderLock(name, 5000, async () => { throw new Error("boom"); }));
  const next = await withLeaderLock(name, 5000, async () => "ok");
  assert.equal(next.ran, true);
  assert.equal(next.result, "ok");
});

test("leader lock with release:false holds until the TTL (one runner per cron tick)", async () => {
  const name = `h${Date.now()}`;
  const first = await withLeaderLock(name, 400, async () => "a", { release: false });
  assert.equal(first.ran, true);
  const second = await withLeaderLock(name, 400, async () => "b", { release: false });
  assert.equal(second.ran, false, "an instance whose tick is a few ms later must not re-run it");
  await new Promise((r) => setTimeout(r, 450));
  const third = await withLeaderLock(name, 400, async () => "c", { release: false });
  assert.equal(third.ran, true, "next tick, after the TTL, runs again");
});
