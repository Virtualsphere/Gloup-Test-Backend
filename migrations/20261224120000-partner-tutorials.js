/**
 * Partner app "Learn GloUp" tutorial videos (Figma 3.6).
 * PartnerTutorials: the catalogue (video_url/thumbnail_url filled in by GloUp
 * once the videos are uploaded). PartnerTutorialViews: which salon watched what.
 * Idempotent: safe to re-run.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

const SEED = [
  ["Check in a customer with OTP", 100],
  ["Start & complete a service", 125],
  ["Reply to a review", 115],
  ["Cancel a booking", 150],
  ["When do I get my money?", 80],
];

export async function up({ context: queryInterface }) {
  const sequelize = queryInterface.sequelize;

  if (!(await tableExists(queryInterface, "PartnerTutorials"))) {
    await sequelize.query(`
      CREATE TABLE PartnerTutorials (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(160) NOT NULL,
        duration_seconds INT NOT NULL DEFAULT 0,
        video_url VARCHAR(500) NULL,
        thumbnail_url VARCHAR(500) NULL,
        sort_order INT NOT NULL DEFAULT 0,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    for (let i = 0; i < SEED.length; i += 1) {
      await sequelize.query(
        "INSERT INTO PartnerTutorials (title, duration_seconds, sort_order) VALUES (?, ?, ?)",
        { replacements: [SEED[i][0], SEED[i][1], i + 1] }
      );
    }
  }

  if (!(await tableExists(queryInterface, "PartnerTutorialViews"))) {
    await sequelize.query(`
      CREATE TABLE PartnerTutorialViews (
        partner_id INT NOT NULL,
        tutorial_id INT NOT NULL,
        watched_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (partner_id, tutorial_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query("DROP TABLE IF EXISTS PartnerTutorialViews");
  await queryInterface.sequelize.query("DROP TABLE IF EXISTS PartnerTutorials");
}
