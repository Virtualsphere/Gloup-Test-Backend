/**
 * Partner App V1 Workflows — Onboarding, KYC/Payout, Review Timeline & OTP Retry fields on Store.
 *
 * Idempotent: safe to re-run.
 */

import {
  addColumnIfMissing,
  dropColumnIfExists,
  tableExists,
} from "../src/core/database/migrationHelpers.js";

const TABLE = "Store";
const COLUMNS = [
  ["salon_phone", "`salon_phone` VARCHAR(20) NULL DEFAULT NULL"],
  ["whatsapp_alerts", "`whatsapp_alerts` TINYINT(1) NOT NULL DEFAULT 1"],
  ["pan_number", "`pan_number` VARCHAR(10) NULL DEFAULT NULL"],
  ["gstin", "`gstin` VARCHAR(15) NULL DEFAULT NULL"],
  ["payout_mode", "`payout_mode` VARCHAR(16) NULL DEFAULT 'bank'"],
  ["upi_id", "`upi_id` VARCHAR(120) NULL DEFAULT NULL"],
  ["bank_doc_url", "`bank_doc_url` VARCHAR(500) NULL DEFAULT NULL"],
  ["bank_verified", "`bank_verified` TINYINT(1) NOT NULL DEFAULT 0"],
  ["documents_checked", "`documents_checked` TINYINT(1) NOT NULL DEFAULT 0"],
  ["rejection_reason", "`rejection_reason` TEXT NULL"],
  ["submitted_at", "`submitted_at` DATETIME NULL DEFAULT NULL"],
  ["approved_at", "`approved_at` DATETIME NULL DEFAULT NULL"],
  ["partner_code", "`partner_code` VARCHAR(24) NULL DEFAULT NULL"],
  ["otp_attempts", "`otp_attempts` INT NOT NULL DEFAULT 0"],
  ["shifts", "`shifts` JSON NULL DEFAULT NULL"],
];

export async function up({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    console.log(`[migrate] skip: ${TABLE} table does not exist`);
    return;
  }

  for (const [column, definition] of COLUMNS) {
    await addColumnIfMissing(queryInterface, TABLE, column, definition);
  }
}

export async function down({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    return;
  }

  for (const [column] of [...COLUMNS].reverse()) {
    await dropColumnIfExists(queryInterface, TABLE, column);
  }
}
