/**
 * Boosts (09) as the customer app sees them: while a boost is live and paid,
 * the salon sorts first for customers inside its radius, and every time it is
 * shown counts towards "Seen by" (9.4).
 */
import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";
import { istDate } from "./storeOffers.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** Live, paid boosts among these stores. */
export async function loadBoosts(storeIds) {
  const ids = [...new Set((storeIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return [];
  const today = istDate();
  return connection
    .query(
      `SELECT id, store_id, placements, radius_km FROM StoreBoosts
       WHERE store_id IN (:ids) AND status IN ('scheduled','live')
         AND payment_status = 'paid'
         AND starts_on <= :today AND ends_on >= :today`,
      { replacements: { ids, today }, type: SELECT },
    )
    .catch(() => []);
}

/**
 * Sorts boosted salons first, keeping the order the query gave them inside
 * each group. A salon only wins the top spot for customers inside its radius,
 * so rows carry their distance when there is one.
 */
export async function rankBoostedFirst(rows, { placement = "top_list" } = {}) {
  if (!Array.isArray(rows) || rows.length < 2) return rows;
  const boosts = await loadBoosts(rows.map((r) => r?.id ?? r?.store_id));
  if (!boosts.length) return rows;

  const byStore = new Map();
  for (const boost of boosts) {
    if (!String(boost.placements || "").includes(placement)) continue;
    byStore.set(Number(boost.store_id), boost);
  }
  if (!byStore.size) return rows;

  const distanceKm = (row) => {
    const metres = Number(row?.distance_m);
    if (Number.isFinite(metres)) return metres / 1000;
    const km = Number(row?.distance ?? row?.distanceKm ?? row?.minDistanceKm);
    return Number.isFinite(km) ? km : null;
  };

  const boosted = [];
  const rest = [];
  for (const row of rows) {
    const boost = byStore.get(Number(row?.id ?? row?.store_id));
    const km = distanceKm(row);
    const inRange = boost && (km === null || km <= Number(boost.radius_km));
    (inRange ? boosted : rest).push(row);
  }
  return [...boosted, ...rest];
}

/** "Seen by" – counted once per salon per listing a customer is shown. */
export function countBoostImpressions(storeIds) {
  const ids = [...new Set((storeIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return;
  const today = istDate();
  connection
    .query(
      `UPDATE StoreBoosts SET impressions = impressions + 1
       WHERE store_id IN (:ids) AND status IN ('scheduled','live')
         AND payment_status = 'paid'
         AND starts_on <= :today AND ends_on >= :today`,
      { replacements: { ids, today } },
    )
    .catch(() => {});
}
