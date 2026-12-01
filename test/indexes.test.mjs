import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let connection, Models, migration;
before(async () => {
  ({ connection, models: Models } = await setupDatabase());
  migration = await import("../migrations/20261201130000-scale-hot-path-indexes.js");
});
after(shutdown);

const explainKey = async (sql, replacements = {}) => {
  const [rows] = await connection.query(`EXPLAIN ${sql}`, { replacements });
  return rows.map((r) => r.key).filter(Boolean);
};

test("migration created every index and is safe to run twice", async () => {
  const queryInterface = connection.getQueryInterface();
  await migration.up({ context: queryInterface });
  await migration.up({ context: queryInterface });
  for (const [table, name] of migration.INDEXES) {
    const [rows] = await connection.query(
      "SELECT COUNT(*) c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?",
      { replacements: [table, name] }
    );
    assert.equal(Number(rows[0].c) > 0, true, `${table}.${name} missing`);
  }
});

test("hot queries use the new indexes on realistic table sizes", async () => {
  await resetTables(["UserSession", "appointments", "Favourites", "StoreServices", "Reviews"]);

  // Enough rows (and varied values) that a full scan is clearly worse than the index.
  const sessions = Array.from({ length: 4000 }, (_, i) => ({
    user_id: i + 1, token: `U2FsdGVkX1${Buffer.from(String(i * 7919)).toString("base64")}${"x".repeat(200)}`, status: "active",
  }));
  await Models.UserSession.bulkCreate(sessions);
  const appts = Array.from({ length: 4000 }, (_, i) => ({
    user_id: (i % 500) + 1, store_id: (i % 40) + 1, slot_id: (i % 60) + 1, booking_date: new Date(2027, 0, (i % 28) + 1),
    amount: 100, razorpay_id: `order_${i}`, status: i % 9 === 0 ? "cancelled" : "booked",
    payment_status: i % 5 === 0 ? "pending" : "success", created_at: new Date(Date.now() - i * 1000), updated_at: new Date(),
  }));
  await Models.appointments.bulkCreate(appts);
  await Models.Favourites.bulkCreate(Array.from({ length: 4000 }, (_, i) => ({ user_id: (i % 800) + 1, store_id: (i % 300) + 1, status: "active" })));
  await Models.Reviews.bulkCreate(Array.from({ length: 4000 }, (_, i) => ({ rating: 4, user_id: i + 1, store_id: (i % 100) + 1, status: "active" })));
  for (const t of ["UserSession", "appointments", "Favourites", "Reviews"]) await connection.query(`ANALYZE TABLE \`${t}\``);

  const token = sessions[1234].token;
  assert.ok((await explainKey("SELECT * FROM UserSession WHERE token = :t", { t: token })).includes("idx_user_session_token"));
  assert.ok((await explainKey("SELECT * FROM appointments WHERE razorpay_id = :r", { r: "order_77" })).includes("idx_appt_razorpay"));
  assert.ok((await explainKey("SELECT store_id FROM Favourites WHERE user_id = 5 AND status = 'active' AND store_id IN (1,2,3)")).some((k) => k.startsWith("idx_fav")));
  assert.ok((await explainKey("SELECT COUNT(id) FROM appointments WHERE store_id = 3 AND slot_id = 4 AND booking_date >= '2027-01-05' AND booking_date < '2027-01-06'")).some((k) => k.startsWith("idx_appt")));
  assert.ok((await explainKey("SELECT id FROM appointments WHERE payment_status = 'pending' AND status IN ('pending','booked') AND created_at < NOW() - INTERVAL 5 MINUTE")).includes("idx_appt_pay_status_created"));
  assert.ok((await explainKey("SELECT AVG(rating) FROM Reviews WHERE store_id = 7 AND status = 'active'")).includes("idx_reviews_store_status"));
});

test("down() removes the indexes (keeping any a foreign key now depends on) and up() can run again", async () => {
  const queryInterface = connection.getQueryInterface();
  await migration.down({ context: queryInterface });
  const [rows] = await connection.query(
    "SELECT COUNT(DISTINCT INDEX_NAME) c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME IN (?)",
    { replacements: [migration.INDEXES.map(([, n]) => n)] }
  );
  assert.ok(Number(rows[0].c) <= 2, `only FK-bound indexes may remain, found ${rows[0].c}`);
  await migration.up({ context: queryInterface });
});
