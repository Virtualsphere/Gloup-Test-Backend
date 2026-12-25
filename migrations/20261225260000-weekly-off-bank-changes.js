/**
 * Partner app "10A Holidays, Weekly Off · KYC & Bank".
 *
 * A new weekly off can only start after the bookings already taken on that
 * day (10A.2), so the weekly row carries the date it starts from. Changing
 * the bank account (10A.5 - 10A.8) is a request that has to clear a 1 rupee
 * test transfer and a GloUp review before payouts move, so it lives in its
 * own table rather than overwriting the account on the Store.
 * Idempotent: safe to re-run.
 */

import {
  addColumnIfMissing,
  tableExists,
} from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;

  await addColumnIfMissing(
    queryInterface,
    "StoreWeeklyHolidays",
    "effective_from",
    "`effective_from` DATE NULL",
  );

  // Only the last four digits, so the screen can show "•••• 8812" without
  // the full number ever being kept here.
  await addColumnIfMissing(
    queryInterface,
    "Store",
    "aadhaar_last4",
    "`aadhaar_last4` VARCHAR(4) NULL",
  );

  if (!(await tableExists(queryInterface, "StoreBankChanges"))) {
    await sequelize.query(`
      CREATE TABLE StoreBankChanges (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL,
        holder_name VARCHAR(120) NOT NULL,
        account_number VARCHAR(32) NOT NULL,
        ifsc_code VARCHAR(16) NOT NULL,
        bank_name VARCHAR(120) NULL,
        branch VARCHAR(160) NULL,
        cheque_url VARCHAR(500) NULL,
        previous_account VARCHAR(32) NULL,
        previous_ifsc VARCHAR(16) NULL,
        status ENUM('verifying','verified','failed','cancelled') NOT NULL DEFAULT 'verifying',
        failure_reason VARCHAR(255) NULL,
        details_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        test_transfer_at DATETIME NULL,
        reviewed_at DATETIME NULL,
        activated_at DATETIME NULL,
        KEY idx_bank_change_store (store_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query("DROP TABLE IF EXISTS StoreBankChanges");
}
