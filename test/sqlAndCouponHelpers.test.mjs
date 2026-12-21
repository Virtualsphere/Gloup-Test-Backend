import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  escapeLikePattern,
  extractCouponCityScope,
  isCouponValidForContext,
  deduplicateCategoriesByName,
  applyServicePricing,
} from "../src/core/utils/sqlAndCouponHelpers.js";
import { formatSalonList } from "../src/core/services/ResponseFormatter.js";

describe("escapeLikePattern (BUG-07)", () => {
  it("escapes % _ and ! so literal wildcards do not match everything", () => {
    assert.equal(escapeLikePattern("%%%"), "!%!%!%");
    assert.equal(escapeLikePattern("hair_cut%"), "hair!_cut!%");
    assert.equal(escapeLikePattern("wow!100%"), "wow!!100!%");
    assert.equal(escapeLikePattern(null), "");
  });
});

describe("extractCouponCityScope & isCouponValidForContext (BUG-20 / BUG-23)", () => {
  it("detects Indore restriction from code and description", () => {
    const indore = {
      id: 1,
      code: "INDORE50",
      description: "Flat ₹50 off on salon bookings in Indore",
      status: "active",
    };
    assert.deepEqual(extractCouponCityScope(indore), ["indore"]);
    assert.equal(isCouponValidForContext(indore, { storeCity: "Indore" }), true);
    assert.equal(isCouponValidForContext(indore, { storeCity: "Chennai" }), false);
    assert.equal(isCouponValidForContext(indore, { storeCity: null }), true);
  });

  it("allows global coupons in any city when active and within dates", () => {
    const gloup20 = {
      id: 2,
      code: "GLOUP20",
      description: "Flat 20% off across all partner salons",
      status: "active",
      start_date: "2025-01-01T00:00:00Z",
      end_date: "2099-01-01T00:00:00Z",
    };
    assert.deepEqual(extractCouponCityScope(gloup20), []);
    assert.equal(isCouponValidForContext(gloup20, { storeCity: "Chennai" }), true);
    assert.equal(isCouponValidForContext(gloup20, { storeCity: "Indore" }), true);
  });

  it("rejects expired or inactive coupons", () => {
    const expired = {
      id: 3,
      code: "OLD10",
      status: "active",
      end_date: "2020-01-01T00:00:00Z",
    };
    assert.equal(
      isCouponValidForContext(expired, { now: new Date("2026-12-15T00:00:00Z") }),
      false
    );
    assert.equal(
      isCouponValidForContext({ id: 4, code: "OFF", status: "inactive" }),
      false
    );
  });
});

describe("deduplicateCategoriesByName (BUG-19)", () => {
  it("keeps one entry per normalized category name and prefers imageUrl", () => {
    const result = deduplicateCategoriesByName([
      { id: 10, label: "Hair Color", imageUrl: null },
      { id: 8, label: "Haircut", imageUrl: "/img/haircut.png" },
      { id: 3, label: " hair  color ", imageUrl: "/img/color.png" },
    ]);
    assert.equal(result.length, 2);
    assert.equal(result[0].label, " hair  color ");
    assert.equal(result[0].imageUrl, "/img/color.png");
    assert.equal(result[1].label, "Haircut");
  });
});

describe("applyServicePricing & formatSalonList matched ordering (BUG-08 / BUG-09)", () => {
  it("resolves tier_discounts and category discounts in search rows", () => {
    const categoryDiscounts = new Map([[7, 25]]);
    const priced = applyServicePricing(
      [
        { service_id: 1, service_name: "Shave", amount: 100, discounted_amount: 59, tier_discounts: "[19, 39]", service_category: 1 },
        { service_id: 2, service_name: "Spa", amount: 200, discounted_amount: 150, tier_discounts: null, service_category: 7 },
      ],
      0,
      categoryDiscounts
    );
    assert.equal(priced[0].discounted_amount, 19);
    assert.equal(priced[1].discounted_amount, 150);
  });

  it("prioritizes matched search services and resolves discounted price in formatSalonList", () => {
    const categoryDiscounts = new Map();
    const formatted = formatSalonList({
      page: 1,
      limit: 10,
      totalRecords: 1,
      lat: 13.08,
      lng: 80.27,
      pricingCtx: { bookingCount: 0, categoryDiscounts },
      rawData: [
        {
          id: 5,
          name: "New Sathish Salon",
          store_type: "male",
          rating: 4.5,
          reviewCount: 10,
          distance: 1.2,
          latitude: 13.08,
          longitude: 80.27,
          serviceName: "Haircut",
          servicePrice: 59,
          servicesList: JSON.stringify([
            { name: "Shave", price: 59, discountedPrice: 59, important: 1, matched: 0, tierDiscounts: "[19]", serviceCategory: 2 },
            { name: "Haircut", price: 120, discountedPrice: 99, important: 0, matched: 1, tierDiscounts: "[79]", serviceCategory: 1 },
          ]),
        },
      ],
    });
    assert.equal(formatted.data[0].dynamicServices[0].name, "Haircut");
    assert.equal(formatted.data[0].dynamicServices[0].discountedPrice, 79);
    assert.equal(formatted.data[0].servicePrice, 79);
  });
});
