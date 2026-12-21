import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";

/**
 * Release pending bookings whose 5 minute payment hold has expired.
 * Returns how many bookings were cancelled.
 */
export async function expirePendingAppointments() {
  const expired = await connection.query(
    `
      SELECT id, user_id, discount_id, is_discounted
      FROM appointments
      WHERE payment_status = 'pending'
        AND status IN ('pending', 'booked')
        AND created_at < NOW() - INTERVAL 5 MINUTE
    `,
    { type: Sequelize.QueryTypes.SELECT }
  );

  if (!expired.length) {
    return 0;
  }

  // Cancel by id with the conditions repeated, so a payment that lands
  // between the SELECT above and this UPDATE is never cancelled (the old
  // code re-used the time window and could cancel a booking just paid).
  const ids = expired.map((a) => a.id);
  const [, cancelled] = await connection.query(
    `
      UPDATE appointments
      SET status = 'cancelled',
          payment_status = 'failed',
          updated_at = NOW()
      WHERE id IN (:ids)
        AND payment_status = 'pending'
        AND status IN ('pending', 'booked')
    `,
    { replacements: { ids }, type: Sequelize.QueryTypes.UPDATE }
  );
  const cancelledCount = Number(cancelled ?? 0);

  // A coupon "use" is recorded when a payment succeeds, so an abandoned
  // order normally has nothing to release. Only the legacy order flow
  // records the use up front; release one row for each expired order but
  // never below the number of successful bookings that still own a use
  // (the old code deleted every row, un-using real earlier redemptions).
  const couponPairs = new Map();
  for (const appointment of expired) {
    if (appointment.is_discounted && appointment.discount_id) {
      const key = `${appointment.discount_id}:${appointment.user_id}`;
      couponPairs.set(key, {
        coupon_id: appointment.discount_id,
        user_id: appointment.user_id,
        abandoned: (couponPairs.get(key)?.abandoned || 0) + 1,
      });
    }
  }
  for (const { coupon_id, user_id, abandoned } of couponPairs.values()) {
    const [{ used }] = await connection.query(
      "SELECT COUNT(*) AS used FROM `UsedCoupons` WHERE coupon_id = :coupon_id AND user_id = :user_id",
      { replacements: { coupon_id, user_id }, type: Sequelize.QueryTypes.SELECT }
    );
    const [{ paid }] = await connection.query(
      `SELECT COUNT(*) AS paid FROM appointments
       WHERE discount_id = :coupon_id AND user_id = :user_id AND is_discounted = 1
         AND payment_status IN ('success','sucssess')`,
      { replacements: { coupon_id, user_id }, type: Sequelize.QueryTypes.SELECT }
    );
    const releasable = Math.min(abandoned, Math.max(0, Number(used) - Number(paid)));
    if (releasable > 0) {
      await connection.query(
        "DELETE FROM `UsedCoupons` WHERE coupon_id = :coupon_id AND user_id = :user_id ORDER BY id DESC LIMIT :n",
        { replacements: { coupon_id, user_id, n: releasable }, type: Sequelize.QueryTypes.DELETE }
      );
    }
  }

  return cancelledCount;
}
