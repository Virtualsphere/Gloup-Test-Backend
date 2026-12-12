import { test, after } from "node:test";
import assert from "node:assert/strict";
import { connection, hasReadReplica, runRead, closeConnections } from "../src/core/database/connection.js";

after(async () => {
  await closeConnections();
});

test("every pooled connection gets a large group_concat_max_len", async () => {
  const lens = await Promise.all(
    Array.from({ length: 5 }, async () => {
      const [rows] = await connection.query("SELECT @@session.group_concat_max_len AS v");
      return Number(rows[0].v);
    })
  );
  assert.ok(lens.every((v) => v >= 65535), `got ${lens}`);
});

test("without DB_READ_HOST, runRead uses the primary", async () => {
  assert.equal(hasReadReplica, false);
  const [rows] = await runRead("SELECT 1 AS one");
  assert.equal(rows[0].one, 1);
});

test("GROUP_CONCAT of a long service list is not truncated", async () => {
  const [rows] = await connection.query(
    "SELECT LENGTH(GROUP_CONCAT(REPEAT('x', 200) SEPARATOR ',')) AS len FROM (SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6) t"
  );
  assert.equal(Number(rows[0].len), 6 * 200 + 5);
});

test("a DB_POOL_MAX below the default DB_POOL_MIN still builds a valid pool", async () => {
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync(
    process.execPath,
    ["--env-file=test/.env.test", "--input-type=module", "-e",
     "const m = await import('./src/core/database/connection.js'); await m.connection.query('SELECT 1'); console.log('pool-ok'); await m.closeConnections();"],
    { env: { ...process.env, DB_POOL_MAX: "3" }, encoding: "utf8", timeout: 30000 }
  );
  assert.match(out, /pool-ok/);
});
