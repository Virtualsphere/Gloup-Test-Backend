import { test } from "node:test";
import assert from "node:assert/strict";
import { partnerV2Ready, publicFeatures } from "../src/core/utils/featureFlags.js";

test("PARTNER_V2_READY is off unless explicitly true", () => {
  delete process.env.PARTNER_V2_READY;
  assert.equal(partnerV2Ready(), false);
  process.env.PARTNER_V2_READY = "yes";
  assert.equal(partnerV2Ready(), false);
  process.env.PARTNER_V2_READY = " TRUE ";
  assert.equal(partnerV2Ready(), true);
  assert.deepEqual(publicFeatures(), { partnerV2Ready: true });
  delete process.env.PARTNER_V2_READY;
});
