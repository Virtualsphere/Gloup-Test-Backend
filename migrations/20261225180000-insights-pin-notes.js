/**
 * Partner app "07 Insights, Customers & Payouts":
 * - StorePins: the owner PIN that gates payouts (7.6). Stored as a salted
 *   hash; a forgotten PIN is reset over OTP.
 * - StoreCustomerNotes: the private note a salon keeps about a customer (7.4).
 * - StoreProfileViews: how often customers opened the salon, per day, so the
 *   premium analytics tab can show profile views (7.5).
 * Idempotent: safe to re-run.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;

  if (!(await tableExists(queryInterface, "StorePins"))) {
    await sequelize.query(`
      CREATE TABLE StorePins (
        store_id INT NOT NULL PRIMARY KEY,
        pin_hash VARCHAR(255) NOT NULL,
        failed_attempts INT NOT NULL DEFAULT 0,
        locked_until DATETIME NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }

  if (!(await tableExists(queryInterface, "StoreCustomerNotes"))) {
    await sequelize.query(`
      CREATE TABLE StoreCustomerNotes (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL,
        user_id BIGINT NOT NULL,
        note VARCHAR(500) NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_store_customer (store_id, user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }

  if (!(await tableExists(queryInterface, "StoreProfileViews"))) {
    await sequelize.query(`
      CREATE TABLE StoreProfileViews (
        store_id INT NOT NULL,
        view_date DATE NOT NULL,
        views INT NOT NULL DEFAULT 0,
        PRIMARY KEY (store_id, view_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
}

export async function down({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;
  await sequelize.query("DROP TABLE IF EXISTS StoreProfileViews");
  await sequelize.query("DROP TABLE IF EXISTS StoreCustomerNotes");
  await sequelize.query("DROP TABLE IF EXISTS StorePins");
}
