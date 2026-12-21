import { addColumnIfMissing } from "../src/core/database/migrationHelpers.js";

export async function up({ context }) {
  await addColumnIfMissing(context, "Banner", "campaign_config", "`campaign_config` JSON NULL");
}

// UAT already had this field. Preserve campaign data across code rollbacks.
export async function down() {}
