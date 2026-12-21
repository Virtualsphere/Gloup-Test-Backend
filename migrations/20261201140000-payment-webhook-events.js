/**
 * Razorpay webhook event ledger. Each delivery is recorded by its event id (the
 * `x-razorpay-event-id` header) before it is processed, so:
 *  - a redelivered event that already succeeded is acknowledged without running again;
 *  - an event whose processing failed is marked failed and answered with HTTP 500, so Razorpay
 *    retries it (the old code answered 200 on every error and the payment was lost).
 *
 * Idempotent: safe if the table already exists.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

const TABLE = "payment_webhook_events";

export async function up({ context: queryInterface }) {
  if (await tableExists(queryInterface, TABLE)) {
    console.log(`[migrate] skip: ${TABLE} already exists`);
    return;
  }

  await queryInterface.sequelize.query(`
    CREATE TABLE \`${TABLE}\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT,
      \`event_id\` VARCHAR(128) NOT NULL,
      \`event\` VARCHAR(64) NOT NULL,
      \`status\` ENUM('processing','processed','failed') NOT NULL DEFAULT 'processing',
      \`attempts\` INT NOT NULL DEFAULT 1,
      \`last_error\` TEXT NULL,
      \`received_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      \`processed_at\` DATETIME NULL,
      PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_payment_webhook_event\` (\`event_id\`),
      KEY \`idx_payment_webhook_status\` (\`status\`, \`updated_at\`),
      KEY \`idx_payment_webhook_received\` (\`received_at\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  console.log(`[migrate] created: ${TABLE}`);
}

export async function down({ context: queryInterface }) {
  if (await tableExists(queryInterface, TABLE)) {
    await queryInterface.sequelize.query(`DROP TABLE \`${TABLE}\``);
    console.log(`[migrate] dropped: ${TABLE}`);
  }
}
