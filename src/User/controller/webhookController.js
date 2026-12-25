import { userDbController } from "../../core/database/Controller/userDbController.js";
import { partnerDbController } from "../../core/database/Controller/partnerDbController.js";
import { finalizeBookingPayment } from "../../core/services/bookingPaymentService.js";
import { creditTopUpFromCapturedPayment } from "../../core/services/walletTopupService.js";
import { processWebhook } from "../../core/services/webhookProcessor.js";
import {
    applyRefundFailed,
    applyRefundProcessed,
    applyRefundSpeedChanged,
} from "../../core/services/bookingRefundService.js";
import dotenv from "dotenv";
dotenv.config();

/**
 * Razorpay webhook endpoint.
 *
 * Razorpay posts here when payment / subscription events happen. It is the server-to-server safety
 * net that finalises a booking even when the app never calls /paymentsuccess.
 *
 * IMPORTANT: this route must NOT use UserAuthenticate, and the body must stay the raw Buffer
 * (express.raw in app.js) because the HMAC signature is computed over the exact bytes.
 *
 * Delivery semantics (signature check, de-duplication by event id, 500-so-Razorpay-retries on
 * failure) live in core/services/webhookProcessor.js. Every handler below must therefore be
 * idempotent and must THROW on a real failure instead of swallowing it.
 */
export const razorpayWebhook = async (req, res) => {
    const { status, body } = await processWebhook(
        {
            rawBody: req.body,
            signature: req.headers["x-razorpay-signature"],
            eventId: req.headers["x-razorpay-event-id"],
        },
        { handlers }
    );
    return res.status(status).json(body);
};

/**
 * `payment.captured`: the booking becomes paid through the same finalizer the app callback uses
 * (idempotent: whichever of webhook / app arrives first does the work once). An order that is not
 * a booking may be a wallet top-up whose app callback never came.
 */
async function handlePaymentCaptured(payload) {
    const payment = payload.payload?.payment?.entity;
    if (!payment?.order_id) {
        console.warn("[Webhook] payment.captured without an order id, nothing to do");
        return;
    }

    console.log(`[Webhook] payment.captured: order ${payment.order_id}, payment ${payment.id}`);
    const outcome = await finalizeBookingPayment({
        razorpayOrderId: payment.order_id,
        razorpayPaymentId: payment.id,
    });

    if (outcome.result === "not_found") {
        const topUp = await creditTopUpFromCapturedPayment({
            razorpayOrderId: payment.order_id,
            razorpayPaymentId: payment.id,
            amountPaise: payment.amount,
        });
        if (topUp.result === "not_a_topup") {
            console.warn(`[Webhook] No booking or top-up for razorpay order ${payment.order_id}`);
        }
    }
}

/** `payment.failed`: release the slot hold now instead of waiting for the expiry sweep. */
async function handlePaymentFailed(payload) {
    const orderId = payload.payload?.payment?.entity?.order_id;
    if (!orderId) return;

    const appointment = await userDbController.app.getordredetails(orderId);
    if (!appointment || appointment.payment_status !== "pending") return;

    await userDbController.app.releasePendingAppointment({
        appointmentId: appointment.id,
        userId: appointment.user_id,
    });
    console.log(`[Webhook] Appointment ${appointment.id} released after payment failure`);
}

const subscriptionOf = (payload) => payload.payload?.subscription?.entity;

/** `subscription.charged` fires on EVERY successful renewal. Guarded by paid_count, so replays are no-ops. */
async function handleSubscriptionCharged(payload) {
    const sub = subscriptionOf(payload);
    const payment = payload.payload?.payment?.entity;
    if (!sub) return;

    const local = await partnerDbController.app.getSubscriptionByRzpId(sub.id);
    if (!local) {
        console.warn(`[Webhook] No local subscription for ${sub.id}`);
        return;
    }
    if (local.paid_count >= sub.paid_count) {
        console.log(`[Webhook] Cycle ${sub.paid_count} already processed`);
        return;
    }

    await partnerDbController.app.recordSubscriptionCharge({
        subscription_id: local.subscription_id,
        salon_id: local.salon_id,
        rzp_status: sub.status,
        current_start: new Date(sub.current_start * 1000),
        current_end: new Date(sub.current_end * 1000),
        charge_at: sub.charge_at ? new Date(sub.charge_at * 1000) : null,
        paid_count: sub.paid_count,
        payment_id: payment?.id,
        amount: payment ? payment.amount / 100 : local.amount_paid,
    });
    console.log(`[Webhook] Subscription ${sub.id} renewed: cycle ${sub.paid_count}`);
}

const markInactive = (reason) => async (payload) => {
    const sub = subscriptionOf(payload);
    if (!sub?.id) return;
    await partnerDbController.app.markSubscriptionInactive(sub.id, reason);
    console.log(`[Webhook] Subscription ${sub.id} ${reason}: premium cleared`);
};

/** authenticated / activated: only sync the Razorpay status. */
async function syncSubscriptionStatus(payload) {
    const sub = subscriptionOf(payload);
    if (!sub?.id) return;
    await partnerDbController.Models.PartnerSubscriptions.update(
        { rzp_status: sub.status },
        { where: { razorpay_subscription_id: sub.id } }
    );
}

/**
 * Refunds started from the admin panel (core/services/bookingRefundService.js). Each is idempotent:
 * a booking that is already refunded is left alone and the customer's WhatsApp is sent once.
 * Refunds made elsewhere (e.g. by hand on the Razorpay dashboard) aren't linked to a booking and are ignored.
 */
const refundOf = (payload) => payload.payload?.refund?.entity;
const onRefund = (apply) => async (payload) => {
    const refund = refundOf(payload);
    if (!refund?.id) return;
    await apply(refund);
};

export const handlers = {
    "payment.captured": handlePaymentCaptured,
    "payment.failed": handlePaymentFailed,
    "refund.processed": onRefund(applyRefundProcessed),
    "refund.failed": onRefund(applyRefundFailed),
    "refund.speed_changed": onRefund(applyRefundSpeedChanged),
    "subscription.authenticated": syncSubscriptionStatus,
    "subscription.activated": syncSubscriptionStatus,
    "subscription.charged": handleSubscriptionCharged,
    // Razorpay retries a failed debit before halting: that is the grace period (08.5).
    "subscription.pending": markInactive("pending"),
    "subscription.halted": markInactive("halted"),
    "subscription.cancelled": markInactive("cancelled"),
    "subscription.completed": markInactive("completed"),
};
