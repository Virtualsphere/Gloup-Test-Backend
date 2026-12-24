/**
 * Partner app "06B Offers": a time-boxed discount on some of a salon's
 * services. While an offer is live the customer app prices those services at
 * the offer price (see core/utils/storeOffers.js) - nothing is written onto
 * the service row, so pausing restores the regular price straight away.
 * Idempotent: safe to re-run.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;

  if (!(await tableExists(queryInterface, "StoreOffers"))) {
    await sequelize.query(`
      CREATE TABLE StoreOffers (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL,
        title VARCHAR(120) NOT NULL,
        discount_type ENUM('percent','amount') NOT NULL DEFAULT 'percent',
        discount_value DECIMAL(10,2) NOT NULL,
        mode ENUM('flash','dates') NOT NULL DEFAULT 'dates',
        starts_on DATE NOT NULL,
        ends_on DATE NOT NULL,
        quiet_from TIME NULL,
        quiet_to TIME NULL,
        booking_limit INT NULL,
        views INT NOT NULL DEFAULT 0,
        status ENUM('live','paused','ended') NOT NULL DEFAULT 'live',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        paused_at DATETIME NULL,
        ended_at DATETIME NULL,
        KEY idx_store_offer (store_id, status, starts_on, ends_on)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }

  if (!(await tableExists(queryInterface, "StoreOfferServices"))) {
    await sequelize.query(`
      CREATE TABLE StoreOfferServices (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        offer_id INT NOT NULL,
        service_id INT NOT NULL,
        base_amount DECIMAL(10,2) NOT NULL,
        offer_amount DECIMAL(10,2) NOT NULL,
        UNIQUE KEY uniq_offer_service (offer_id, service_id),
        KEY idx_offer_service (service_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query("DROP TABLE IF EXISTS StoreOfferServices");
  await queryInterface.sequelize.query("DROP TABLE IF EXISTS StoreOffers");
}
