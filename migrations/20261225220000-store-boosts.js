/**
 * Partner app "09 Marketing & Boost": a paid, time-boxed promotion that puts a
 * salon first for customers within a radius (9.2 - 9.4), with per-duration
 * prices an admin can change.
 *
 * A boost promises visibility, never bookings: the stats show bookings only
 * for information.
 * Idempotent: safe to re-run.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;

  if (!(await tableExists(queryInterface, "BoostPrices"))) {
    await sequelize.query(`
      CREATE TABLE BoostPrices (
        duration_key VARCHAR(16) NOT NULL PRIMARY KEY,
        label VARCHAR(32) NOT NULL,
        days INT NOT NULL,
        price DECIMAL(10,2) NOT NULL,
        extended_extra DECIMAL(10,2) NOT NULL DEFAULT 0,
        sort INT NOT NULL DEFAULT 0,
        status ENUM('active','inactive') NOT NULL DEFAULT 'active'
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    // Starting prices; GST is added on top at review (9.3).
    await sequelize.query(`
      INSERT INTO BoostPrices (duration_key, label, days, price, extended_extra, sort) VALUES
        ('day', '1 day', 1, 99, 30, 1),
        ('week', '1 week', 7, 499, 150, 2),
        ('month', '1 month', 30, 1499, 400, 3)
    `);
  }

  if (!(await tableExists(queryInterface, "StoreBoosts"))) {
    await sequelize.query(`
      CREATE TABLE StoreBoosts (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL,
        placements VARCHAR(120) NOT NULL DEFAULT 'top_list',
        radius_km INT NOT NULL DEFAULT 4,
        duration_key VARCHAR(16) NOT NULL,
        starts_on DATE NOT NULL,
        ends_on DATE NOT NULL,
        price DECIMAL(10,2) NOT NULL,
        gst DECIMAL(10,2) NOT NULL DEFAULT 0,
        total DECIMAL(10,2) NOT NULL,
        payment_mode ENUM('payout','upi') NOT NULL DEFAULT 'payout',
        razorpay_order_id VARCHAR(64) NULL,
        payment_status ENUM('pending','paid','failed') NOT NULL DEFAULT 'pending',
        status ENUM('scheduled','live','ended','paused') NOT NULL DEFAULT 'scheduled',
        paused_reason VARCHAR(255) NULL,
        impressions INT NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ended_at DATETIME NULL,
        KEY idx_store_boost (store_id, status, starts_on, ends_on)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
}

export async function down({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;
  await sequelize.query("DROP TABLE IF EXISTS StoreBoosts");
  await sequelize.query("DROP TABLE IF EXISTS BoostPrices");
}
