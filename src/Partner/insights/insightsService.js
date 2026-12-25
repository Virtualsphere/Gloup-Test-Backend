import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { inr } from "../catalog/catalogService.js";
import { istDate } from "../../core/utils/storeOffers.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** Bookings that count as money earned. */
const EARNED = "a.status = 'completed'";
const BOOKED = "a.status NOT IN ('cancelled','refunded')";

/** IST day of a booking, as a SQL expression. */
const IST_DAY = "DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE))";

/**
 * 7.7 Payouts. The commission and gateway rates come straight from the
 * design's worked example (₹12,480 → ₹1,123 + ₹71 → ₹11,286) and are still an
 * open decision, so they live here as one set of constants: change these and
 * every payout screen follows.
 */
export const PAYOUT = {
  commission_pct: 9,
  gateway_pct: 0.57,
  /** Money for a day's bookings lands the next day (T+1). */
  settle_after_days: 1,
};

/** "₹2.41 L" for big numbers, "₹12,480" below a lakh. */
export const compactInr = (amount) => {
  const value = Math.round(Number(amount) || 0);
  if (value >= 100000) {
    const lakhs = value / 100000;
    return `₹${lakhs.toFixed(lakhs >= 10 ? 1 : 2)} L`;
  }
  return inr(value);
};

const dayLabel = (date, { weekday = false } = {}) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    {
      ...(weekday ? { weekday: "short" } : {}),
      day: "numeric",
      month: "short",
      timeZone: "Asia/Kolkata",
    },
  );

const addDays = (date, days) => {
  const d = new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`);
  d.setDate(d.getDate() + days);
  return istDate(d);
};

const monthStart = (date) => `${String(date).slice(0, 7)}-01`;

const lastMonthRange = (today) => {
  const start = monthStart(today);
  const end = addDays(start, -1);
  return { from: monthStart(end), to: end };
};

/** The ranges behind the "This month" dropdown (7.1 / 7.2). */
export function resolveRange(range = "this_month") {
  const today = istDate();
  switch (range) {
    case "today":
      return { key: range, label: "Today", from: today, to: today };
    case "7d":
      return {
        key: range,
        label: "Last 7 days",
        from: addDays(today, -6),
        to: today,
      };
    case "30d":
      return {
        key: range,
        label: "Last 30 days",
        from: addDays(today, -29),
        to: today,
      };
    case "last_month": {
      const r = lastMonthRange(today);
      return { key: range, label: "Last month", from: r.from, to: r.to };
    }
    default:
      return {
        key: "this_month",
        label: "This month",
        from: monthStart(today),
        to: today,
      };
  }
}

export const RANGE_OPTIONS = [
  { key: "today", label: "Today" },
  { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" },
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
];

/** The salon strip at the top of 7.1 / 7.3 / 7.5. */
export async function storeHeader(storeId) {
  const [store] = await connection.query(
    "SELECT name, is_online FROM Store WHERE id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  const name = (store?.name || "Your salon").trim();
  return {
    name,
    initials:
      name
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() || "")
        .join("") || "GL",
    is_live: store?.is_online !== false,
  };
}

async function totals(storeId, from, to) {
  const [row] = await connection.query(
    `SELECT COALESCE(SUM(CASE WHEN ${EARNED} THEN a.amount ELSE 0 END), 0) AS revenue,
            SUM(CASE WHEN ${EARNED} THEN 1 ELSE 0 END) AS completed,
            SUM(CASE WHEN ${BOOKED} THEN 1 ELSE 0 END) AS booked
     FROM appointments a
     WHERE a.store_id = :storeId AND ${IST_DAY} BETWEEN :from AND :to`,
    { replacements: { storeId, from, to }, type: SELECT },
  );
  return {
    revenue: Number(row?.revenue || 0),
    completed: Number(row?.completed || 0),
    booked: Number(row?.booked || 0),
  };
}

/** 7.1 Insights · Sales. */
export async function getSales(storeId, query = {}) {
  const range = resolveRange(query.range);
  const now = await totals(storeId, range.from, range.to);

  // The same number of days immediately before, for the change arrow.
  const span =
    Math.round(
      (new Date(`${range.to}T12:00:00+05:30`) -
        new Date(`${range.from}T12:00:00+05:30`)) /
        86400000,
    ) + 1;
  const prev = await totals(
    storeId,
    addDays(range.from, -span),
    addDays(range.from, -1),
  );
  const changePct = prev.revenue
    ? Math.round(((now.revenue - prev.revenue) / prev.revenue) * 100)
    : null;

  const daily = await connection.query(
    `SELECT ${IST_DAY} AS day,
            COALESCE(SUM(CASE WHEN ${EARNED} THEN a.amount ELSE 0 END), 0) AS revenue
     FROM appointments a
     WHERE a.store_id = :storeId AND ${IST_DAY} BETWEEN :from AND :to
     GROUP BY day ORDER BY day ASC`,
    { replacements: { storeId, from: range.from, to: range.to }, type: SELECT },
  );
  const byDay = new Map(
    daily.map((d) => [String(d.day).slice(0, 10), Number(d.revenue)]),
  );
  const series = [];
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) {
    series.push({
      date: day,
      revenue: byDay.get(day) || 0,
      is_today: day === istDate(),
    });
  }

  const services = await connection.query(
    `SELECT COALESCE(ss.service_name, 'Other') AS name,
            COUNT(*) AS done,
            COALESCE(SUM(ai.service_amount), 0) AS revenue
     FROM appointment_items ai
     INNER JOIN appointments a ON a.id = ai.appointment_id
     LEFT JOIN StoreServices ss ON ss.id = ai.service_id
     WHERE a.store_id = :storeId AND ${IST_DAY} BETWEEN :from AND :to AND ${EARNED}
     GROUP BY name ORDER BY revenue DESC LIMIT 10`,
    { replacements: { storeId, from: range.from, to: range.to }, type: SELECT },
  );

  return {
    store: await storeHeader(storeId),
    range: { ...range, options: RANGE_OPTIONS },
    revenue: now.revenue,
    revenue_label: compactInr(now.revenue),
    change_pct: changePct,
    change_label: changePct === null ? null : `${changePct > 0 ? "↑" : "↓"} ${Math.abs(changePct)}%`,
    completed: now.completed,
    booked: now.booked,
    completed_sub_label: `of ${now.booked} booked`,
    chart: {
      label: "Daily revenue",
      range_label: `${dayLabel(range.from).replace(/\s\w+$/, "")}–${dayLabel(range.to)}`,
      points: series,
      max: series.reduce((m, p) => Math.max(m, p.revenue), 0),
    },
    services: services.map((s) => ({
      name: s.name,
      done: Number(s.done),
      done_label: `${Number(s.done)} done`,
      revenue: Number(s.revenue),
      revenue_label: inr(s.revenue),
    })),
  };
}

/** 7.2 Sales · Daily. */
export async function getDailySales(storeId, query = {}) {
  const range = resolveRange(query.range);
  const rows = await connection.query(
    `SELECT ${IST_DAY} AS day,
            SUM(CASE WHEN ${EARNED} THEN 1 ELSE 0 END) AS done,
            SUM(CASE WHEN ${BOOKED} THEN 1 ELSE 0 END) AS booked,
            COALESCE(SUM(CASE WHEN ${EARNED} THEN a.amount ELSE 0 END), 0) AS revenue
     FROM appointments a
     WHERE a.store_id = :storeId AND ${IST_DAY} BETWEEN :from AND :to
     GROUP BY day ORDER BY day DESC`,
    { replacements: { storeId, from: range.from, to: range.to }, type: SELECT },
  );

  const holidays = await connection.query(
    `SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS day FROM StoreHolidays
     WHERE store_id = :storeId AND holiday_date BETWEEN :from AND :to`,
    { replacements: { storeId, from: range.from, to: range.to }, type: SELECT },
  );
  const closed = new Set(holidays.map((h) => h.day));

  const today = istDate();
  const byDay = new Map(rows.map((r) => [String(r.day).slice(0, 10), r]));
  const days = [];
  for (let day = range.to; day >= range.from; day = addDays(day, -1)) {
    const row = byDay.get(day);
    const isClosed = closed.has(day) && !row;
    const done = Number(row?.done || 0);
    const booked = Number(row?.booked || 0);
    days.push({
      date: day,
      title: day === today ? `Today, ${dayLabel(day)}` : dayLabel(day, { weekday: true }),
      sub_label: isClosed
        ? "Closed"
        : day === today
          ? `${booked} · ${done} done`
          : `${done} done`,
      revenue: Number(row?.revenue || 0),
      revenue_label: isClosed ? "—" : inr(row?.revenue || 0),
      is_closed: isClosed,
    });
  }

  const monthToDate = await totals(storeId, monthStart(today), today);
  const last = lastMonthRange(today);
  const lastMonth = await totals(storeId, last.from, last.to);
  const lastMonthName = new Date(`${last.from}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    { month: "short", timeZone: "Asia/Kolkata" },
  );

  return {
    range: { ...range, options: RANGE_OPTIONS },
    title: "Daily sales",
    subtitle: "Completed appointments with revenue",
    days,
    summary: [
      { label: "Month to date", value_label: inr(monthToDate.revenue) },
      {
        label: `Monthly sales (${lastMonthName})`,
        value_label: inr(lastMonth.revenue),
      },
    ],
  };
}

/** 7.3 Insights · Customers. */
export async function getCustomers(storeId) {
  const today = istDate();
  const [stats] = await connection.query(
    `SELECT COUNT(DISTINCT a.user_id) AS total,
            COUNT(DISTINCT CASE WHEN ${IST_DAY} >= :monthStart THEN a.user_id END) AS this_month
     FROM appointments a
     WHERE a.store_id = :storeId AND ${BOOKED}`,
    { replacements: { storeId, monthStart: monthStart(today) }, type: SELECT },
  );

  const perCustomer = await connection.query(
    `SELECT a.user_id,
            COUNT(*) AS visits,
            COALESCE(SUM(CASE WHEN ${EARNED} THEN a.amount ELSE 0 END), 0) AS spend,
            MAX(${IST_DAY}) AS last_visit,
            MIN(${IST_DAY}) AS first_visit,
            COALESCE(u.firstname, 'Customer') AS name
     FROM appointments a
     LEFT JOIN User u ON u.id = a.user_id
     WHERE a.store_id = :storeId AND ${BOOKED} AND a.user_id IS NOT NULL
     GROUP BY a.user_id, u.firstname`,
    { replacements: { storeId }, type: SELECT },
  );

  const threeMonthsAgo = addDays(today, -90);
  const thirtyDaysAgo = addDays(today, -30);
  const regulars = perCustomer
    .filter((c) => Number(c.visits) >= 3 && c.last_visit >= thirtyDaysAgo)
    .sort((a, b) => Number(b.spend) - Number(a.spend));
  const lost = perCustomer.filter((c) => c.last_visit < threeMonthsAgo);
  const newThisMonth = perCustomer.filter(
    (c) => c.first_visit >= monthStart(today),
  ).length;
  const total = Number(stats?.total || 0);
  const churn = total ? Math.round((lost.length / total) * 100) : 0;

  const gender = await connection.query(
    `SELECT ss.service_for AS gender, COALESCE(SUM(ai.service_amount), 0) AS revenue
     FROM appointment_items ai
     INNER JOIN appointments a ON a.id = ai.appointment_id
     INNER JOIN StoreServices ss ON ss.id = ai.service_id
     WHERE a.store_id = :storeId AND ${EARNED}
     GROUP BY ss.service_for`,
    { replacements: { storeId }, type: SELECT },
  );
  const women = Number(gender.find((g) => g.gender === "female")?.revenue || 0);
  const men = Number(gender.find((g) => g.gender === "male")?.revenue || 0);
  const genderTotal = women + men;

  return {
    store: await storeHeader(storeId),
    stats: [
      {
        key: "total",
        value: total,
        value_label: total.toLocaleString("en-IN"),
        label: `Total (${(total - newThisMonth).toLocaleString("en-IN")} existing)`,
        icon: "users",
      },
      {
        key: "regular",
        value: regulars.length,
        value_label: `${regulars.length}`,
        label: "Regular",
        icon: "repeat",
        tone: "success",
      },
      {
        key: "new",
        value: newThisMonth,
        value_label: `${newThisMonth}`,
        label: "New this month",
        icon: "plus",
      },
      {
        key: "lost",
        value: lost.length,
        value_label: `${lost.length}`,
        label: `Lost (>3 mo) · churn ${churn}%`,
        icon: "alert",
        tone: "error",
      },
    ],
    gender_split: {
      title: "Revenue · women vs men",
      women_pct: genderTotal ? Math.round((women / genderTotal) * 100) : 0,
      men_pct: genderTotal ? 100 - Math.round((women / genderTotal) * 100) : 0,
      women_label: `Women ${compactInr(women)}`,
      men_label: `Men ${compactInr(men)}`,
    },
    lost_callout: lost.length
      ? {
          title: `${lost.length} customers haven’t come in 3 months`,
          body: "Run a flash offer or boost to win them back",
        }
      : null,
    regulars_title: "Regulars (every 30 days)",
    regulars: regulars.slice(0, 20).map((c) => ({
      user_id: Number(c.user_id),
      name: c.name,
      visits: Number(c.visits),
      sub_label: `${Number(c.visits)} visits · ${inr(c.spend)}`,
    })),
  };
}

/** 7.4 Client profile. */
export async function getClient(storeId, userId) {
  const [customer] = await connection.query(
    `SELECT u.id, COALESCE(u.firstname, 'Customer') AS name, u.phone
     FROM User u WHERE u.id = :userId LIMIT 1`,
    { replacements: { userId }, type: SELECT },
  );
  if (!customer) throw Error.NotFound("Customer not found");

  const [stats] = await connection.query(
    `SELECT COALESCE(SUM(CASE WHEN ${EARNED} THEN a.amount ELSE 0 END), 0) AS spend,
            SUM(CASE WHEN ${EARNED} THEN 1 ELSE 0 END) AS visits,
            COALESCE(SUM(CASE WHEN ${EARNED} AND ${IST_DAY} >= :monthStart THEN a.amount ELSE 0 END), 0) AS this_month
     FROM appointments a
     WHERE a.store_id = :storeId AND a.user_id = :userId`,
    {
      replacements: { storeId, userId, monthStart: monthStart(istDate()) },
      type: SELECT,
    },
  );
  const visits = Number(stats?.visits || 0);
  const spend = Number(stats?.spend || 0);

  const history = await connection.query(
    `SELECT a.id, a.amount, a.status, a.no_show_at, ${IST_DAY} AS day,
            (SELECT GROUP_CONCAT(COALESCE(ss.service_name, cb.combo) SEPARATOR ' + ')
               FROM appointment_items ai
               LEFT JOIN StoreServices ss ON ss.id = ai.service_id
               LEFT JOIN Combo cb ON cb.id = ai.combo_id
              WHERE ai.appointment_id = a.id) AS services,
            EXISTS (SELECT 1 FROM Reviews r
                     WHERE r.store_id = a.store_id AND r.user_id = a.user_id
                       AND r.status = 'active') AS reviewed
     FROM appointments a
     WHERE a.store_id = :storeId AND a.user_id = :userId
     ORDER BY a.booking_date DESC LIMIT 20`,
    { replacements: { storeId, userId }, type: SELECT },
  );

  const [note] = await connection.query(
    "SELECT note FROM StoreCustomerNotes WHERE store_id = :storeId AND user_id = :userId LIMIT 1",
    { replacements: { storeId, userId }, type: SELECT },
  );

  const masked = String(customer.phone || "").replace(
    /^(\+?\d{2,3})?(\d{2})\d{5}(\d{2})$/,
    (_, cc, a, b) => `${cc || ""} ${a}XXX XXX${b}`.trim(),
  );

  return {
    user_id: Number(customer.id),
    name: customer.name,
    masked_phone: masked || "Number hidden",
    tag: visits >= 3 ? "Regular" : visits === 1 ? "New" : "Returning",
    stats: [
      { label: "Total spend", value_label: inr(spend) },
      { label: "Avg ticket", value_label: inr(visits ? spend / visits : 0) },
      { label: "Visits", value_label: `${visits}` },
      { label: "This month", value_label: inr(stats?.this_month || 0) },
    ],
    history_title: "Visit history",
    history: history.map((h) => {
      const noShow = Boolean(h.no_show_at);
      const cancelled = h.status === "cancelled" || h.status === "refunded";
      return {
        booking_id: Number(h.id),
        title: h.services || "Salon service",
        sub_label: `${dayLabel(h.day)} · ${inr(h.amount)}`,
        status: noShow
          ? "no_show"
          : cancelled
            ? "cancelled"
            : h.status === "completed"
              ? Number(h.reviewed)
                ? "reviewed"
                : "completed"
              : "booked",
        status_label: noShow
          ? "No show"
          : cancelled
            ? "Cancelled"
            : h.status === "completed"
              ? Number(h.reviewed)
                ? "Reviewed"
                : "Completed"
              : "Booked",
      };
    }),
    note_title: "Salon note (private)",
    note: note?.note || null,
    note_hint: "Only your salon sees this. e.g. Sensitive skin — no bleach.",
  };
}

export async function saveClientNote(storeId, userId, body) {
  const note = String(body?.note || "").trim().slice(0, 500);
  if (!note) {
    await connection.query(
      "DELETE FROM StoreCustomerNotes WHERE store_id = :storeId AND user_id = :userId",
      { replacements: { storeId, userId } },
    );
    return { note: null };
  }
  await connection.query(
    `INSERT INTO StoreCustomerNotes (store_id, user_id, note) VALUES (:storeId, :userId, :note)
     ON DUPLICATE KEY UPDATE note = VALUES(note)`,
    { replacements: { storeId, userId, note } },
  );
  return { note };
}
