/**
 * Adds StoreServices.image — an optional picture for one service. When set it
 * is returned as the service's image (details, flash card, search); otherwise
 * the service category's picture is used, as before.
 * Idempotent: no-op if the column already exists.
 */

import {
  addColumnIfMissing,
  dropColumnIfExists,
  tableExists,
} from "../src/core/database/migrationHelpers.js";

const TABLE = "StoreServices";
const COLUMN = "image";

export async function up({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    console.log(`[migrate] skip: ${TABLE} table does not exist`);
    return;
  }
  await addColumnIfMissing(queryInterface, TABLE, COLUMN, "`image` VARCHAR(512) NULL DEFAULT NULL");
}

export async function down({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) return;
  await dropColumnIfExists(queryInterface, TABLE, COLUMN);
}
