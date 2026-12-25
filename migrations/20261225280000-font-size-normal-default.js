/**
 * The partner app opens at the standard text size, which is what every Figma
 * frame is drawn at; "Large" stays one tap away in Settings (10.3). The
 * column shipped earlier today defaulting to large, so rows still holding it
 * were never a choice anyone made.
 * Idempotent: safe to re-run.
 */

import { columnExists } from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  if (!(await columnExists(queryInterface, "Store", "font_size"))) return;
  await queryInterface.sequelize.query(
    "ALTER TABLE `Store` ALTER COLUMN `font_size` SET DEFAULT 'normal'",
  );
  await queryInterface.sequelize.query(
    "UPDATE `Store` SET `font_size` = 'normal' WHERE `font_size` = 'large'",
  );
}

export async function down({ context: queryInterface }) {
  if (!(await columnExists(queryInterface, "Store", "font_size"))) return;
  await queryInterface.sequelize.query(
    "ALTER TABLE `Store` ALTER COLUMN `font_size` SET DEFAULT 'large'",
  );
}
