/**
 * 10A.1 - 10A.3 Holidays & weekly off.
 *
 * Both are the same promise to the customer: on these days the salon shows
 * Closed in the GloUp app. Neither can take away a day that already has
 * bookings - a new weekly off waits until after the last one, and a holiday
 * with bookings can only be sorted out by customer care.
 */

import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { istDate } from "../../core/utils/storeOffers.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** Sunday first, as MySQL's DAYOFWEEK() - 1 counts them. */
const DAYS = [
  { weekday: 0, short: "S", label: "Sun", full: "Sunday" },
  { weekday: 1, short: "M", label: "Mon", full: "Monday" },
  { weekday: 2, short: "T", label: "Tue", full: "Tuesday" },
  { weekday: 3, short: "W", label: "Wed", full: "Wednesday" },
  { weekday: 4, short: "T", label: "Thu", full: "Thursday" },
  { weekday: 5, short: "F", label: "Fri", full: "Friday" },
  { weekday: 6, short: "S", label: "Sat", full: "Saturday" },
];

/** The row of circles on 10A.1 reads Monday first. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

const IST_DAY = "DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE))";
const LIVE_BOOKING = "a.status NOT IN ('cancelled','refunded','no_show')";

const dayLabel = (date) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    { day: "numeric", month: "short", timeZone: "Asia/Kolkata" },
  );

const weekdayLabel = (date) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" },
  );

const addDays = (date, days) => {
  const d = new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`);
  d.setDate(d.getDate() + days);
  return istDate(d);
};

const daysBetween = (from, to) =>
  Math.round(
    (new Date(`${to}T12:00:00+05:30`) - new Date(`${from}T12:00:00+05:30`)) /
      86400000,
  ) + 1;

/** "24 – 26 Dec" for a run of days, "1 Jan" for one. */
const rangeLabel = (from, to) =>
  from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`;

async function weeklyOff(storeId) {
  return connection
    .query(
      `SELECT weekday, reason, effective_from FROM StoreWeeklyHolidays
       WHERE store_id = :storeId ORDER BY weekday`,
      { replacements: { storeId }, type: SELECT },
    )
    .catch(() => []);
}

/**
 * Holidays ahead of today, grouped into runs of days so "24, 25, 26 Dec"
 * reads as one "24 – 26 Dec · Festival" row.
 */
async function upcomingHolidays(storeId) {
  const rows = await connection
    .query(
      `SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS day, reason
       FROM StoreHolidays
       WHERE store_id = :storeId AND holiday_date >= :today
       ORDER BY holiday_date`,
      { replacements: { storeId, today: istDate() }, type: SELECT },
    )
    .catch(() => []);

  const runs = [];
  for (const row of rows) {
    const last = runs[runs.length - 1];
    const sameReason = (last?.reason || "") === (row.reason || "");
    if (last && sameReason && addDays(last.to, 1) === row.day) {
      last.to = row.day;
      continue;
    }
    runs.push({ from: row.day, to: row.day, reason: row.reason || "Holiday" });
  }
  return runs;
}

/** ── 10A.1 Holidays & weekly off ────────────────────────────────────── */

export async function getSchedule(storeId) {
  const [weekly, holidays] = await Promise.all([
    weeklyOff(storeId),
    upcomingHolidays(storeId),
  ]);
  const chosen = new Set(weekly.map((row) => Number(row.weekday)));

  const closedDays = DAYS.filter((day) => chosen.has(day.weekday));
  const weeklyNote = closedDays.length
    ? `Every ${closedDays.map((day) => day.full).join(", ")} · your salon shows Closed in the GloUp app`
    : "No weekly off · your salon can take bookings every day";

  return {
    title: "Holidays & weekly off",
    subtitle: "Customers can't book on these days",
    weekly: {
      title: "Weekly off",
      change_label: "Change",
      note: weeklyNote,
      days: WEEK_ORDER.map((weekday) => {
        const day = DAYS.find((d) => d.weekday === weekday);
        return {
          weekday,
          short: day.short,
          label: day.label,
          selected: chosen.has(weekday),
        };
      }),
    },
    holidays_title: "Upcoming holidays",
    holidays: holidays.map((run) => ({
      from: run.from,
      to: run.to,
      title: `${rangeLabel(run.from, run.to)} · ${run.reason}`,
      note: `${daysBetween(run.from, run.to)} ${daysBetween(run.from, run.to) === 1 ? "day" : "days"} · added by you`,
      open_label: "Open",
    })),
    empty: "No holidays coming up",
    warning:
      "Days with bookings can't be closed. For an emergency, contact GloUp customer care.",
    add_label: "Add holiday",
  };
}

/** ── 10A.2 Change weekly off ────────────────────────────────────────── */

/** Bookings already taken on this weekday, over the next eight weeks. */
async function weekdayBookings(storeId, weekday) {
  // MySQL's DAYOFWEEK() is 1-based from Sunday; our weekday is 0-based.
  return connection
    .query(
      `SELECT ${IST_DAY} AS day, COUNT(*) AS bookings
       FROM appointments a
       WHERE a.store_id = :storeId AND ${LIVE_BOOKING}
         AND ${IST_DAY} BETWEEN :today AND :until
         AND DAYOFWEEK(${IST_DAY}) - 1 = :weekday
       GROUP BY ${IST_DAY}
       ORDER BY day`,
      {
        replacements: {
          storeId,
          weekday,
          today: istDate(),
          until: addDays(istDate(), 56),
        },
        type: SELECT,
      },
    )
    .catch(() => []);
}

/**
 * When the days picked still have bookings, the change starts on the first
 * one of those days after the last booking.
 */
async function startsFrom(storeId, weekdays) {
  let latest = null;
  const conflicts = [];

  for (const weekday of weekdays) {
    const rows = await weekdayBookings(storeId, weekday);
    for (const row of rows) {
      conflicts.push({
        weekday,
        day: row.day,
        bookings: Number(row.bookings),
      });
      if (!latest || row.day > latest) latest = row.day;
    }
  }

  if (!latest) {
    const today = istDate();
    // No bookings in the way: it can start from the next of those days.
    const next = Math.min(
      ...weekdays.map((weekday) => {
        for (let i = 0; i <= 7; i++) {
          const day = addDays(today, i);
          const dow = new Date(`${day}T12:00:00+05:30`).getDay();
          if (dow === weekday) return i;
        }
        return 7;
      }),
    );
    return { startsOn: addDays(today, next), conflicts };
  }

  for (let i = 1; i <= 7; i++) {
    const day = addDays(latest, i);
    const dow = new Date(`${day}T12:00:00+05:30`).getDay();
    if (weekdays.includes(dow)) return { startsOn: day, conflicts };
  }
  return { startsOn: addDays(latest, 1), conflicts };
}

const parseWeekdays = (value) => {
  const days = (Array.isArray(value) ? value : [value])
    .map((day) => Number(day))
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  return [...new Set(days)];
};

export async function getWeeklyOffOptions(storeId, query = {}) {
  const current = (await weeklyOff(storeId)).map((row) => Number(row.weekday));
  const picked = query.weekdays ? parseWeekdays(query.weekdays) : current;

  const plan = picked.length
    ? await startsFrom(storeId, picked)
    : { startsOn: null, conflicts: [] };

  const warning = plan.conflicts.length
    ? `${DAYS.find((d) => d.weekday === plan.conflicts[0].weekday)?.full}s still have bookings: ${plan.conflicts
        .slice(0, 3)
        .map((c) => `${dayLabel(c.day)} (${c.bookings})`)
        .join(" and ")}. Your new weekly off starts on ${dayLabel(plan.startsOn)}, after these bookings.`
    : null;

  // What changes on the summary card: days closing, and days opening again.
  const changes = [
    ...picked
      .filter((day) => !current.includes(day))
      .map((day) => ({
        label: DAYS.find((d) => d.weekday === day)?.full,
        value: plan.startsOn ? `Closed from ${dayLabel(plan.startsOn)}` : "Closed",
      })),
    ...current
      .filter((day) => !picked.includes(day))
      .map((day) => ({
        label: DAYS.find((d) => d.weekday === day)?.full,
        value: `Open from ${dayLabel(istDate())}`,
      })),
  ];

  return {
    title: "Change weekly off",
    prompt: "Choose your weekly off day",
    hint: "You can pick more than one day.",
    days: WEEK_ORDER.map((weekday) => {
      const day = DAYS.find((d) => d.weekday === weekday);
      return {
        weekday,
        label: day.label,
        selected: picked.includes(weekday),
      };
    }),
    warning,
    starts_label: "Starts from",
    starts_on: plan.startsOn,
    starts_on_label: plan.startsOn ? weekdayLabel(plan.startsOn) : null,
    changes,
    cta: "Save weekly off",
  };
}

export async function saveWeeklyOff(storeId, body = {}) {
  const picked = parseWeekdays(body.weekdays);
  const plan = picked.length
    ? await startsFrom(storeId, picked)
    : { startsOn: null };

  await connection.query(
    "DELETE FROM StoreWeeklyHolidays WHERE store_id = :storeId",
    { replacements: { storeId } },
  );
  for (const weekday of picked) {
    await connection.query(
      `INSERT INTO StoreWeeklyHolidays (store_id, weekday, reason, effective_from)
       VALUES (:storeId, :weekday, 'Weekly off', :startsOn)`,
      { replacements: { storeId, weekday, startsOn: plan.startsOn } },
    );
  }

  return {
    ok: true,
    message: picked.length
      ? `Weekly off saved. It starts on ${dayLabel(plan.startsOn)}.`
      : "Weekly off removed. Customers can book any day.",
    starts_on: plan.startsOn,
  };
}

/** ── 10A.3 Open a holiday ───────────────────────────────────────────── */

export async function getOpenHolidayPreview(storeId, query = {}) {
  const from = String(query.from || "").slice(0, 10);
  const to = String(query.to || from).slice(0, 10);
  if (!from) throw Error.BadRequest("Which holiday should open?");

  return {
    title: `Open on ${rangeLabel(from, to)}?`,
    body: "Your salon will show Open and customers can book these days again in the GloUp app.",
    confirm_label: "Yes, open these days",
    cancel_label: "Keep holiday",
    from,
    to,
  };
}

/** Removes the holiday, so those days take bookings again. */
export async function openHoliday(storeId, body = {}) {
  const from = String(body.from || "").slice(0, 10);
  const to = String(body.to || from).slice(0, 10);
  if (!from) throw Error.BadRequest("Which holiday should open?");

  const [row] = await connection.query(
    `SELECT COUNT(*) AS days FROM StoreHolidays
     WHERE store_id = :storeId AND holiday_date BETWEEN :from AND :to`,
    { replacements: { storeId, from, to }, type: SELECT },
  );
  if (!Number(row?.days)) throw Error.NotFound("That holiday is already open");

  await connection.query(
    `DELETE FROM StoreHolidays
     WHERE store_id = :storeId AND holiday_date BETWEEN :from AND :to`,
    { replacements: { storeId, from, to } },
  );

  return {
    ok: true,
    message: `${rangeLabel(from, to)} is open for bookings again.`,
  };
}
