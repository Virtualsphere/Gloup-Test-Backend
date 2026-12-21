import { test } from "node:test";
import assert from "node:assert/strict";
import { isCouponValidForContext, couponServiceCategoryIds } from "../src/core/utils/sqlAndCouponHelpers.js";

const coupon = (extra = {}) => ({ code: "GLOUPLUXE", status: "active", ...extra });

test("a coupon with no service categories applies to any booking", () => {
  assert.equal(isCouponValidForContext(coupon(), { serviceCategoryIds: [5] }), true);
  assert.equal(isCouponValidForContext(coupon({ service_category_ids: [] }), { serviceCategoryIds: [5] }), true);
});

test("a coupon limited to hair spa / facials is refused for a haircut only", () => {
  const luxe = coupon({ service_category_ids: [11, 7] });
  assert.equal(isCouponValidForContext(luxe, { serviceCategoryIds: [5] }), false);
  assert.equal(isCouponValidForContext(luxe, { serviceCategoryIds: [5, 11] }), true, "one matching service is enough");
});

test("when the caller does not know the services, the category limit is not applied", () => {
  assert.equal(isCouponValidForContext(coupon({ service_category_ids: [11] }), {}), true);
});

test("service_category_ids can arrive as a JSON string", () => {
  assert.deepEqual(couponServiceCategoryIds({ service_category_ids: "[11, 7]" }), [11, 7]);
  assert.deepEqual(couponServiceCategoryIds({ service_category_ids: "nope" }), []);
});
