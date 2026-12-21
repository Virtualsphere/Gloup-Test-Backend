import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveBillLines } from "../src/core/services/billLines.js";

test("no coupon: discount 0, GST is 5% of the price", () => {
  const r = deriveBillLines({ discounted_amount: 349, is_discounted: 0, gst: 5 }, [{ amount: 349 }]);
  assert.deepEqual(r, { coupon_discount: 0, gst_amount: 17.45 });
});

test("coupon: discount is items minus the stored after-coupon price", () => {
  const r = deriveBillLines({ discounted_amount: 249, is_discounted: 1, gst: 5 }, [{ amount: 200 }, { amount: 149 }]);
  assert.deepEqual(r, { coupon_discount: 100, gst_amount: 12.45 });
});

test("very old rows with GST in rupees and no stored price still work", () => {
  const r = deriveBillLines({ discounted_amount: null, is_discounted: 0, gst: 45 }, [{ amount: 900 }]);
  assert.deepEqual(r, { coupon_discount: 0, gst_amount: 45 });
});
