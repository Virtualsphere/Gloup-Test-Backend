/**
 * Admin notifications scheduled for later (Notification > Add Notification >
 * Schedule). A row waits as 'scheduled' until scheduled_at; the every-minute
 * cron (CronHelper.scheduleAdminNotifications) then sends it exactly like an
 * instant notification and records the result here.
 * Idempotent: no-op if the table already exists.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

const TABLE = "ScheduledAdminNotifications";

export async function up({ context: queryInterface }) {
  if (await tableExists(queryInterface, TABLE)) return;
  await queryInterface.sequelize.query(`
    CREATE TABLE ${TABLE} (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      notification_type VARCHAR(20) NOT NULL,
      sent_to VARCHAR(20) NULL,
      store_id BIGINT NULL,
      loyalty_status VARCHAR(100) NULL,
      title VARCHAR(255) NULL,
      description LONGTEXT NULL,
      image VARCHAR(1024) NULL,
      scheduled_at DATETIME NOT NULL,
      status ENUM('scheduled','sending','sent','failed','cancelled') NOT NULL DEFAULT 'scheduled',
      notification_id INT NULL,
      result_message TEXT NULL,
      sent_at DATETIME NULL,
      cancelled_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_sched_admin_notif_due (status, scheduled_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`DROP TABLE IF EXISTS ${TABLE}`);
}
