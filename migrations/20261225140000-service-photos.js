/**
 * Partner app "06 Services": the GloUp photo library the add flow picks from
 * (6.4 - 6.6). Partners never upload: every service gets a GloUp photo, so the
 * customer menu never looks empty.
 *
 * Seeded from the category images that already exist in this environment, one
 * per group and marked as that group's default. Real GloUp artwork replaces
 * these by inserting more rows - the app reads whatever is in the table.
 * Idempotent: safe to re-run.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;

  if (!(await tableExists(queryInterface, "ServicePhotos"))) {
    await sequelize.query(`
      CREATE TABLE ServicePhotos (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        group_key VARCHAR(64) NOT NULL,
        label VARCHAR(80) NOT NULL,
        url VARCHAR(512) NOT NULL,
        is_default TINYINT(1) NOT NULL DEFAULT 0,
        sort INT NOT NULL DEFAULT 0,
        status ENUM('active','inactive') NOT NULL DEFAULT 'active',
        KEY idx_service_photo_group (group_key, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }

  const [rows] = await sequelize.query("SELECT COUNT(*) AS cnt FROM ServicePhotos");
  const count = Number(rows?.[0]?.cnt ?? rows?.cnt ?? 0);
  if (count > 0) return;

  // One photo per category that has an image; the group key is the slugged name.
  await sequelize.query(`
    INSERT INTO ServicePhotos (group_key, label, url, is_default, sort)
    SELECT LOWER(REPLACE(REPLACE(TRIM(c.name), ' ', '_'), '&', 'and')),
           TRIM(c.name), c.image, 1, 0
    FROM category c
    WHERE c.image IS NOT NULL AND c.image <> '' AND c.status = 'active'
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query("DROP TABLE IF EXISTS ServicePhotos");
}
