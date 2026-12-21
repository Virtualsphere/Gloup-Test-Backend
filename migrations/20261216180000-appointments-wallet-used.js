import { addColumnIfMissing } from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  await addColumnIfMissing(
    queryInterface,
    "appointments",
    "wallet_used",
    "`wallet_used` DECIMAL(10, 2) NOT NULL DEFAULT 0.00"
  );
}

export async function down({ context: queryInterface }) {
  await queryInterface.removeColumn("appointments", "wallet_used").catch(() => {});
}
