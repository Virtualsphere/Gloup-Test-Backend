/**
 * Razorpay refunds started from the admin panel (bookingRefundService.js):
 *   refund_status        'processing' (Razorpay accepted it, waiting for the
 *                        refund.processed webhook), 'processed' or 'failed'.
 *                        NULL = no refund was ever started.
 *   refund_speed         'instant' or 'normal': what the admin asked for, then
 *                        what Razorpay actually used once it is processed
 *                        (an instant refund can fall back to normal).
 *   razorpay_refund_id   rfnd_... returned by Razorpay; the webhook finds the
 *                        booking by it.
 *   refund_error         Razorpay's reason when the refund was rejected or failed.
 *   refund_requested_at  when the admin started the Razorpay refund.
 *   refund_notice        which refund WhatsApp the customer got ('initiated' or
 *                        'credited'), so retried webhooks never send it twice.
 * Existing refunds stay NULL.
 * Idempotent: no-op if the columns / index already exist.
 */

import {
  addColumnIfMissing,
  addIndexIfMissing,
  dropColumnIfExists,
  indexExists,
  tableExists,
} from "../src/core/database/migrationHelpers.js";

const TABLE = "appointments";
const INDEX = "idx_appt_razorpay_refund";

export async function up({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    console.log(`[migrate] skip: ${TABLE} table does not exist`);
    return;
  }
  await addColumnIfMissing(queryInterface, TABLE, "refund_status", "`refund_status` VARCHAR(20) NULL");
  await addColumnIfMissing(queryInterface, TABLE, "refund_speed", "`refund_speed` VARCHAR(10) NULL");
  await addColumnIfMissing(queryInterface, TABLE, "razorpay_refund_id", "`razorpay_refund_id` VARCHAR(64) NULL");
  await addColumnIfMissing(queryInterface, TABLE, "refund_error", "`refund_error` VARCHAR(255) NULL");
  await addColumnIfMissing(queryInterface, TABLE, "refund_requested_at", "`refund_requested_at` DATETIME NULL");
  await addColumnIfMissing(queryInterface, TABLE, "refund_notice", "`refund_notice` VARCHAR(20) NULL");
  await addIndexIfMissing(queryInterface, TABLE, INDEX, "`razorpay_refund_id`");
}

export async function down({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    return;
  }
  if (await indexExists(queryInterface, TABLE, INDEX)) {
    await queryInterface.sequelize.query(`DROP INDEX \`${INDEX}\` ON \`${TABLE}\``);
  }
  await dropColumnIfExists(queryInterface, TABLE, "refund_notice");
  await dropColumnIfExists(queryInterface, TABLE, "refund_requested_at");
  await dropColumnIfExists(queryInterface, TABLE, "refund_error");
  await dropColumnIfExists(queryInterface, TABLE, "razorpay_refund_id");
  await dropColumnIfExists(queryInterface, TABLE, "refund_speed");
  await dropColumnIfExists(queryInterface, TABLE, "refund_status");
}
