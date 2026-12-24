/**
 * Partner app "04A Close Salon": closing the salon for some hours of today.
 *
 * StoreClosures keeps what the partner chose (range, reason, rest-of-day flag)
 * so the app can show / reopen / change it; while a closure is active its slots
 * are also written to SlotBlockedDates (reason "closure:<id>"), which the
 * customer app already honours - so customers simply cannot book those hours.
 *
 * PartnerCloseRequests are emergency requests: the salon has bookings in the
 * hours it wants closed, so only GloUp customer care can close them.
 * Idempotent: safe to re-run.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;

  if (!(await tableExists(queryInterface, "StoreClosures"))) {
    await sequelize.query(`
      CREATE TABLE StoreClosures (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL,
        closure_date DATE NOT NULL,
        from_time TIME NOT NULL,
        to_time TIME NOT NULL,
        reason_type VARCHAR(24) NOT NULL DEFAULT 'other',
        note VARCHAR(160) NULL,
        rest_of_day TINYINT(1) NOT NULL DEFAULT 0,
        source ENUM('partner','emergency') NOT NULL DEFAULT 'partner',
        status ENUM('active','reopened') NOT NULL DEFAULT 'active',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        reopened_at DATETIME NULL,
        KEY idx_store_closure_date (store_id, closure_date, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }

  if (!(await tableExists(queryInterface, "PartnerCloseRequests"))) {
    await sequelize.query(`
      CREATE TABLE PartnerCloseRequests (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL,
        closure_date DATE NOT NULL,
        from_time TIME NOT NULL,
        to_time TIME NOT NULL,
        reason_type VARCHAR(24) NOT NULL DEFAULT 'other',
        note VARCHAR(255) NULL,
        bookings_json TEXT NULL,
        status ENUM('pending','called','resolved','rejected') NOT NULL DEFAULT 'pending',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_close_request_store (store_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query("DROP TABLE IF EXISTS PartnerCloseRequests");
  await queryInterface.sequelize.query("DROP TABLE IF EXISTS StoreClosures");
}
