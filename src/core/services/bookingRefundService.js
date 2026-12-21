import Razorpay from "razorpay";
import { Op } from "sequelize";
import { connection } from "../database/connection.js";
import * as Models from "../database/models/index.js";
import { bookingPaidAmount, closeRefundRequests, isPaidBooking, isWalletPaid } from "../utils/refunds.js";
import { creditUserWallet, walletBookingLabel } from "./walletService.js";
import {
    sendBookingRefundCreditedWhatsApp,
    sendBookingRefundWalletWhatsApp,
    sendBookingRefundWhatsApp,
} from "../utils/whatsappNotification.js";

/**
 * Razorpay refunds started from the admin panel (Bookings V2, Booking Details V2,
 * Refund Requests).
 *
 *   instant  speed "optimum": Razorpay pays the customer within minutes (fee per
 *            refund). The customer gets "refund credited" (gloup_refund_credited)
 *            once Razorpay confirms it, or "refund initiated" if Razorpay fell
 *            back to a normal refund because the bank doesn't support instant.
 *   normal   speed "normal": free, the bank takes 5-7 business days. The customer
 *            gets "refund initiated" (gloup_booking_refund) when the admin starts
 *            it, and nothing else.
 *
 * Lifecycle of appointments.refund_status:
 *   NULL / failed --start--> processing --refund.processed--> processed
 *                                       \--refund.failed----> failed (admin can retry)
 * The booking stays cancelled / completed while processing and becomes
 * status = payment_status = 'refunded' only when Razorpay confirms it. If the
 * webhook never arrives, or Razorpay gave no clear answer when the refund was
 * started, the admin's "Check refund status" (checkRazorpayRefund) settles it.
 *
 *   wallet   no Razorpay call: what the customer paid is credited to their Gloup
 *            wallet at once and the booking is refunded straight away. Works for
 *            Razorpay-paid bookings (credits the exact amount Razorpay received)
 *            and wallet-paid bookings. The customer gets "refund
 *            added to wallet" (gloup_refund_wallet) with their new balance.
 *
 * "Mark refunded" (updateRefundBookingStatus) stays as the manual fallback for
 * refunds done by hand on the Razorpay dashboard.
 */

export const REFUND_SPEEDS = ["instant", "normal"];

export class RefundError extends Error {
    constructor(message) {
        super(message);
        this.name = "RefundError";
        this.statusCode = 400;
    }
}

let defaultClient = null;
const getClient = () => {
    if (!defaultClient) {
        defaultClient = new Razorpay({ key_id: process.env.RZ_PAY_ID, key_secret: process.env.RZ_PAY_KEY });
    }
    return defaultClient;
};

const REFUNDABLE_STATUSES = ["cancelled", "completed"];

const paiseToRupees = (paise) => Math.round(Number(paise) || 0) / 100;

/** The Razorpay SDK rejects with { statusCode, error: { code, description } }. */
const razorpayErrorMessage = (error) =>
    String(
        error?.error?.description ||
        error?.description ||
        error?.message ||
        "Razorpay could not start the refund"
    ).slice(0, 255);

/**
 * Did Razorpay clearly refuse the request (4xx)? A dropped connection or a 5xx is
 * not an answer: the refund may have been made. The SDK throws a TypeError with no
 * statusCode when there was no response.
 */
const isRazorpayRefusal = (error) => Number(error?.statusCode) >= 400 && Number(error?.statusCode) < 500;

/** The bank reference customers trace a refund with (ARN for cards, RRN / UTR for UPI). */
const bankReference = (refund) => {
    const a = refund?.acquirer_data || {};
    return String(a.arn || a.rrn || a.utr || refund?.id || "").slice(0, 100) || null;
};

/**
 * Claim the customer's refund WhatsApp so it is sent at most once, however many
 * times the webhook is delivered. Returns true for the one caller that may send.
 */
async function claimNotice(bookingId, notice) {
    const [updated] = await Models.appointments.update(
        { refund_notice: notice },
        { where: { id: bookingId, refund_notice: null } }
    );
    return updated === 1;
}

/** "Refund initiated, 5-7 business days" - once per booking. */
async function notifyInitiated(bookingId, amount) {
    if (await claimNotice(bookingId, "initiated")) {
        const sent = await sendBookingRefundWhatsApp(bookingId, amount);
        if (!sent) console.warn(`[Refund] booking ${bookingId}: "refund initiated" WhatsApp was not accepted by MSG91`);
    }
}

/** "Refund credited" with the bank reference - once per booking. */
async function notifyCredited(bookingId, amount, reference) {
    if (await claimNotice(bookingId, "credited")) {
        const sent = await sendBookingRefundCreditedWhatsApp(bookingId, amount, reference);
        if (!sent) console.warn(`[Refund] booking ${bookingId}: "refund credited" WhatsApp was not accepted by MSG91`);
    }
}

/**
 * Start a Razorpay refund of the full captured amount.
 *
 * @returns {Promise<{status: "processing"|"processed", speed: string, amount: number, refundId: string}>}
 * @throws RefundError with a message for the admin (rules, or Razorpay's own reason)
 */
export async function startRazorpayRefund({ bookingId, speed, adminId = null }, { client = null } = {}) {
    if (!REFUND_SPEEDS.includes(speed)) throw new RefundError("Choose an instant or a normal refund");

    const booking = await Models.appointments.findOne({ where: { id: bookingId }, raw: true });
    if (!booking) throw new RefundError("Booking not found");
    if (booking.status === "refunded" || booking.refund_status === "processed") {
        throw new RefundError("This booking is already refunded");
    }
    if (booking.refund_status === "processing") {
        throw new RefundError("A refund for this booking is already in progress");
    }
    if (!REFUNDABLE_STATUSES.includes(booking.status)) {
        throw new RefundError("Only cancelled or completed bookings can be refunded");
    }
    if (!isPaidBooking(booking)) throw new RefundError("Payment not completed, refund not allowed");
    if (isWalletPaid(booking) || !booking.payment_id) {
        throw new RefundError("This booking was not paid through Razorpay - use Mark refunded to refund it");
    }

    // Lock first, so a double click or two admins can't start two refunds.
    const [claimed] = await Models.appointments.update(
        {
            refund_status: "processing",
            refund_speed: speed,
            refund_error: null,
            refund_requested_at: new Date(),
            refunded_by: adminId,
        },
        {
            where: {
                id: bookingId,
                status: REFUNDABLE_STATUSES,
                // Not IN (NULL, 'failed'): IN never matches NULL.
                [Op.or]: [{ refund_status: null }, { refund_status: "failed" }],
            },
        }
    );
    if (claimed !== 1) throw new RefundError("A refund for this booking is already in progress");

    let refund;
    try {
        // No amount: Razorpay refunds everything that is left on the payment, so
        // it can never refund more than the customer paid.
        refund = await (client || getClient()).payments.refund(booking.payment_id, {
            speed: speed === "instant" ? "optimum" : "normal",
            receipt: `booking_${bookingId}`,
            notes: { booking_id: String(bookingId), source: "admin_panel" },
        });
    } catch (error) {
        if (!isRazorpayRefusal(error)) {
            // Stays "processing", so it can't be refunded a second time meanwhile.
            console.error(`[Refund] no clear answer from Razorpay for booking ${bookingId}, left processing:`, error?.error || error);
            throw new RefundError(
                "Razorpay didn't give a clear answer, so the refund may or may not have started. The booking stays on Refunding - use Check refund status in a few minutes"
            );
        }
        const message = razorpayErrorMessage(error);
        console.error(`[Refund] Razorpay refused the refund for booking ${bookingId}:`, error?.error || error);
        await Models.appointments.update(
            { refund_status: "failed", refund_error: message },
            { where: { id: bookingId, refund_status: "processing" } }
        );
        throw new RefundError(message);
    }

    const amount = paiseToRupees(refund?.amount);
    await Models.appointments.update(
        { razorpay_refund_id: refund?.id || null, refund_amount: amount || null },
        { where: { id: bookingId } }
    );
    // The open refund request is handled now; the booking itself shows the progress.
    await closeRefundRequests(bookingId);

    // A normal refund: the only message the customer gets, sent now.
    if (speed === "normal") await notifyInitiated(bookingId, amount);

    // Razorpay sometimes answers an instant refund as already processed.
    if (refund?.status === "processed") {
        await applyRefundProcessed(refund);
        return { status: "processed", speed: refund.speed_processed || speed, amount, refundId: refund.id };
    }
    return { status: "processing", speed, amount, refundId: refund?.id };
}

/** 349 -> "349", 85.954 -> "85.95": how amounts read in the WhatsApp messages. */
const plainAmount = (value) => String(Math.round((Number(value) || 0) * 100) / 100);

/**
 * The exact amount (rupees) Razorpay received for a payment. The booking only
 * holds whole rupees (amount, discounted_amount), so a percentage discount would
 * make a recalculated total a few paise off. Also refuses a payment that was
 * already refunded on Razorpay, so the customer isn't paid twice.
 */
async function razorpayPaidAmount(paymentId, client) {
    let payment;
    try {
        payment = await (client || getClient()).payments.fetch(paymentId);
    } catch (error) {
        console.error(`[Refund] could not fetch Razorpay payment ${paymentId}:`, error?.error || error);
        // Only an error Razorpay answered with has a description; without one it couldn't be reached.
        const reason = error?.error?.description;
        throw new RefundError(
            reason
                ? `Couldn't confirm the payment with Razorpay: ${reason}. Nothing was refunded`
                : "Couldn't confirm the payment with Razorpay, nothing was refunded. Please try again"
        );
    }
    if (payment?.status === "refunded" || Number(payment?.amount_refunded) > 0) {
        throw new RefundError(
            `₹${plainAmount(paiseToRupees(payment.amount_refunded))} of this payment was already refunded on Razorpay, so it can't be refunded to the wallet`
        );
    }
    if (payment?.status !== "captured") {
        throw new RefundError(`This payment is "${payment?.status || "unknown"}" on Razorpay, not captured, so it can't be refunded`);
    }
    return paiseToRupees(payment.amount);
}

/**
 * Refund a booking to the customer's Gloup wallet: what they paid is credited at
 * once, in the same transaction that marks the booking refunded, so it can never
 * be credited twice. Razorpay-paid: the exact amount Razorpay received. Otherwise
 * (paid from the wallet): discounted amount + GST + platform fee.
 *
 * @returns {Promise<{amount: number, walletBalance: number}>}
 * @throws RefundError with a message for the admin
 */
export async function refundToWallet({ bookingId, adminId = null }, { client = null } = {}) {
    const booking = await Models.appointments.findOne({ where: { id: bookingId }, raw: true });
    if (!booking) throw new RefundError("Booking not found");
    if (booking.status === "refunded" || booking.refund_status === "processed") {
        throw new RefundError("This booking is already refunded");
    }
    if (booking.refund_status === "processing") {
        throw new RefundError("A Razorpay refund is already in progress for this booking");
    }
    if (!REFUNDABLE_STATUSES.includes(booking.status)) {
        throw new RefundError("Only cancelled or completed bookings can be refunded");
    }
    if (!isPaidBooking(booking)) throw new RefundError("Payment not completed, refund not allowed");
    if (!booking.user_id) throw new RefundError("This booking has no customer account to credit");

    const amount = booking.payment_id
        ? await razorpayPaidAmount(booking.payment_id, client)
        : bookingPaidAmount(booking);
    if (!(amount > 0)) throw new RefundError("Nothing was paid for this booking");

    const t = await connection.transaction();
    try {
        // Guarded on the status, so a double click or a Razorpay refund started
        // at the same moment can't refund twice.
        const [updated] = await Models.appointments.update(
            {
                status: "refunded",
                payment_status: "refunded",
                refund_status: "processed",
                refund_method: "wallet",
                refund_speed: null,
                refund_amount: amount,
                refund_reference: null,
                refund_error: null,
                refund_notice: "wallet",
                refunded_at: new Date(),
                refunded_by: adminId,
            },
            {
                where: {
                    id: bookingId,
                    status: REFUNDABLE_STATUSES,
                    [Op.or]: [{ refund_status: null }, { refund_status: { [Op.ne]: "processing" } }],
                },
                transaction: t,
            }
        );
        if (updated !== 1) throw new RefundError("This booking is already refunded or a refund is in progress");

        await creditUserWallet({
            userId: booking.user_id,
            amount,
            description: await walletBookingLabel("Refund", booking.store_id, bookingId, t),
            transaction: t,
        });
        await closeRefundRequests(bookingId, t);
        await t.commit();
    } catch (error) {
        await t.rollback().catch(() => {});
        throw error;
    }

    const user = await Models.User.findOne({ where: { id: booking.user_id }, attributes: ["wallet"], raw: true });
    const walletBalance = Number(user?.wallet) || 0;

    const sent = await sendBookingRefundWalletWhatsApp(bookingId, plainAmount(amount), plainAmount(walletBalance));
    if (!sent) console.warn(`[Refund] booking ${bookingId}: "refund added to wallet" WhatsApp was not accepted by MSG91`);

    return { amount, walletBalance };
}

/** Booking a Razorpay refund entity belongs to: by refund id, else by the notes we sent. */
async function findRefundBooking(refund) {
    if (refund?.id) {
        const byId = await Models.appointments.findOne({ where: { razorpay_refund_id: refund.id }, raw: true });
        if (byId) return byId;
    }
    // The refund call may have timed out after Razorpay created it, so the id
    // was never saved. Our notes carry the booking id; the payment id must match.
    const noteId = Number(refund?.notes?.booking_id);
    if (Number.isInteger(noteId) && noteId > 0) {
        const byNote = await Models.appointments.findOne({ where: { id: noteId }, raw: true });
        if (byNote && byNote.payment_id && byNote.payment_id === refund.payment_id) return byNote;
    }
    return null;
}

/**
 * refund.processed webhook (and an instant refund Razorpay answered as processed).
 * Idempotent: a booking that is already refunded is left alone.
 */
export async function applyRefundProcessed(refund) {
    const booking = await findRefundBooking(refund);
    if (!booking) {
        console.log(`[Refund] refund.processed ${refund?.id}: not a refund started from the admin panel, ignored`);
        return { result: "not_found" };
    }
    if (booking.status === "refunded" && booking.refund_status === "processed") return { result: "already_processed" };

    const amount = paiseToRupees(refund.amount) || Number(booking.refund_amount) || 0;
    const reference = bankReference(refund);
    const speedProcessed = refund.speed_processed === "instant" ? "instant" : "normal";

    const t = await connection.transaction();
    try {
        const [updated] = await Models.appointments.update(
            {
                status: "refunded",
                payment_status: "refunded",
                refund_status: "processed",
                refund_speed: speedProcessed,
                refund_method: "razorpay",
                refund_amount: amount,
                refund_reference: reference,
                razorpay_refund_id: refund.id,
                refund_error: null,
                refunded_at: new Date(),
            },
            { where: { id: booking.id, status: REFUNDABLE_STATUSES }, transaction: t }
        );
        if (updated !== 1) {
            // Marked refunded by hand meanwhile, or no longer refundable.
            await t.rollback();
            console.warn(`[Refund] refund.processed ${refund.id}: booking ${booking.id} is ${booking.status}, left as it is`);
            return { result: "skipped" };
        }
        await closeRefundRequests(booking.id, t);
        await t.commit();
    } catch (error) {
        await t.rollback().catch(() => {});
        throw error; // the webhook answers 500 and Razorpay retries
    }

    if (speedProcessed === "instant") await notifyCredited(booking.id, amount, reference);
    else await notifyInitiated(booking.id, amount); // instant fell back to normal (no-op for a normal refund)
    return { result: "processed" };
}

/** refund.speed_changed: an instant refund fell back to normal - tell the customer 5-7 days now. */
export async function applyRefundSpeedChanged(refund) {
    const booking = await findRefundBooking(refund);
    if (!booking || booking.refund_status !== "processing") return { result: "ignored" };
    if (refund.speed_processed !== "normal") return { result: "ignored" };

    await Models.appointments.update({ refund_speed: "normal" }, { where: { id: booking.id, refund_status: "processing" } });
    await notifyInitiated(booking.id, paiseToRupees(refund.amount) || Number(booking.refund_amount) || 0);
    return { result: "normal" };
}

/** refund.failed: show Razorpay's reason on the booking; the admin can retry. */
export async function applyRefundFailed(refund) {
    const booking = await findRefundBooking(refund);
    if (!booking) return { result: "not_found" };
    if (booking.status === "refunded" || booking.refund_status === "processed") return { result: "already_processed" };

    const reason = String(
        refund?.error_description ||
        refund?.error?.description ||
        refund?.notes?.failure_reason ||
        "Razorpay could not complete this refund"
    ).slice(0, 255);
    await Models.appointments.update(
        { refund_status: "failed", refund_error: reason },
        { where: { id: booking.id, refund_status: "processing" } }
    );
    console.warn(`[Refund] refund ${refund?.id} for booking ${booking.id} failed: ${reason}`);
    return { result: "failed" };
}

// How long after starting a refund Razorpay must have no trace of it before it
// is treated as never made (and the admin may start it again).
const REFUND_MISSING_AFTER_MS = 5 * 60 * 1000;

/**
 * "Check refund status": ask Razorpay about a refund that is still processing and
 * apply what it says, exactly as the webhook would have.
 *
 * @returns {Promise<{status: "processed"|"failed"|"pending"|"not_started", reason?: string}>}
 * @throws RefundError with a message for the admin
 */
export async function checkRazorpayRefund({ bookingId }, { client = null } = {}) {
    const booking = await Models.appointments.findOne({ where: { id: bookingId }, raw: true });
    if (!booking) throw new RefundError("Booking not found");
    // The webhook may have settled it since the page was loaded.
    if (booking.status === "refunded") return { status: "processed" };
    if (booking.refund_status !== "processing" || !booking.payment_id) {
        throw new RefundError("No Razorpay refund is in progress for this booking");
    }

    let items;
    try {
        items = (await (client || getClient()).payments.fetchMultipleRefund(booking.payment_id, { count: 100 }))?.items;
    } catch (error) {
        console.error(`[Refund] could not check the refund of booking ${bookingId}:`, error?.error || error);
        const reason = error?.error?.description;
        throw new RefundError(
            reason ? `Couldn't check the refund with Razorpay: ${reason}` : "Couldn't reach Razorpay. Please try again"
        );
    }
    if (!Array.isArray(items)) throw new RefundError("Couldn't read Razorpay's answer. Please try again");

    // The refund we saved, else the one carrying our booking id in its notes (its
    // id was never saved): one that didn't fail first, then the latest.
    const refund =
        items.find((r) => booking.razorpay_refund_id && r.id === booking.razorpay_refund_id && r.status !== "failed") ||
        items
            .filter((r) => r.id === booking.razorpay_refund_id || String(r.notes?.booking_id) === String(bookingId))
            .sort((a, b) => (a.status === "failed") - (b.status === "failed") || Number(b.created_at) - Number(a.created_at))[0];

    const startedAt = new Date(booking.refund_requested_at || 0).getTime();

    // A failed refund from an earlier try says nothing about the one just started.
    const isEarlierTry =
        refund?.status === "failed" &&
        refund.id !== booking.razorpay_refund_id &&
        Number(refund.created_at) * 1000 < startedAt - 60 * 1000;

    if (!refund || isEarlierTry) {
        if (Date.now() - startedAt < REFUND_MISSING_AFTER_MS) {
            throw new RefundError("Razorpay doesn't show this refund yet. Check again in a few minutes");
        }
        const reason = "Razorpay has no record of this refund, so it was never made";
        await Models.appointments.update(
            { refund_status: "failed", refund_error: reason },
            { where: { id: bookingId, refund_status: "processing" } }
        );
        return { status: "not_started", reason };
    }

    if (refund.status === "processed") {
        await applyRefundProcessed(refund);
        return { status: "processed" };
    }
    if (refund.status === "failed") {
        await applyRefundFailed(refund);
        return { status: "failed" };
    }

    // Still pending: save what the lost answer would have told us.
    const amount = paiseToRupees(refund.amount);
    await Models.appointments.update(
        { razorpay_refund_id: refund.id, refund_amount: amount || null },
        { where: { id: bookingId, refund_status: "processing" } }
    );
    await closeRefundRequests(bookingId);
    if (booking.refund_speed === "normal") await notifyInitiated(bookingId, amount);
    else await applyRefundSpeedChanged(refund); // only acts if it fell back to normal
    return { status: "pending" };
}
