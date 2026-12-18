import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";
import * as Models from "../database/models/index.js";
import { syncUserLoyaltyStatus } from "./loyalty.js";
import { SLOT_OCCUPANCY_SQL } from "./slotOccupancy.js";
import { creditStoreWallet, debitUserWallet, walletBookingLabel } from "./walletService.js";
import { invalidateUserCacheAfter } from "../utils/userCache.js";

const PAID = ["success", "sucssess"];
const q = (sql, replacements, transaction, type = Sequelize.QueryTypes.SELECT) =>
    connection.query(sql, { replacements, transaction, type });
const affected = (r) => (Array.isArray(r) ? Number(r[1] ?? r[0] ?? 0) : Number(r ?? 0));

/**
 * The single place a booking becomes paid.
 *
 * Before this, three code paths (Razorpay webhook, `/v2/paymentsuccess`,
 * `/paymentsucssess`) each did a different subset of the work. Which one ran
 * first decided whether the salon wallet was credited, the user's
 * `paid_booking_count` (tier pricing, welcome offer) was bumped and the coupon
 * was recorded. Now all three call this and get the same, idempotent result.
 *
 * Idempotency: the appointment row is locked and flipped by a conditional
 * UPDATE; only the caller that flips it performs the side effects.
 *
 * @param {object} p
 * @param {string} p.razorpayOrderId
 * @param {string} [p.razorpayPaymentId]
 * @param {string} [p.razorpaySignature]
 * @param {number|string} [p.userId]  when set, the order must belong to this user
 * @param {object} [deps]             injectable for tests
 * @returns {Promise<{result: "paid"|"already_paid"|"already_refunded"|"not_found"|"late_unavailable", appointment?: object}>}
 */
export async function finalizeBookingPayment(
    { razorpayOrderId, razorpayPaymentId = null, razorpaySignature = null, userId = null },
    deps = {}
) {
    const getSlotCapacity = deps.getSlotCapacity || defaultSlotCapacity;
    const onBooked = deps.onBooked || defaultOnBooked;

    const t = await connection.transaction();
    let appointment;
    let outcome;
    try {
        const rows = await q(
            "SELECT * FROM `appointments` WHERE `razorpay_id` = :rid LIMIT 1 FOR UPDATE",
            { rid: razorpayOrderId },
            t
        );
        appointment = rows[0];
        if (!appointment || (userId !== null && userId !== undefined && String(appointment.user_id) !== String(userId))) {
            await t.rollback();
            return { result: "not_found" };
        }
        if (PAID.includes(appointment.payment_status)) {
            await t.rollback();
            return { result: "already_paid", appointment };
        }
        // A replayed confirmation must not turn a refunded booking back into a paid one.
        if (appointment.payment_status === "refunded" || appointment.status === "refunded") {
            await t.rollback();
            return { result: "already_refunded", appointment };
        }

        // A payment can land after the 5 minute hold expired (the expiry job
        // cancelled the row and released the slot). Re-book only if the slot is
        // still free; otherwise keep the money visible as "cancelled + paid" so
        // an admin refund (which only needs a paid booking) can return it.
        let finalStatus = "booked";
        if (appointment.status === "cancelled" && appointment.slot_id) {
            await q("SELECT `id` FROM `Slots` WHERE `id` = :id FOR UPDATE", { id: appointment.slot_id }, t);
            const capacity = await getSlotCapacity(appointment.store_id, t);
            const [{ cnt }] = await q(
                `SELECT COUNT(id) AS cnt FROM appointments
                 WHERE store_id = :store AND slot_id = :slot AND DATE(booking_date) = DATE(:date) AND id <> :id
                   AND ${SLOT_OCCUPANCY_SQL}`,
                { store: appointment.store_id, slot: appointment.slot_id, date: appointment.booking_date, id: appointment.id },
                t
            );
            if (Number(cnt) >= capacity) finalStatus = "cancelled";
        }

        const flipped = affected(
            await q(
                `UPDATE appointments
                 SET payment_status = 'success', status = :status, payment_id = :pid, razorpay_signature = :sig, updated_at = NOW()
                 WHERE id = :id AND payment_status NOT IN ('success','sucssess','refunded')`,
                { status: finalStatus, pid: razorpayPaymentId || null, sig: razorpaySignature || null, id: appointment.id },
                t,
                Sequelize.QueryTypes.UPDATE
            )
        );
        if (flipped !== 1) {
            await t.rollback();
            return { result: "already_paid", appointment };
        }

        if (finalStatus === "booked") {
            const walletUsed = Math.round((Number(appointment.wallet_used) || 0) * 100) / 100;
            if (walletUsed > 0 && appointment.user_id) {
                await debitUserWallet({
                    userId: appointment.user_id,
                    amount: walletUsed,
                    description: await walletBookingLabel("Paid", appointment.store_id, appointment.id, t),
                    transaction: t,
                });
            }
            if (appointment.user_id) {
                await q("UPDATE `User` SET `paid_booking_count` = IFNULL(`paid_booking_count`, 0) + 1 WHERE `id` = :u", { u: appointment.user_id }, t, Sequelize.QueryTypes.UPDATE);
                await syncUserLoyaltyStatus(appointment.user_id, t);
            }
            await q("UPDATE `Store` SET `total_booking_count` = IFNULL(`total_booking_count`, 0) + 1 WHERE `id` = :s", { s: appointment.store_id }, t, Sequelize.QueryTypes.UPDATE);

            if (appointment.is_discounted && appointment.discount_id && appointment.user_id) {
                // One row per successful redeemed booking: this is what makes a
                // limit of 2 or 3 uses enforceable (the old code stopped at 1).
                await Models.UsedCoupons.create({ coupon_id: appointment.discount_id, user_id: appointment.user_id }, { transaction: t });
            }
            if (Number(appointment.amount) > 0) {
                await creditStoreWallet({ storeId: appointment.store_id, amount: appointment.amount, transaction: t });
            }
            outcome = "paid";
        } else {
            console.warn(`[PaymentFinalize] late payment for appointment ${appointment.id}: slot taken, left as cancelled+paid for refund`);
            outcome = "late_unavailable";
        }
        await invalidateUserCacheAfter(t, appointment.user_id);
        await t.commit();
    } catch (error) {
        await t.rollback().catch(() => {});
        throw error;
    }

    const finalAppointment = { ...appointment, payment_status: "success", status: outcome === "paid" ? "booked" : "cancelled" };
    if (outcome === "paid") {
        // Notifications must never fail the payment.
        try {
            await onBooked(finalAppointment);
        } catch (error) {
            console.error("[PaymentFinalize] onBooked failed (non-fatal):", error);
        }
    }
    return { result: outcome, appointment: finalAppointment };
}

async function defaultSlotCapacity(storeId, transaction) {
    const sub = await Models.StoreSubscription.findOne({
        where: { store_id: storeId, status: "active", type: "chairs" },
        transaction,
        raw: true,
    });
    return sub?.quantity ? parseInt(sub.quantity, 10) || 1 : 1;
}

async function defaultOnBooked(appointment) {
    const { enqueueBookingConfirmed } = await import("../queue/jobs.js");
    await enqueueBookingConfirmed(appointment);
}
