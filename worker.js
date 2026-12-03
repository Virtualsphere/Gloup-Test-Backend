/**
 * Background worker: consumes the Redis queues defined in src/core/queue/jobs.js.
 *
 *   node worker.js
 *
 * Run it as its own container/process (see docker-compose `worker`), separate from the API,
 * so PDF rendering and notification fan-out never compete with request handling.
 * Scale by running more workers or raising WORKER_CONCURRENCY.
 */
import dotenv from "dotenv";
dotenv.config();

import { Worker } from "bullmq";
import { createBullConnection } from "./src/core/queue/connection.js";
import { handlers, QUEUE_DEFAULT, QUEUE_HEAVY } from "./src/core/queue/jobs.js";

const int = (name, fallback) => {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const process_ = (queueName) => async (job) => {
  const handler = handlers[job.name];
  if (!handler) throw new Error(`No handler for job "${job.name}" on ${queueName}`);
  return handler(job.data);
};

const workers = [
  new Worker(QUEUE_DEFAULT, process_(QUEUE_DEFAULT), {
    connection: createBullConnection(),
    concurrency: int("WORKER_CONCURRENCY", 5),
  }),
  // Chromium is heavy: keep PDF jobs to one at a time per worker by default.
  new Worker(QUEUE_HEAVY, process_(QUEUE_HEAVY), {
    connection: createBullConnection(),
    concurrency: int("WORKER_HEAVY_CONCURRENCY", 1),
  }),
];

for (const worker of workers) {
  worker.on("completed", (job) => console.log(`[worker] ${job.name} ${job.id} done`));
  worker.on("failed", (job, error) =>
    console.error(`[worker] ${job?.name} ${job?.id} failed (attempt ${job?.attemptsMade}/${job?.opts?.attempts}):`, error?.message || error)
  );
  worker.on("error", (error) => console.error("[worker] error:", error?.message || error));
}
console.log(`[worker] started (queues: ${QUEUE_DEFAULT}, ${QUEUE_HEAVY})`);

let stopping = false;
const shutdown = async (signal) => {
  if (stopping) return;
  stopping = true;
  console.log(`[worker] ${signal} received, finishing running jobs...`);
  try {
    await Promise.all(workers.map((w) => w.close()));
  } finally {
    process.exit(0);
  }
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
