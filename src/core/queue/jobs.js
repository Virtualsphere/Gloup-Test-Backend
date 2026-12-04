import { Queue } from "bullmq";
import { createBullConnection } from "./connection.js";

/**
 * Background jobs.
 *
 * Why: booking confirmation (push + WhatsApp) and invoice PDFs used to run inside the API
 * request / process, so a slow provider held a request open and Chromium (Puppeteer) shared
 * CPU and memory with the users' API.
 *
 * QUEUE_MODE=inline (default)  run the job right away in this process, exactly as before.
 * QUEUE_MODE=queue             enqueue to Redis; the separate worker process (`node worker.js`)
 *                              runs it with retries and back-off.
 *
 * If enqueueing fails (Redis down) the job runs inline, so a notification is never lost to a
 * queue outage. Job ids are deterministic, so enqueueing the same booking twice is a no-op.
 */

export const QUEUE_DEFAULT = "gloup-jobs";
export const QUEUE_HEAVY = "gloup-heavy"; // Puppeteer / PDF work, low concurrency

export const queueMode = () => (process.env.QUEUE_MODE === "queue" ? "queue" : "inline");

const JOB_OPTIONS = {
    attempts: 5,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 7 * 24 * 3600 },
};

const ROUTING = {
    "booking.confirmed": QUEUE_DEFAULT,
    "partner.invoice": QUEUE_HEAVY,
};

// Handlers are imported lazily so merely importing this module stays cheap (no
// Firebase / DB controller initialisation) until a job actually runs.
export const handlers = {
    "booking.confirmed": async ({ id, store_id, user_id }) => {
        const { sendBookingConfirmedNotifications } = await import("../utils/bookingNotifications.js");
        const { sendBookingConfirmedWhatsApp } = await import("../utils/whatsappNotification.js");
        // Both are de-duplicated per appointment (Redis lock), so a retry cannot double-send.
        await sendBookingConfirmedNotifications({ id, store_id, user_id });
        await sendBookingConfirmedWhatsApp(id);
    },
    "partner.invoice": async (data) => {
        const { sendPartnerInvoice } = await import("./handlers/partnerInvoice.js");
        const { sent } = await sendPartnerInvoice(data);
        if (!sent) console.warn(`[Job partner.invoice] WhatsApp skipped partner ${data.partner_id}`);
    },
};

const ENQUEUE_TIMEOUT_MS = () => Number(process.env.QUEUE_ENQUEUE_TIMEOUT_MS) || 2000;

// Backstop: never let a stuck Redis hold the caller (a booking confirmation) open.
const withTimeout = (promise, ms, what) => {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const queues = new Map();
const getQueue = (name) => {
    if (!queues.has(name)) {
        const connection = createBullConnection({ producer: true });
        // A Redis error must not crash the API: the enqueue fails and dispatch() falls back inline.
        connection.on("error", (error) => console.error(`[queue] redis error (${name}):`, error?.message || error));
        queues.set(name, { queue: new Queue(name, { connection, defaultJobOptions: JOB_OPTIONS }), connection });
    }
    return queues.get(name).queue;
};

/**
 * @param {string} name        job name (key of `handlers`)
 * @param {object} data        JSON-serialisable payload
 * @param {object} [opts]
 * @param {string} [opts.jobId]  deterministic id (no ':' allowed by BullMQ)
 * @param {object} [opts.deps]   test seam: { queue, handlers }
 * @returns {Promise<{mode: "queue"|"inline", fallback?: boolean}>}
 */
export async function dispatch(name, data, { jobId, deps = {} } = {}) {
    const run = (deps.handlers || handlers)[name];
    if (!run) throw new Error(`Unknown job: ${name}`);

    if (queueMode() === "queue") {
        try {
            const queue = deps.queue || getQueue(ROUTING[name] || QUEUE_DEFAULT);
            await withTimeout(queue.add(name, data, jobId ? { jobId } : undefined), ENQUEUE_TIMEOUT_MS(), `enqueue ${name}`);
            return { mode: "queue" };
        } catch (error) {
            console.error(`[queue] could not enqueue ${name}, running inline:`, error?.message || error);
            await run(data);
            return { mode: "inline", fallback: true };
        }
    }

    await run(data);
    return { mode: "inline" };
}

export const enqueueBookingConfirmed = (appointment, deps) =>
    dispatch(
        "booking.confirmed",
        { id: appointment.id, store_id: appointment.store_id, user_id: appointment.user_id },
        { jobId: `booking-confirmed-${appointment.id}`, deps }
    );

export const enqueuePartnerInvoice = ({ partner_id, date }, deps) =>
    dispatch("partner.invoice", { partner_id, date }, { jobId: `partner-invoice-${partner_id}-${date}`, deps });

export async function closeQueues() {
    await Promise.all(
        [...queues.values()].map(async ({ queue, connection }) => {
            // A dead Redis would make a graceful close wait forever: bound it, then hang up.
            await withTimeout(queue.close(), 2000, "queue close").catch(() => {});
            connection.disconnect();
        })
    );
    queues.clear();
}
