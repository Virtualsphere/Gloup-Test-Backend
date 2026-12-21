import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";

// Recomputes User.loyalty_status from the row's current paid_booking_count
// (single atomic UPDATE, no separate read) — call right after that counter
// is incremented. Tiers: 0 -> new_user, 1 -> first_booking, 2-4 -> repeat,
// 5-9 -> loyal, 10+ -> vip.
export async function syncUserLoyaltyStatus(userId, transaction) {
  await connection.query(
    `
    UPDATE \`User\` SET \`loyalty_status\` = CASE
      WHEN \`paid_booking_count\` <= 0 THEN 'new_user'
      WHEN \`paid_booking_count\` = 1 THEN 'first_booking'
      WHEN \`paid_booking_count\` <= 4 THEN 'repeat'
      WHEN \`paid_booking_count\` <= 9 THEN 'loyal'
      ELSE 'vip'
    END
    WHERE \`id\` = :userId
    `,
    {
      replacements: { userId },
      type: Sequelize.QueryTypes.UPDATE,
      transaction,
    }
  );
}
