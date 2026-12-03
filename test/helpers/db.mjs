// Test database bootstrap. Point the DEV_DB_* / DB_PORT / REDIS_URL env vars at
// THROWAWAY MySQL and Redis instances (see test/README.md) before importing.
//
// The models cannot be synced onto an empty MySQL 8 database as-is (a couple of
// foreign keys reference columns of a different integer width; production was
// created long ago). Tests only need the tables and columns, so FK references
// are stripped before sync(). Never run this against a real database.

const required = ["DEV_DB_HOST", "DEV_DB_NAME", "DEV_DB_USERNAME", "DEV_DB_PASSWORD", "REDIS_URL"];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing ${name}: tests need a throwaway DB and Redis`);
}
if (!/^(127\.0\.0\.1|localhost)$/.test(process.env.DEV_DB_HOST) || !/test/i.test(process.env.DEV_DB_NAME)) {
  throw new Error("Refusing to run: DB must be local and its name must contain 'test'");
}
process.env.NODE_ENV = "development";

const { connection } = await import("../../src/core/database/connection.js");
const models = await import("../../src/core/database/models/index.js");
const redisClient = (await import("../../src/core/database/redisClient.js")).default;

let ready = false;
export async function setupDatabase() {
  if (ready) return { connection, models, redisClient };
  for (const model of Object.values(models)) {
    if (!model?.rawAttributes) continue;
    for (const attr of Object.values(model.rawAttributes)) delete attr.references;
    model.refreshAttributes();
  }
  await connection.sync({ force: false });
  // Tables that only exist as migrations (wallet_topups, webhook events, ...).
  const { runPendingMigrations } = await import("../../src/core/database/migrator.js");
  await runPendingMigrations();
  ready = true;
  return { connection, models, redisClient };
}

export async function resetTables(tables) {
  await connection.query("SET FOREIGN_KEY_CHECKS=0");
  for (const t of tables) await connection.query(`TRUNCATE TABLE \`${t}\``);
  await connection.query("SET FOREIGN_KEY_CHECKS=1");
}

export async function shutdown() {
  await redisClient.quit().catch(() => {});
  await connection.close().catch(() => {});
}
