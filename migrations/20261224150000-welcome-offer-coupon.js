/**
 * Adds the Home "Welcome gift" coupon of the design (Figma 04 offer pop-up):
 * GLOWNEW, flat 50% off the first booking, for 48 hours after sign-up
 * (WELCOME_OFFER_HOURS). GET /v2/home/welcome-offer returns it to new users.
 *
 * Test servers only: it runs where Razorpay is in test mode (RZPAY_ID starts
 * with rzp_test_), so it does nothing on production. There the coupon is
 * created from the admin panel.
 *
 * Safe to re-run: a GLOWNEW row that already exists is left as it is.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

const TABLE = "Coupons";
const CODE = process.env.WELCOME_COUPON_CODE || "GLOWNEW";

export async function up({ context: queryInterface }) {
  if (!String(process.env.RZPAY_ID || "").startsWith("rzp_test_")) {
    console.log("[migrate] skip welcome coupon: not a test server");
    return;
  }
  if (!(await tableExists(queryInterface, TABLE))) {
    console.log(`[migrate] skip: ${TABLE} table does not exist`);
    return;
  }
  const { sequelize } = queryInterface;
  const [rows] = await sequelize.query("SELECT id FROM `Coupons` WHERE code = :code LIMIT 1", {
    replacements: { code: CODE },
  });
  if (rows.length) {
    console.log(`[migrate] skip: coupon ${CODE} already exists`);
    return;
  }
  await sequelize.query(
    "INSERT INTO `Coupons` (code, discount_type, discount_value, usage_limit, start_date, end_date, description, status) " +
      "VALUES (:code, 'percentage', 50, 1, NULL, NULL, :description, 'active')",
    {
      replacements: {
        code: CODE,
        description: "Up to ₹100 off on any service. Valid for 48 hours.",
      },
    },
  );
  console.log(`[migrate] added welcome coupon ${CODE}`);
}

// Leave the coupon: bookings may already reference it.
export async function down() {}
