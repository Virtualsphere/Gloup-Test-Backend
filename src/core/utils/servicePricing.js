import * as Models from "../database/models/index.js";
const { CategoryDiscounts } = Models;
import sequelize from "sequelize";
const { Op } = sequelize;
export { resolveDiscountedAmount } from "./resolveDiscountedAmount.js";

/**
 * Every service category currently inside an active CategoryDiscounts
 * window (starts_at <= now <= ends_at), as a Map<category_id, percent>.
 * Overlapping windows are rejected at save time (see addCategoryDiscount in
 * AdminDbController.js), so at most one row per category can match here.
 * Call once per request and look up per service — cheap, small table.
 */
export async function getActiveCategoryDiscountsMap() {
  const now = new Date();
  const rows = await CategoryDiscounts.findAll({
    where: {
      starts_at: { [Op.lte]: now },
      ends_at: { [Op.gte]: now },
    },
    attributes: ["category_id", "discount_percent"],
    raw: true,
  });
  return new Map(rows.map((r) => [r.category_id, Number(r.discount_percent)]));
}
