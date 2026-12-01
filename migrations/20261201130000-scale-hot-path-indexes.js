/**
 * Indexes for the hot read paths of the user app (sessions, salon lists,
 * bookings, payments, favourites). Before this the models declared almost no
 * secondary indexes, so every lookup below was a full table scan.
 *
 * Safe to run on a live database:
 *  - CREATE INDEX on InnoDB is online (ALGORITHM=INPLACE, LOCK=NONE) by default.
 *  - Each index is skipped when one with that name already exists, and the whole
 *    migration is re-runnable. If production already carries an equivalent index
 *    under another name (check `SHOW INDEX FROM <table>` first) delete that line
 *    here before deploying to avoid a redundant index.
 *
 * Why each exists (the query it serves):
 *  UserSession.token(64)   findsession on a Redis miss: WHERE token = ?  (TEXT, prefix index;
 *                          AES output has a random salt right after a fixed 16 char header)
 *  Store/PartnerAddress    salon list + count: status filters, bounding box
 *  StoreServices           service aggregation per store / per category
 *  Reviews                 rating average per store
 *  Favourites              overlay: user + store IN (...)
 *  appointments            my bookings, slot occupancy, webhook/app lookup by razorpay_id,
 *                          the 2-minute pending-expiry sweep
 */

import { addIndexIfMissing, indexExists, tableExists } from "../src/core/database/migrationHelpers.js";

export const INDEXES = [
  ["UserSession", "idx_user_session_token", "`token`(64)"],
  ["UserSession", "idx_user_session_user_status", "`user_id`, `status`"],
  ["Store", "idx_store_status_completion", "`status`, `completion_status`"],
  ["PartnerAddress", "idx_pa_store_status", "`store_id`, `status`"],
  ["PartnerAddress", "idx_pa_lat_lng", "`latitude`, `longitude`"],
  ["StoreServices", "idx_ss_store_status", "`store_id`, `status`"],
  ["StoreServices", "idx_ss_category_status", "`service_category`, `status`"],
  ["Reviews", "idx_reviews_store_status", "`store_id`, `status`"],
  ["Reviews", "idx_reviews_user_store", "`user_id`, `store_id`"],
  ["Favourites", "idx_fav_user_status_store", "`user_id`, `status`, `store_id`"],
  ["Favourites", "idx_fav_store", "`store_id`"],
  ["appointments", "idx_appt_user_status_date", "`user_id`, `status`, `booking_date`"],
  ["appointments", "idx_appt_store_date_status", "`store_id`, `booking_date`, `status`"],
  ["appointments", "idx_appt_slot_date", "`slot_id`, `booking_date`"],
  ["appointments", "idx_appt_razorpay", "`razorpay_id`"],
  ["appointments", "idx_appt_pay_status_created", "`payment_status`, `status`, `created_at`"],
  ["appointment_items", "idx_appt_items_appointment", "`appointment_id`"],
  ["Slots", "idx_slots_store_status", "`store_id`, `status`"],
  ["SlotBlockedDates", "idx_slot_blocked_lookup", "`store_id`, `slot_id`, `blocked_date`"],
  ["user_transaction_logs", "idx_utl_user_date", "`user_id`, `date`"],
  ["UsedCoupons", "idx_used_coupons_user_coupon", "`user_id`, `coupon_id`"],
  ["NotificationLogs", "idx_notif_user_date", "`user_id`, `date`"],
];

export async function up({ context: queryInterface }) {
  for (const [table, name, columns] of INDEXES) {
    await addIndexIfMissing(queryInterface, table, name, columns);
  }
}

export async function down({ context: queryInterface }) {
  for (const [table, name] of INDEXES) {
    if ((await tableExists(queryInterface, table)) && (await indexExists(queryInterface, table, name))) {
      try {
        await queryInterface.sequelize.query(`DROP INDEX \`${name}\` ON \`${table}\``);
        console.log(`[migrate] dropped index: ${table}.${name}`);
      } catch (error) {
        // MySQL re-points a foreign key at a covering index we created and then
        // refuses to drop it (errno 1553). Leaving a harmless index behind is fine.
        if (error?.original?.errno !== 1553) throw error;
        console.log(`[migrate] kept index (used by a foreign key): ${table}.${name}`);
      }
    }
  }
}
