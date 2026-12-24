/**
 * Partner app "04 Appointment Lifecycle": timestamps for each step of a visit
 * (OTP check-in -> start -> complete, plus no-show and its 24h revert) and a
 * failed-OTP counter. Deliberately not on the Sequelize model (same approach as
 * Store.payout_frequency): only src/Partner/lifecycle reads and writes them, so
 * no existing appointments query can be affected.
 * Idempotent: safe to re-run.
 */

import {
  addColumnIfMissing,
  dropColumnIfExists,
  tableExists,
} from "../src/core/database/migrationHelpers.js";

const TABLE = "appointments";
const COLUMNS = [
  ["checked_in_at", "`checked_in_at` DATETIME NULL"],
  ["started_at", "`started_at` DATETIME NULL"],
  ["completed_at", "`completed_at` DATETIME NULL"],
  ["no_show_at", "`no_show_at` DATETIME NULL"],
  ["no_show_reverted_at", "`no_show_reverted_at` DATETIME NULL"],
  ["checkin_failed_attempts", "`checkin_failed_attempts` INT NOT NULL DEFAULT 0"],
];

export async function up({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    console.log(`[migrate] skip: ${TABLE} table does not exist`);
    return;
  }
  for (const [name, definition] of COLUMNS) {
    await addColumnIfMissing(queryInterface, TABLE, name, definition);
  }
}

export async function down({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) return;
  for (const [name] of COLUMNS) {
    await dropColumnIfExists(queryInterface, TABLE, name);
  }
}
