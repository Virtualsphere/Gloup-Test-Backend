/**
 * Salon profile fields for the admin panel's Edit Salon V2 page
 * (/partner-details-v2/:id/edit). All nullable; existing salons start empty.
 *
 *   owner_name              owner / manager name
 *   salon_classification    'A' | 'B'
 *   gloup_offer_status      'gloup_offer' | 'non_gloup_offer'
 *   ownership_type          'owner_operated' | 'employee_operated' | 'franchise' | 'multi_branch'
 *   uses_computer           yes / no
 *   uses_billing_software   yes / no
 *   billing_software_name
 *   opening_date            when the salon opened
 *   chair_count, employee_count
 *   opening_time, closing_time, working_days
 *                           DISPLAY ONLY: shown and edited in the admin form,
 *                           never used for slots, booking or the apps (client
 *                           decision). Booking keeps using `Slots`, and the
 *                           user app's timings keep coming from slots. Not
 *                           stored in `WorkingHours` on purpose: the user app
 *                           returns that table as `workingHours`.
 *   amenities_other         free-text "Other" amenity (admin only)
 *   notes                   admin notes
 *
 * Amenities themselves are NOT a Store column: the admin saves them to
 * StoreAminities (the same links the partner and user apps read). This
 * migration adds the master-list rows the admin form offers that the list
 * lacks (WiFi, Wheelchair Accessibility, TV), unless a matching row exists.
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
  ["owner_name", "`owner_name` VARCHAR(120) NULL DEFAULT NULL"],
  ["salon_classification", "`salon_classification` VARCHAR(1) NULL DEFAULT NULL"],
  ["gloup_offer_status", "`gloup_offer_status` VARCHAR(30) NULL DEFAULT NULL"],
  ["ownership_type", "`ownership_type` VARCHAR(30) NULL DEFAULT NULL"],
  ["uses_computer", "`uses_computer` TINYINT(1) NULL DEFAULT NULL"],
  ["uses_billing_software", "`uses_billing_software` TINYINT(1) NULL DEFAULT NULL"],
  ["billing_software_name", "`billing_software_name` VARCHAR(100) NULL DEFAULT NULL"],
  ["opening_date", "`opening_date` DATE NULL DEFAULT NULL"],
  ["chair_count", "`chair_count` INT NULL DEFAULT NULL"],
  ["employee_count", "`employee_count` INT NULL DEFAULT NULL"],
  ["opening_time", "`opening_time` TIME NULL DEFAULT NULL"],
  ["closing_time", "`closing_time` TIME NULL DEFAULT NULL"],
  ["working_days", "`working_days` JSON NULL DEFAULT NULL"],
  ["amenities_other", "`amenities_other` VARCHAR(255) NULL DEFAULT NULL"],
  ["notes", "`notes` TEXT NULL"],
];

// [name, icon, SQL condition that means "already in the list"]
const AMENITIES = [
  ["WiFi", "mdi:wifi", "REPLACE(REPLACE(LOWER(name), '-', ''), ' ', '') LIKE '%wifi%'"],
  ["Wheelchair Accessibility", "mdi:wheelchair-accessibility", "LOWER(name) LIKE '%wheelchair%'"],
  ["TV", "mdi:television", "LOWER(TRIM(name)) IN ('tv', 'television')"],
];

export async function up({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    console.log(`[migrate] skip: ${TABLE} table does not exist`);
    return;
  }

  for (const [column, definition] of COLUMNS) {
    await addColumnIfMissing(queryInterface, TABLE, column, definition);
  }

  if (!(await tableExists(queryInterface, "Aminities"))) {
    console.log("[migrate] skip amenities: Aminities table does not exist");
    return;
  }
  for (const [name, icon, match] of AMENITIES) {
    const [rows] = await queryInterface.sequelize.query(
      `SELECT COUNT(*) AS cnt FROM \`Aminities\` WHERE ${match}`
    );
    if (Number(rows?.[0]?.cnt || 0) > 0) {
      console.log(`[migrate] skip: amenity "${name}" already exists`);
      continue;
    }
    await queryInterface.sequelize.query(
      "INSERT INTO `Aminities` (`name`, `icon`) VALUES (?, ?)",
      { replacements: [name, icon] }
    );
    console.log(`[migrate] added amenity: ${name}`);
  }
}

export async function down({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, TABLE))) {
    return;
  }
  // Amenity rows are left in place: salons may already be linked to them.
  for (const [column] of [...COLUMNS].reverse()) {
    await dropColumnIfExists(queryInterface, TABLE, column);
  }
}
