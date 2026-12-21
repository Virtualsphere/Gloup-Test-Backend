import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Queue, Worker } from "bullmq";
import { bullConnectionOptions, createBullConnection } from "../src/core/queue/connection.js";
import { dispatch, enqueueBookingConfirmed, enqueuePartnerInvoice, queueMode, closeQueues } from "../src/core/queue/jobs.js";

const NAME = `test-queue-${Date.now()}`;
const conns = [];
const newConn = () => { const c = createBullConnection(); conns.push(c); return c; };
const queue = new Queue(NAME, { connection: newConn() });
const workers = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return true; await wait(25); }
  return false;
};

after(async () => {
  await Promise.all(workers.map((w) => w.close()));
  await queue.obliterate({ force: true }).catch(() => {});
  await queue.close();
  await closeQueues();
  await Promise.all(conns.map((c) => c.quit().catch(() => {})));
});
beforeEach(() => { delete process.env.QUEUE_MODE; });

test("connection options parse REDIS_URL", () => {
  const prev = process.env.REDIS_URL;
  process.env.REDIS_URL = "redis://user:p%40ss@redis.internal:6380/2";
  const o = bullConnectionOptions();
  assert.deepEqual([o.host, o.port, o.username, o.password, o.db, o.maxRetriesPerRequest], ["redis.internal", 6380, "user", "p@ss", 2, null]);
  process.env.REDIS_URL = prev;
});

test("inline mode (default) runs the handler immediately in this process", async () => {
  assert.equal(queueMode(), "inline");
  const seen = [];
  const out = await dispatch("booking.confirmed", { id: 1 }, { deps: { handlers: { "booking.confirmed": async (d) => seen.push(d.id) } } });
  assert.deepEqual(out, { mode: "inline" });
  assert.deepEqual(seen, [1]);
});

test("queue mode: a worker processes the job once; the same job id is enqueued only once", async () => {
  process.env.QUEUE_MODE = "queue";
  const processed = [];
  workers.push(new Worker(NAME, async (job) => { processed.push(job.data.id); }, { connection: newConn(), concurrency: 3 }));

  const deps = { queue, handlers: { "booking.confirmed": async () => assert.fail("must not run inline") } };
  const results = await Promise.all(Array.from({ length: 10 }, () => enqueueBookingConfirmed({ id: 55, store_id: 1, user_id: 2 }, deps)));
  assert.ok(results.every((r) => r.mode === "queue"));

  assert.ok(await until(() => processed.length >= 1));
  await wait(150);
  assert.deepEqual(processed, [55], "ten enqueues of booking 55 produce exactly one job");
});

test("a failing job is retried with back-off and then succeeds", async () => {
  process.env.QUEUE_MODE = "queue";
  const q = new Queue(`${NAME}-retry`, { connection: newConn(), defaultJobOptions: { attempts: 4, backoff: { type: "fixed", delay: 50 } } });
  let attempts = 0;
  const w = new Worker(`${NAME}-retry`, async () => { attempts += 1; if (attempts < 3) throw new Error("provider down"); }, { connection: newConn() });
  workers.push(w);
  try {
    await dispatch("booking.confirmed", { id: 9 }, { jobId: "retry-9", deps: { queue: q, handlers: { "booking.confirmed": async () => {} } } });
    assert.ok(await until(() => attempts >= 3, 6000));
    assert.equal(attempts, 3, "two failures then one success, no further attempts");
  } finally {
    await q.obliterate({ force: true }).catch(() => {});
    await q.close();
  }
});

test("if the queue is unreachable the job runs inline instead of being lost", async () => {
  process.env.QUEUE_MODE = "queue";
  let ran = 0;
  const brokenQueue = { add: async () => { throw new Error("redis down"); } };
  const out = await dispatch("partner.invoice", { partner_id: 3, date: "2027-01-01" }, {
    deps: { queue: brokenQueue, handlers: { "partner.invoice": async () => { ran += 1; } } },
  });
  assert.deepEqual(out, { mode: "inline", fallback: true });
  assert.equal(ran, 1);
});

test("real producer with Redis unreachable falls back inline quickly instead of hanging", async () => {
  const saved = process.env.REDIS_URL;
  process.env.REDIS_URL = "redis://127.0.0.1:1"; // nothing listens here
  process.env.QUEUE_MODE = "queue";
  process.env.QUEUE_ENQUEUE_TIMEOUT_MS = "1500";
  await closeQueues(); // drop producers cached against the working Redis
  let ran = 0;
  const started = Date.now();
  try {
    const out = await dispatch("partner.invoice", { partner_id: 9, date: "2027-01-02" }, {
      deps: { handlers: { "partner.invoice": async () => { ran += 1; } } },
    });
    assert.deepEqual(out, { mode: "inline", fallback: true });
    assert.equal(ran, 1);
    assert.ok(Date.now() - started < 4000, "dispatch must not hang on a dead Redis");
  } finally {
    process.env.REDIS_URL = saved;
    delete process.env.QUEUE_ENQUEUE_TIMEOUT_MS;
    await closeQueues();
  }
});

test("job ids contain no ':' (BullMQ rejects them) and unknown jobs fail loudly", async () => {
  process.env.QUEUE_MODE = "queue";
  const ids = [];
  const spy = { add: async (name, data, opts) => { ids.push(opts?.jobId); } };
  await enqueueBookingConfirmed({ id: 5, store_id: 1, user_id: 1 }, { queue: spy });
  await enqueuePartnerInvoice({ partner_id: 7, date: "2027-02-03" }, { queue: spy });
  assert.deepEqual(ids, ["booking-confirmed-5", "partner-invoice-7-2027-02-03"]);
  assert.ok(ids.every((id) => !id.includes(":")));
  await assert.rejects(() => dispatch("nope", {}), /Unknown job/);
});
