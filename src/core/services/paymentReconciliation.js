import Razorpay from "razorpay";
import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";
import redisClient from "../database/redisClient.js";
import { finalizeBookingPayment } from "./bookingPaymentService.js";
import { creditTopUpFromCapturedPayment } from "./walletTopupService.js";
import { pruneWebhookEvents } from "./webhookEvents.js";

/**
 * Hourly safety sweep: money that Razorpay captured but we never recorded.
 *
 * How that happens: the app dies right after paying and the webhook was lost, delayed beyond the
 * 5 minute slot hold, or failed all its retries. Without this, the customer has paid for nothing.
 *
 * For each unresolved booking / wallet top-up older than the hold window (and younger than 24h) we
 * ask Razorpay for the order's payments; a captured one is finalised through the SAME idempotent
 * code the webhook uses. Checked orders are remembered in Redis so a busy hour does not hammer
 * the Razorpay API.
 */

let defaultClient = null;
const getClient = () => {
    if (!defaultClient) {
        defaultClient = new Razorpay({ key_id: process.env.RZ_PAY_ID, key_secret: process.env.RZ_PAY_KEY });
    }
    return defaultClient;
};

const q = (sql, replacements) => connection.query(sql, { replacements, type: Sequelize.QueryTypes.SELECT });
const RECHECK_AFTER_SECONDS = 30 * 60;

async function alreadyChecked(kind, id) {
    if (!redisClient?.isOpen) return false;
    try {
        // SET NX: the first caller claims the slot, so a recently checked order is skipped.
        const claimed = await redisClient.set(`recon:${kind}:${id}`, "1", { NX: true, EX: RECHECK_AFTER_SECONDS });
        return claimed !== "OK";
    } catch {
        return false;
    }
}

const capturedPayment = (items = []) => items.find((p) => p.status === "captured");

/**
 * @returns {Promise<{checked: number, finalized: number, topups: number, errors: number}>}
 */
export async function reconcilePayments({ client = null, limit = 200, finalize = finalizeBookingPayment } = {}) {
    const razorpay = client || getClient();
    const stats = { checked: 0, finalized: 0, topups: 0, errors: 0 };

    // Bookings still unpaid (or auto-cancelled by the expiry sweep) after the hold window.
    const bookings = await q(
        `SELECT id, razorpay_id FROM appointments
         WHERE payment_status IN ('pending', 'failed') AND razorpay_id IS NOT NULL
           AND created_at < NOW() - INTERVAL 6 MINUTE AND created_at > NOW() - INTERVAL 24 HOUR
         ORDER BY id DESC LIMIT :limit`,
        { limit }
    );
    for (const { id, razorpay_id } of bookings) {
        if (await alreadyChecked("appt", id)) continue;
        stats.checked += 1;
        try {
            const payment = capturedPayment((await razorpay.orders.fetchPayments(razorpay_id))?.items);
            if (!payment) continue;
            const out = await finalize({ razorpayOrderId: razorpay_id, razorpayPaymentId: payment.id });
            if (out.result === "paid" || out.result === "late_unavailable") stats.finalized += 1;
        } catch (error) {
            stats.errors += 1;
            console.error(`[reconcile] booking ${id} failed:`, error?.error?.description || error?.message || error);
        }
    }

    // Wallet top-ups whose app callback never arrived.
    const topups = await q(
        `SELECT id, razorpay_order_id FROM wallet_topups
         WHERE status = 'created' AND created_at < NOW() - INTERVAL 6 MINUTE AND created_at > NOW() - INTERVAL 24 HOUR
         ORDER BY id DESC LIMIT :limit`,
        { limit }
    );
    for (const { id, razorpay_order_id } of topups) {
        if (await alreadyChecked("topup", id)) continue;
        stats.checked += 1;
        try {
            const payment = capturedPayment((await razorpay.orders.fetchPayments(razorpay_order_id))?.items);
            if (!payment) continue;
            const out = await creditTopUpFromCapturedPayment({
                razorpayOrderId: razorpay_order_id,
                razorpayPaymentId: payment.id,
                amountPaise: payment.amount,
            });
            if (out.result === "credited") stats.topups += 1;
        } catch (error) {
            stats.errors += 1;
            console.error(`[reconcile] top-up ${id} failed:`, error?.error?.description || error?.message || error);
        }
    }

    await pruneWebhookEvents().catch((error) => console.warn("[reconcile] prune failed:", error?.message || error));
    return stats;
}
