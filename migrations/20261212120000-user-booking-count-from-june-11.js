/**
 * Recounts User.paid_booking_count and User.loyalty_status from each user's
 * bookings since 11 Jun 2026 (client request, Dec 2026).
 *
 * The counter was reset to 0 on 27 Aug 2026 so existing customers could get
 * the booking-tier prices. The client no longer wants that fresh start: a
 * user's count now includes every booking from 11 Jun 2026 on.
 *
 * A booking counts when it was paid and wasn't cancelled or refunded, and was
 * placed on/after 11 Jun 2026: the same rule as the Users V2 page's "Total
 * Bookings" (userCountedBookingSql in AdminDbController.js), so the dashboard
 * funnel and Users V2 agree. From here on the app keeps adding 1 per paid
 * booking as before.
 *
 * Changes tier prices and the welcome offer for users whose count goes up.
 * Runs once (the migration runner records it). down() can't restore the old
 * counts and does nothing.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

const COUNTED_FROM = "2026-06-11";

export async function up({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, "User")) || !(await tableExists(queryInterface, "appointments"))) {
    console.log("[migrate] skip: User or appointments table does not exist");
    return;
  }

  const sequelize = queryInterface.sequelize;
  await sequelize.transaction(async (transaction) => {
    await sequelize.query(
      `
      UPDATE \`User\` u
      LEFT JOIN (
        SELECT a.\`user_id\`, COUNT(*) AS bookings
        FROM \`appointments\` a
        WHERE a.\`user_id\` IS NOT NULL
          AND a.\`payment_status\` IN ('success', 'sucssess')
          AND a.\`status\` NOT IN ('cancelled', 'refunded')
          AND a.\`created_at\` >= :countedFrom
        GROUP BY a.\`user_id\`
      ) b ON b.\`user_id\` = u.\`id\`
      SET u.\`paid_booking_count\` = COALESCE(b.bookings, 0)
      `,
      { replacements: { countedFrom: COUNTED_FROM }, transaction }
    );

    // Same tiers as core/services/loyalty.js.
    await sequelize.query(
      `
      UPDATE \`User\` SET \`loyalty_status\` = CASE
        WHEN \`paid_booking_count\` <= 0 THEN 'new_user'
        WHEN \`paid_booking_count\` = 1 THEN 'first_booking'
        WHEN \`paid_booking_count\` <= 4 THEN 'repeat'
        WHEN \`paid_booking_count\` <= 9 THEN 'loyal'
        ELSE 'vip'
      END
      `,
      { transaction }
    );
  });
  console.log(`[migrate] recounted User.paid_booking_count and loyalty_status from bookings since ${COUNTED_FROM}`);
}

export async function down() {
  console.log("[migrate] down: booking counts can't be restored; nothing to do");
}
