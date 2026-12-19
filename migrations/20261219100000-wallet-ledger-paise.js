// The wallet balance keeps paise (DECIMAL) but the ledger stored whole rupees
// (BIGINT), so the history never added up to the balance (₹43.95 logged as 44).
export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(
    "ALTER TABLE `user_transaction_logs` MODIFY COLUMN `transaction_amount` DECIMAL(10, 2) NULL"
  );
}

export async function down() {
  // Non-destructive: keep DECIMAL(10, 2) on rollback
}
