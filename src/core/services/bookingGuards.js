import { Sequelize, Transaction } from "sequelize";
import { connection } from "../database/connection.js";
import { SLOT_OCCUPANCY_SQL, PENDING_HOLD_MINUTES } from "./slotOccupancy.js";

/**
 * Race-free booking reservation.
 *
 * The old flow counted the slot's bookings, then inserted later, with nothing
 * in between: N simultaneous requests all saw "1 chair free" and all booked it.
 * The same gap let a one-use coupon be used on several pending orders that were
 * then all paid.
 *
 * `withBookingReservation` makes the check and the insert one critical section:
 *   1. lock the slot row  (serialises bookings of that slot, nothing else)
 *   2. re-count occupancy inside the transaction; refuse if full
 *   3. lock the user row  (serialises that user's own coupon use)
 *   4. count real uses + that user's other live pending orders; refuse at the limit
 *   5. run `insert` (the caller creates the appointment + items), then commit
 *
 * Lock order is always slot -> user, so two reservations cannot deadlock.
 */

export class SlotFullError extends Error {
    constructor() {
        super("Selected slot is fully booked. Please choose another slot.");
        this.name = "SlotFullError";
    }
}
export class SlotNotFoundError extends Error {
    constructor() {
        super("Selected slot does not exist.");
        this.name = "SlotNotFoundError";
    }
}
export class CouponLimitError extends Error {
    constructor() {
        super("Coupon usage limit exceeded");
        this.name = "CouponLimitError";
    }
}

const q = (sql, replacements, transaction) =>
    connection.query(sql, { replacements, transaction, type: Sequelize.QueryTypes.SELECT });

/**
 * @param {object} p
 * @param {number} p.userId
 * @param {number} [p.storeId]
 * @param {number} [p.slotId]       omit for bookings without a slot
 * @param {string} [p.date]         booking date (only the YYYY-MM-DD part is used)
 * @param {number} [p.capacity=1]   chairs available
 * @param {number} [p.couponId]
 * @param {number} [p.usageLimit]   per-user redemption limit; 0 / undefined = unlimited
 * @param {(transaction: object) => Promise<any>} insert
 */
export async function withBookingReservation(
    { userId, storeId, slotId, date, capacity = 1, couponId = null, usageLimit = 0 },
    insert
) {
    // READ COMMITTED: under MySQL's default REPEATABLE READ the first plain SELECT (the slot
    // count) pins a snapshot, so the coupon counts read after waiting on the user lock would
    // miss orders another transaction committed meanwhile. Every read here must see the latest.
    const transaction = await connection.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED });
    try {
        if (slotId) {
            const slot = await q("SELECT `id` FROM `Slots` WHERE `id` = :id FOR UPDATE", { id: slotId }, transaction);
            if (!slot.length) throw new SlotNotFoundError();

            const [{ cnt }] = await q(
                `SELECT COUNT(id) AS cnt FROM appointments
                 WHERE store_id = :storeId AND slot_id = :slotId AND DATE(booking_date) = :date
                   AND ${SLOT_OCCUPANCY_SQL}`,
                { storeId, slotId, date: String(date).slice(0, 10) },
                transaction
            );
            if (Number(cnt) >= capacity) throw new SlotFullError();
        }

        if (couponId && Number(usageLimit) > 0) {
            await q("SELECT `id` FROM `User` WHERE `id` = :id FOR UPDATE", { id: userId }, transaction);

            const [{ used }] = await q(
                "SELECT COUNT(*) AS used FROM `UsedCoupons` WHERE coupon_id = :couponId AND user_id = :userId",
                { couponId, userId },
                transaction
            );
            const [{ pending }] = await q(
                `SELECT COUNT(*) AS pending FROM appointments
                 WHERE user_id = :userId AND discount_id = :couponId AND is_discounted = 1
                   AND payment_status = 'pending' AND status IN ('pending', 'booked')
                   AND created_at >= NOW() - INTERVAL ${PENDING_HOLD_MINUTES} MINUTE`,
                { couponId, userId },
                transaction
            );
            if (Number(used) + Number(pending) >= Number(usageLimit)) throw new CouponLimitError();
        }

        const result = await insert(transaction);
        await transaction.commit();
        return result;
    } catch (error) {
        await transaction.rollback().catch(() => {});
        throw error;
    }
}
