/**
 * Adds StoreServices.description — an optional text about one service,
 * entered from the admin panel's Create / Edit Service forms.
 * Idempotent: no-op if the column already exists.
 */

import {
  addColumnIfMissing,
  dropColumnIfExists,
  tableExists,
} from "../src/core/database/migrationHelpers.js";

const TABLE = "StoreServices";
const COLUMN = "description";

export async function up({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    console.log(`[migrate] skip: ${TABLE} table does not exist`);
    return;
  }
  await addColumnIfMissing(queryInterface, TABLE, COLUMN, "`description` TEXT NULL DEFAULT NULL");
}

export async function down({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) return;
  await dropColumnIfExists(queryInterface, TABLE, COLUMN);
}
