/**
 * Adds Coupons.service_category_ids — an optional JSON array of
 * Servicecategory ids. When set, the coupon only applies to a booking that
 * contains a service from one of those categories (e.g. a "premium hair spa &
 * facials" coupon no longer works on a plain haircut). NULL / [] = any service.
 * Idempotent: no-op if the column already exists.
 */

import {
  addColumnIfMissing,
  dropColumnIfExists,
  tableExists,
} from "../src/core/database/migrationHelpers.js";

const TABLE = "Coupons";
const COLUMN = "service_category_ids";

export async function up({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    console.log(`[migrate] skip: ${TABLE} table does not exist`);
    return;
  }
  await addColumnIfMissing(
    queryInterface,
    TABLE,
    COLUMN,
    "`service_category_ids` JSON NULL DEFAULT NULL"
  );
}

export async function down({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) return;
  await dropColumnIfExists(queryInterface, TABLE, COLUMN);
}
