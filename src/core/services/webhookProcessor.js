import crypto from "crypto";
import { verifyWebhookSignature } from "./razorpayVerify.js";
import { claimWebhookEvent, markWebhookFailed, markWebhookProcessed } from "./webhookEvents.js";

/**
 * Razorpay webhook delivery logic, independent of Express so it can be tested.
 *
 * Contract with Razorpay: HTTP 2xx means "done, do not resend"; anything else makes it retry
 * with back-off for about a day. The previous code answered 200 even when processing threw, so
 * a captured payment hit by a transient DB error was never finalised. Now:
 *   bad signature / bad JSON        -> 400  (never retried into success, a client bug or attack)
 *   not configured                  -> 503  (Razorpay retries after the config is fixed)
 *   duplicate of a finished event   -> 200  (acknowledged, not run again)
 *   handler throws                  -> 500  (recorded as failed, Razorpay retries)
 *   success / event we do not use   -> 200
 */
export async function processWebhook({ rawBody, signature, eventId: headerEventId }, { handlers, secret = process.env.RZ_WEBHOOK_SECRET } = {}) {
    if (!secret) {
        console.error("[Webhook] CRITICAL: RZ_WEBHOOK_SECRET is not configured: payments will not be finalised by webhook");
        return { status: 503, body: { error: "Webhook not configured" } };
    }
    if (!signature) return { status: 400, body: { error: "Missing signature" } };
    if (!Buffer.isBuffer(rawBody) || !verifyWebhookSignature(rawBody, signature, secret)) {
        return { status: 400, body: { error: "Invalid signature" } };
    }

    let payload;
    try {
        payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
        return { status: 400, body: { error: "Invalid JSON" } };
    }

    const event = String(payload?.event || "unknown");
    // Razorpay sends a unique id per event; fall back to a hash of the exact bytes.
    const eventId = String(headerEventId || crypto.createHash("sha256").update(rawBody).digest("hex")).slice(0, 128);

    const claim = await claimWebhookEvent({ eventId, event });
    if (claim.state === "processed") return { status: 200, body: { status: "duplicate" } };
    if (claim.state === "in_progress") return { status: 200, body: { status: "in_progress" } };

    try {
        const handler = handlers?.[event];
        if (handler) await handler(payload);
        else console.log(`[Webhook] Ignoring unhandled event: ${event}`);
        await markWebhookProcessed(eventId);
        return { status: 200, body: { status: "ok" } };
    } catch (error) {
        console.error(`[Webhook] ${event} (${eventId}) failed, asking Razorpay to retry:`, error);
        await markWebhookFailed(eventId, error).catch((e) => console.error("[Webhook] could not record failure:", e));
        return { status: 500, body: { status: "retry" } };
    }
}
