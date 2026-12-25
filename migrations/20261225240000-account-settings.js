/**
 * Partner app "10 More · Profile, Settings & Help".
 *
 * Settings (10.3) keeps three alert toggles and the font size with the salon,
 * so they follow the owner to a new phone. Closing an account (10.5) is never
 * self-service: it becomes a support request for the GloUp team to work.
 * Idempotent: safe to re-run.
 */

import {
  addColumnIfMissing,
  tableExists,
} from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;

  // 10.3 Settings. Opening/closing times and whatsapp_alerts already exist.
  await addColumnIfMissing(
    queryInterface,
    "Store",
    "auto_hours",
    "`auto_hours` TINYINT(1) NOT NULL DEFAULT 1",
  );
  await addColumnIfMissing(
    queryInterface,
    "Store",
    "font_size",
    "`font_size` VARCHAR(12) NOT NULL DEFAULT 'large'",
  );
  await addColumnIfMissing(
    queryInterface,
    "Store",
    "booking_sound",
    "`booking_sound` TINYINT(1) NOT NULL DEFAULT 1",
  );
  await addColumnIfMissing(
    queryInterface,
    "Store",
    "daily_summary",
    "`daily_summary` TINYINT(1) NOT NULL DEFAULT 1",
  );

  if (!(await tableExists(queryInterface, "StoreSupportRequests"))) {
    await sequelize.query(`
      CREATE TABLE StoreSupportRequests (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL,
        kind VARCHAR(32) NOT NULL DEFAULT 'close_account',
        message VARCHAR(500) NULL,
        status ENUM('open','handled') NOT NULL DEFAULT 'open',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        handled_at DATETIME NULL,
        KEY idx_support_store (store_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(
    "DROP TABLE IF EXISTS StoreSupportRequests",
  );
}
