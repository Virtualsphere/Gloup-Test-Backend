export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;
  await sequelize.query(
    "ALTER TABLE `appointments` MODIFY COLUMN `amount` DECIMAL(10, 2) NULL, MODIFY COLUMN `discounted_amount` DECIMAL(10, 2) NULL, MODIFY COLUMN `gst` DECIMAL(10, 2) NULL"
  );
}

export async function down({ context: queryInterface }) {
  // Non-destructive: retain DECIMAL(10, 2) precision on rollback
}
