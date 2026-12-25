/**
 * Partner app "08 Subscription & Security Deposit": the refundable deposit a
 * salon pays with its first subscription payment (8.2), shown with its status
 * on the subscription screen (8.4). The amount comes from Store.security_deposit
 * (default ₹2,000) until a salon-size field exists.
 * Idempotent: safe to re-run.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;

  if (!(await tableExists(queryInterface, "StoreSecurityDeposits"))) {
    await sequelize.query(`
      CREATE TABLE StoreSecurityDeposits (
        store_id INT NOT NULL PRIMARY KEY,
        amount DECIMAL(10,2) NOT NULL,
        status ENUM('due','paid','refunded') NOT NULL DEFAULT 'due',
        razorpay_order_id VARCHAR(64) NULL,
        razorpay_payment_id VARCHAR(64) NULL,
        paid_at DATETIME NULL,
        refunded_at DATETIME NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_deposit_order (razorpay_order_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(
    "DROP TABLE IF EXISTS StoreSecurityDeposits",
  );
}
