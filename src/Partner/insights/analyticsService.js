import { Sequelize } from "sequelize";
import { connection } from "../../core/database/connection.js";
import { compactInr, storeHeader } from "./insightsService.js";
import { istDate } from "../../core/utils/storeOffers.js";

const SELECT = Sequelize.QueryTypes.SELECT;
const IST_DAY = "DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE))";

/** Plans whose name marks them as the entry tier - analytics stays locked. */
const ENTRY_PLAN = /starter|free|basic|trial/i;

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const BANDS = [
  { key: "morning", label: "9–12", from: 9, to: 12 },
  { key: "noon", label: "12–3", from: 12, to: 15 },
  { key: "evening", label: "3–6", from: 15, to: 18 },
  { key: "night", label: "6–9", from: 18, to: 21 },
];

/** The partner's current plan, and whether it unlocks analytics (7.5). */
export async function planState(storeId) {
  const [row] = await connection.query(
    `SELECT p.plan_name, s.end_date
     FROM PartnerSubscriptions s
     LEFT JOIN PartnerSubscriptionPlans p ON p.plan_id = s.plan_id
     WHERE s.salon_id = :storeId AND s.payment_status = 'paid' AND s.is_active = 1
     ORDER BY s.end_date DESC LIMIT 1`,
    { replacements: { storeId }, type: SELECT },
  ).catch(() => []);

  const planName = row?.plan_name || "Starter";
  const premium = Boolean(row?.plan_name) && !ENTRY_PLAN.test(planName);
  return { plan_name: planName, premium };
}

/** 7.5 Analytics - the real numbers, or a blurred preview with the lock. */
export async function getAnalytics(storeId) {
  const plan = await planState(storeId);
  const since = (() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return istDate(d);
  })();

  const store = await storeHeader(storeId);
  const locked = {
    store,
    locked: true,
    plan_name: plan.plan_name,
    title: "Analytics is on Premium",
    body: "See peak hours, profile views, cancellation rate and gender revenue.",
    cta: "See plans",
  };
  if (!plan.premium) return locked;

  const slots = await connection.query(
    `SELECT WEEKDAY(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE)) AS weekday,
            HOUR(sl.\`from\`) AS hour, COUNT(*) AS bookings
     FROM appointments a
     LEFT JOIN Slots sl ON sl.id = a.slot_id
     WHERE a.store_id = :storeId AND ${IST_DAY} >= :since
       AND a.status NOT IN ('cancelled','refunded') AND sl.\`from\` IS NOT NULL
     GROUP BY weekday, hour`,
    { replacements: { storeId, since }, type: SELECT },
  );

  const grid = BANDS.map((band) => ({
    band: band.label,
    days: DAY_NAMES.map(() => 0),
  }));
  let peak = 0;
  for (const row of slots) {
    const bandIndex = BANDS.findIndex(
      (b) => Number(row.hour) >= b.from && Number(row.hour) < b.to,
    );
    const dayIndex = Number(row.weekday);
    if (bandIndex < 0 || dayIndex < 0 || dayIndex > 6) continue;
    grid[bandIndex].days[dayIndex] += Number(row.bookings);
    peak = Math.max(peak, grid[bandIndex].days[dayIndex]);
  }

  const [rates] = await connection.query(
    `SELECT SUM(CASE WHEN a.status IN ('cancelled','refunded') THEN 1 ELSE 0 END) AS cancelled,
            COUNT(*) AS total
     FROM appointments a
     WHERE a.store_id = :storeId AND ${IST_DAY} >= :since`,
    { replacements: { storeId, since }, type: SELECT },
  );
  const total = Number(rates?.total || 0);
  const cancelled = Number(rates?.cancelled || 0);

  const [views] = await connection.query(
    `SELECT COALESCE(SUM(views), 0) AS views FROM StoreProfileViews
     WHERE store_id = :storeId AND view_date >= :since`,
    { replacements: { storeId, since }, type: SELECT },
  );

  const gender = await connection.query(
    `SELECT ss.service_for AS gender, COALESCE(SUM(ai.service_amount), 0) AS revenue
     FROM appointment_items ai
     INNER JOIN appointments a ON a.id = ai.appointment_id
     INNER JOIN StoreServices ss ON ss.id = ai.service_id
     WHERE a.store_id = :storeId AND ${IST_DAY} >= :since AND a.status = 'completed'
     GROUP BY ss.service_for`,
    { replacements: { storeId, since }, type: SELECT },
  );
  const women = Number(gender.find((g) => g.gender === "female")?.revenue || 0);
  const men = Number(gender.find((g) => g.gender === "male")?.revenue || 0);

  return {
    store,
    locked: false,
    plan_name: plan.plan_name,
    since_label: "Last 30 days",
    peak: {
      title: "Peak booking times",
      days: DAY_NAMES,
      rows: grid,
      max: peak,
    },
    tiles: [
      {
        label: "Cancellation rate",
        value_label: total ? `${Math.round((cancelled / total) * 100)}%` : "0%",
      },
      {
        label: "Profile views",
        value_label: Number(views?.views || 0).toLocaleString("en-IN"),
      },
      { label: "Revenue · women", value_label: compactInr(women) },
      { label: "Revenue · men", value_label: compactInr(men) },
    ],
  };
}

/** Counted when a customer opens the salon in the GloUp app. */
export function countProfileView(storeId) {
  if (!storeId) return;
  connection
    .query(
      `INSERT INTO StoreProfileViews (store_id, view_date, views) VALUES (:storeId, :day, 1)
       ON DUPLICATE KEY UPDATE views = views + 1`,
      { replacements: { storeId, day: istDate() } },
    )
    .catch(() => {});
}
