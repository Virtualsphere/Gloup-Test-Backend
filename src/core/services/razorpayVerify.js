import crypto from "crypto";
import Razorpay from "razorpay";

/**
 * Payment verification for Razorpay Checkout callbacks.
 *
 * The app used to send `razorpay_signature` and the server stored it without
 * ever checking it, so anyone could mark their own pending order as paid.
 * Checkout's signature is HMAC_SHA256(`${order_id}|${payment_id}`, key_secret).
 */

let defaultClient = null;
const getClient = () => {
    if (!defaultClient) {
        defaultClient = new Razorpay({ key_id: process.env.RZ_PAY_ID, key_secret: process.env.RZ_PAY_KEY });
    }
    return defaultClient;
};

const safeEqualHex = (a, b) => {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const ba = Buffer.from(a, "utf8");
    const bb = Buffer.from(b, "utf8");
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

export function computeCheckoutSignature(orderId, paymentId, secret = process.env.RZ_PAY_KEY) {
    return crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
}

export function verifyCheckoutSignature({ orderId, paymentId, signature, secret = process.env.RZ_PAY_KEY }) {
    if (!orderId || !paymentId || !signature || !secret) return false;
    return safeEqualHex(computeCheckoutSignature(orderId, paymentId, secret), String(signature));
}

/** Timing-safe check for webhook bodies (HMAC of the raw bytes with the webhook secret). */
export function verifyWebhookSignature(rawBody, signature, secret = process.env.RZ_WEBHOOK_SECRET) {
    if (!rawBody || !signature || !secret) return false;
    const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    return safeEqualHex(expected, String(signature));
}

/**
 * Decide whether a payment really happened for `orderId`.
 *   1. Valid Checkout signature -> yes.
 *   2. Otherwise (some SDK versions / payment modes omit it) ask Razorpay for the
 *      payment and require: same order, captured/authorized, amount >= expected.
 *   3. Anything else -> no.
 *
 * @returns {Promise<{ok: boolean, via?: "signature"|"api", amountPaise?: number, reason?: string}>}
 */
export async function verifyPayment({ orderId, paymentId, signature, expectedAmountPaise = null, client = null }) {
    if (!orderId) return { ok: false, reason: "missing order id" };

    if (paymentId && signature && verifyCheckoutSignature({ orderId, paymentId, signature })) {
        return { ok: true, via: "signature" };
    }
    if (!paymentId) return { ok: false, reason: "missing payment id" };

    try {
        const payment = await (client || getClient()).payments.fetch(paymentId);
        if (!payment) return { ok: false, reason: "payment not found" };
        if (payment.order_id !== orderId) return { ok: false, reason: "payment belongs to another order" };
        if (!["captured", "authorized"].includes(payment.status)) {
            return { ok: false, reason: `payment status is ${payment.status}` };
        }
        if (expectedAmountPaise !== null && expectedAmountPaise !== undefined && Number(payment.amount) < Number(expectedAmountPaise)) {
            return { ok: false, reason: "paid amount is lower than the order amount" };
        }
        return { ok: true, via: "api", amountPaise: Number(payment.amount) };
    } catch (error) {
        return { ok: false, reason: `could not verify with Razorpay: ${error?.error?.description || error?.message || error}` };
    }
}
