/**
 * Wallet top-up ledger. A Razorpay order created for a wallet top-up is
 * recorded here for the user who asked for it; crediting the wallet then
 * requires a verified payment for that exact order and is idempotent on
 * `razorpay_payment_id` (unique), so a top-up can neither be forged nor
 * credited twice.
 *
 * Idempotent: safe if the table already exists.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

const TABLE = "wallet_topups";

export async function up({ context: queryInterface }) {
  if (await tableExists(queryInterface, TABLE)) {
    console.log(`[migrate] skip: ${TABLE} already exists`);
    return;
  }

  await queryInterface.sequelize.query(`
    CREATE TABLE \`${TABLE}\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT,
      \`user_id\` BIGINT NOT NULL,
      \`razorpay_order_id\` VARCHAR(64) NULL,
      \`razorpay_payment_id\` VARCHAR(64) NULL,
      \`amount\` DECIMAL(12,2) NOT NULL,
      \`status\` ENUM('created','credited','rejected') NOT NULL DEFAULT 'created',
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`credited_at\` DATETIME NULL,
      PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_wallet_topups_payment\` (\`razorpay_payment_id\`),
      UNIQUE KEY \`uq_wallet_topups_order\` (\`razorpay_order_id\`),
      KEY \`idx_wallet_topups_user\` (\`user_id\`, \`created_at\`)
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
