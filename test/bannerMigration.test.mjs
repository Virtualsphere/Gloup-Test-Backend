import { test } from "node:test";
import assert from "node:assert/strict";
import { up, down } from "../migrations/20261221140000-banner-campaign-config.js";

test("Banner migration adds nullable JSON once and preserves existing campaigns", async () => {
  const statements = [];
  const context = { sequelize: { async query(sql, options) {
    if (options) {
      assert.deepEqual(options.replacements, ["Banner", "campaign_config"]);
      return [[{ cnt: statements.length }]];
    }
    statements.push(sql);
  } } };
  await up({ context });
  await up({ context });
  await down({ context });
  assert.deepEqual(statements, ["ALTER TABLE `Banner` ADD COLUMN `campaign_config` JSON NULL"]);
});
