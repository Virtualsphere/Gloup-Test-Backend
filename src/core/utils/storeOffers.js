/**
 * Partner offers (06B) as the customer app sees them: while an offer is live,
 * inside its dates, inside its quiet hours and under its booking limit, its
 * services are priced at the offer price.
 *
 * Nothing is written onto the service row, so a paused offer immediately
 * prices at the regular amount again.
 */
import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** Minutes since midnight, IST. */
export function istMinutesNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  return (
    Number(parts.find((p) => p.type === "hour").value) * 60 +
    Number(parts.find((p) => p.type === "minute").value)
  );
}

export const istDate = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);

const toMinutes = (time) => {
  const m = String(time || "").match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Bookings taken while each offer has been running, for the booking limit. */
async function bookingsUsed(offerIds) {
  if (!offerIds.length) return new Map();
  const rows = await connection.query(
    `SELECT o.id AS offer_id, COUNT(DISTINCT a.id) AS cnt
     FROM StoreOffers o
     INNER JOIN StoreOfferServices os ON os.offer_id = o.id
     INNER JOIN appointment_items ai ON ai.service_id = os.service_id
     INNER JOIN appointments a ON a.id = ai.appointment_id AND a.store_id = o.store_id
     WHERE o.id IN (:offerIds)
       AND a.status NOT IN ('cancelled','refunded')
       AND a.created_at >= o.created_at
     GROUP BY o.id`,
    { replacements: { offerIds }, type: SELECT },
  );
  return new Map(rows.map((r) => [Number(r.offer_id), Number(r.cnt)]));
}

/**
 * Offers of these stores that are live right now, with how many bookings they
 * have taken. `ignoreWindow` keeps the offer even when the clock is outside
 * its quiet hours - the partner app uses that to show its own offers.
 */
export async function loadOffers(storeIds, { ignoreWindow = false } = {}) {
  const ids = [...new Set((storeIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return [];

  const today = istDate();
  const offers = await connection.query(
    `SELECT * FROM StoreOffers
     WHERE store_id IN (:ids) AND status = 'live'
       AND starts_on <= :today AND ends_on >= :today`,
    { replacements: { ids, today }, type: SELECT },
  );
  if (!offers.length) return [];

  const used = await bookingsUsed(offers.map((o) => o.id));
  const minutes = istMinutesNow();

  return offers
    .map((offer) => ({ ...offer, bookings_used: used.get(Number(offer.id)) || 0 }))
    .filter((offer) => {
      if (offer.booking_limit && offer.bookings_used >= offer.booking_limit) {
        return false;
      }
      if (ignoreWindow) return true;
      const from = toMinutes(offer.quiet_from);
      const to = toMinutes(offer.quiet_to);
      if (from === null || to === null) return true;
      return minutes >= from && minutes < to;
    });
}

/** service_id -> offer price, for every store passed in. */
export async function getActiveOfferPrices(storeIds) {
  const offers = await loadOffers(storeIds);
  if (!offers.length) return new Map();
  const rows = await connection.query(
    "SELECT offer_id, service_id, offer_amount FROM StoreOfferServices WHERE offer_id IN (:offerIds)",
    { replacements: { offerIds: offers.map((o) => o.id) }, type: SELECT },
  );
  const prices = new Map();
  for (const row of rows) {
    const price = Number(row.offer_amount);
    const serviceId = Number(row.service_id);
    const current = prices.get(serviceId);
    // Lowest wins if a service somehow sits in two live offers.
    if (current === undefined || price < current) prices.set(serviceId, price);
  }
  return prices;
}

/**
 * Stamps `offer_amount` on service rows so `resolveDiscountedAmount` can use
 * it. Rows without a live offer are returned untouched.
 */
export async function attachOfferPrices(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const storeIds = rows.map((r) => r?.store_id).filter(Boolean);
  if (!storeIds.length) return rows;
  let prices;
  try {
    prices = await getActiveOfferPrices(storeIds);
  } catch (error) {
    // Pricing must not fail because of offers: fall back to regular prices.
    console.warn("[Offers] could not load offer prices:", error?.message || error);
    return rows;
  }
  if (!prices.size) return rows;
  for (const row of rows) {
    const price = prices.get(Number(row?.id));
    if (price !== undefined) row.offer_amount = price;
  }
  return rows;
}

/** "212 views" on the offer card - counted once per salon view. */
export function countOfferView(storeId) {
  const today = istDate();
  connection
    .query(
      `UPDATE StoreOffers SET views = views + 1
       WHERE store_id = :storeId AND status = 'live'
         AND starts_on <= :today AND ends_on >= :today`,
      { replacements: { storeId, today } },
    )
    .catch(() => {});
}
