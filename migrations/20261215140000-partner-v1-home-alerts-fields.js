/**
 * Partner App V1 Workflows — Home open/close toggle, Security deposit,
 * and PartnerNotificationLogs category / read-state columns.
 *
 * Idempotent: safe to re-run.
 */

import {
  addColumnIfMissing,
  dropColumnIfExists,
  tableExists,
} from "../src/core/database/migrationHelpers.js";

const STORE_TABLE = "Store";
const STORE_COLUMNS = [
  ["is_online", "`is_online` TINYINT(1) NOT NULL DEFAULT 1"],
  ["security_deposit", "`security_deposit` DECIMAL(10,2) NOT NULL DEFAULT 2000.00"],
];

const NOTIF_TABLE = "PartnerNotificationLogs";
const NOTIF_COLUMNS = [
  ["category", "`category` VARCHAR(32) NULL DEFAULT 'booking'"],
  ["is_read", "`is_read` TINYINT(1) NOT NULL DEFAULT 0"],
  ["read_at", "`read_at` DATETIME NULL DEFAULT NULL"],
];

export async function up({ context: queryInterface }) {
  if (await tableExists(queryInterface, STORE_TABLE)) {
    for (const [column, definition] of STORE_COLUMNS) {
      await addColumnIfMissing(queryInterface, STORE_TABLE, column, definition);
    }
  }
  if (await tableExists(queryInterface, NOTIF_TABLE)) {
    for (const [column, definition] of NOTIF_COLUMNS) {
      await addColumnIfMissing(queryInterface, NOTIF_TABLE, column, definition);
    }
  }
}

export async function down({ context: queryInterface }) {
  if (await tableExists(queryInterface, NOTIF_TABLE)) {
    for (const [column] of [...NOTIF_COLUMNS].reverse()) {
      await dropColumnIfExists(queryInterface, NOTIF_TABLE, column);
    }
  }
  if (await tableExists(queryInterface, STORE_TABLE)) {
    for (const [column] of [...STORE_COLUMNS].reverse()) {
      await dropColumnIfExists(queryInterface, STORE_TABLE, column);
    }
  }
}
