import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { getClosuresForDate } from "./closureService.js";
import {
  NO_SHOW_GRACE_MIN,
  getCancellationInfo,
  repeatNoShowLabel,
} from "./cancelService.js";
import {
  buildAppointmentDateTime,
  formatSlotTime,
  toIstDatePart,
} from "../../core/schema/formats.js";

const SELECT = Sequelize.QueryTypes.SELECT;
const MAX_OTP_ATTEMPTS = 5;
const UNDO_WINDOW_MS = 2 * 60 * 1000;
const NO_SHOW_REVERT_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const istToday = () => toIstDatePart(new Date());

/** Minutes since midnight in IST. */
const istNowMinutes = () => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  return Number(parts.find((p) => p.type === "hour").value) * 60 + Number(parts.find((p) => p.type === "minute").value);
};

/** Payouts go out on Fridays (same rule as the Home dashboard). */
const nextPayoutDay = () => "Fri";

/**
 * The 4-digit PIN the customer sees in the GloUp app for this booking. This is
 * the same formula the user app API uses (appmiddleware service_pin), so the
 * partner's OTP check-in verifies exactly what the customer was shown.
 */
export const servicePinFor = (appointmentId, storeId) =>
  String(((Number(appointmentId) * 7919 + Number(storeId || 1) * 104729) % 9000) + 1000);

const time12 = (hhmm) => {
  const t = formatSlotTime(hhmm);
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
};

const dayLabel = (isoDate) => {
  const d = new Date(`${isoDate}T00:00:00+05:30`);
  return d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  });
};

const weekdayShort = (isoDate) =>
  new Date(`${isoDate}T00:00:00+05:30`).toLocaleDateString("en-IN", {
    weekday: "short",
    timeZone: "Asia/Kolkata",
  });

const durationToMinutes = (t) => {
  const s = formatSlotTime(t);
  if (!s) return 0;
  const [h, m] = s.split(":").map(Number);
  return h * 60 + m;
};

const maskPhone = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "").slice(-10);
  if (digits.length < 10) return null;
  return `+91 ${digits.slice(0, 2)}XXX XXX${digits.slice(-2)}`;
};

/** partner-facing lifecycle state of a booking row. */
export const deriveState = (r) => {
  if (r.status === "cancelled" || r.status === "refunded") {
    return r.no_show_at ? "no_show" : "cancelled";
  }
  if (r.status === "completed") return "completed";
  if (r.status === "confirmed") return r.started_at ? "started" : "checked_in";
  return "booked";
};

const nextAction = (state) =>
  ({ booked: "check_in", checked_in: "start", started: "complete" })[state] || null;

const BOOKING_SQL = `
  SELECT a.id, a.store_id, a.user_id, a.status, a.payment_status, a.amount, a.is_wallet,
         a.booking_date, a.customer_name, a.customer_phone, a.created_at,
         a.checked_in_at, a.started_at, a.completed_at, a.no_show_at,
         a.no_show_reverted_at, a.checkin_failed_attempts,
         sl.\`from\` AS slot_from, sl.\`to\` AS slot_to,
         u.firstname, u.lastname, u.phone AS user_phone
  FROM appointments a
  LEFT JOIN Slots sl ON sl.id = a.slot_id
  LEFT JOIN User u ON u.id = a.user_id`;

// Same rows plus whether that visit day's invoice has already been paid out.
const BOOKING_WITH_PAYOUT_SQL =
  BOOKING_SQL.replace(
    "u.phone AS user_phone",
    "u.phone AS user_phone, (ip.id IS NOT NULL) AS paid_out",
  ) +
  `
  LEFT JOIN InvoicePayouts ip ON ip.store_id = a.store_id
    AND ip.invoice_date = DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE))`;

async function servicesFor(ids) {
  if (!ids.length) return new Map();
  const rows = await connection.query(
    `SELECT ai.appointment_id, ai.service_amount,
            COALESCE(ss.service_name, cb.combo) AS name, ss.duration
     FROM appointment_items ai
     LEFT JOIN StoreServices ss ON ss.id = ai.service_id
     LEFT JOIN Combo cb ON cb.id = ai.combo_id
     WHERE ai.appointment_id IN (:ids)`,
    { replacements: { ids }, type: SELECT },
  );
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.appointment_id)) map.set(r.appointment_id, []);
    map.get(r.appointment_id).push({
      name: r.name || "Service",
      duration_min: durationToMinutes(r.duration),
      amount: Number(r.service_amount || 0),
    });
  }
  return map;
}

const customerName = (r) =>
  r.customer_name ||
  [r.firstname, r.lastname].filter(Boolean).join(" ").trim() ||
  "Guest customer";

function summarize(r, services) {
  const state = deriveState(r);
  const startIso = buildAppointmentDateTime(r.booking_date, r.slot_from);
  const names = services.map((s) => s.name);
  return {
    id: r.id,
    code: `GLU-${r.id}`,
    state,
    action: nextAction(state),
    customer_name: customerName(r),
    service_category: (names[0] || "Service").toUpperCase(),
    services_label: names.length ? names.join(" + ") : "Salon service",
    time_label: time12(r.slot_from),
    start_at: startIso,
    date: toIstDatePart(r.booking_date),
    amount: Number(r.amount || 0),
    paid: r.payment_status === "paid" || r.payment_status === "success" || Number(r.amount || 0) > 0,
    completed_at: r.completed_at || null,
    reverted: Boolean(r.no_show_reverted_at),
    paid_out: Boolean(Number(r.paid_out || 0)),
  };
}

async function loadOwned(storeId, bookingId) {
  const [row] = await connection.query(`${BOOKING_SQL} WHERE a.id = :bookingId AND a.store_id = :storeId LIMIT 1`, {
    replacements: { bookingId, storeId },
    type: SELECT,
  });
  if (!row) throw Error.NotFound("Booking not found");
  return row;
}

const assertDate = (value, name) => {
  const v = String(value || "").trim().slice(0, 10);
  if (!DATE_RE.test(v)) throw Error.BadRequest(`${name} must be YYYY-MM-DD`);
  return v;
};

/** ── Calendar (4.1 list / 4.2 hours) ─────────────────────────────────── */
export async function getCalendar(storeId, dateInput) {
  const date = dateInput ? assertDate(dateInput, "date") : istToday();
  const rows = await connection.query(
    `${BOOKING_SQL}
     WHERE a.store_id = :storeId
       AND DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE)) = :date
       AND a.status NOT IN ('pending')
     ORDER BY sl.\`from\` ASC, a.id ASC`,
    { replacements: { storeId, date }, type: SELECT },
  );
  const svc = await servicesFor(rows.map((r) => r.id));
  const all = rows.map((r) => summarize(r, svc.get(r.id) || []));
  const live = all.filter((b) => b.state !== "cancelled" && b.state !== "no_show");

  const counts = {
    all: live.length,
    booked: live.filter((b) => b.state === "booked").length,
    in_salon: live.filter((b) => b.state === "checked_in" || b.state === "started").length,
    done: live.filter((b) => b.state === "completed").length,
  };

  // Hours view: each hour of the working day, with free hours and breaks.
  const [store] = await connection.query(
    "SELECT shifts, opening_time, closing_time FROM Store WHERE id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  const [holiday] = await connection.query(
    "SELECT reason FROM StoreHolidays WHERE store_id = :storeId AND holiday_date = :date LIMIT 1",
    { replacements: { storeId, date }, type: SELECT },
  );
  let shifts = [];
  try {
    const raw = typeof store?.shifts === "string" ? JSON.parse(store.shifts) : store?.shifts;
    if (Array.isArray(raw)) shifts = raw.filter((s) => s?.from && s?.to);
  } catch {
    shifts = [];
  }
  const toMin = (v) => durationToMinutes(v);
  if (!shifts.length && store?.opening_time && store?.closing_time) {
    shifts = [{ from: store.opening_time, to: store.closing_time }];
  }
  if (!shifts.length) shifts = [{ from: "09:00", to: "20:00" }];
  const startHour = Math.floor(Math.min(...shifts.map((s) => toMin(s.from))) / 60);
  const endHour = Math.ceil(Math.max(...shifts.map((s) => toMin(s.to))) / 60);

  const dayClosures = await getClosuresForDate(storeId, date);
  const hourOf = new Map(rows.map((r) => [r.id, Number(formatSlotTime(r.slot_from)?.slice(0, 2))]));
  const hours = [];
  for (let h = startHour; h < endHour; h += 1) {
    const inShift = shifts.some((s) => toMin(s.from) <= h * 60 && h * 60 < toMin(s.to));
    const items = live.filter((b) => hourOf.get(b.id) === h);
    // A partner-made closure (04A) greys the hour out unless it has a booking.
    const closure = items.length
      ? null
      : dayClosures.find((c) => toMin(c.from) <= h * 60 && h * 60 < toMin(c.to));
    hours.push({
      hour: h,
      label: `${h % 12 === 0 ? 12 : h % 12} ${h >= 12 ? "PM" : "AM"}`,
      status: holiday || closure ? "closed" : !inShift ? "closed" : items.length ? "busy" : "free",
      closed_reason: closure
        ? closure.reason_label
        : holiday
          ? holiday.reason || "Holiday"
          : !inShift
            ? "Break"
            : null,
      closure_id: closure ? closure.id : null,
      // already over today: can't be closed any more
      is_past: date === istToday() && (h + 1) * 60 <= istNowMinutes(),
      bookings: items.map((b) => b.id),
    });
  }

  return {
    date,
    day_label: `${weekdayShort(date)}, ${dayLabel(date)}`,
    is_today: date === istToday(),
    closed_reason: holiday ? holiday.reason || "Holiday" : null,
    closures: dayClosures,
    counts,
    bookings: live,
    hours,
  };
}

/** ── Booking card (4.3 / 4.5 / 4.6 / 4.8 / 4.11) ─────────────────────── */
export async function getBooking(storeId, bookingId) {
  const r = await loadOwned(storeId, bookingId);
  const svc = (await servicesFor([r.id])).get(r.id) || [];
  const base = summarize(r, svc);
  const state = base.state;

  const [visits] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM appointments
     WHERE store_id = :storeId AND user_id = :userId AND id <> :id
       AND status IN ('completed','confirmed')`,
    { replacements: { storeId, userId: r.user_id, id: r.id }, type: SELECT },
  );
  const visitCount = Number(visits?.cnt || 0) + 1;
  const [noShows] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM appointments
     WHERE store_id = :storeId AND user_id = :userId AND no_show_at IS NOT NULL AND id <> :id`,
    { replacements: { storeId, userId: r.user_id, id: r.id }, type: SELECT },
  );

  const totalMinutes = svc.reduce((s, x) => s + x.duration_min, 0) || 60;
  const startedAt = r.started_at ? new Date(r.started_at) : null;
  const startAtMs = new Date(base.start_at).getTime();
  const now = Date.now();
  const expectedFinish = startedAt
    ? new Date(startedAt.getTime() + totalMinutes * 60000)
    : r.checked_in_at
      ? new Date(new Date(r.checked_in_at).getTime() + totalMinutes * 60000)
      : null;

  const happened = [];
  happened.push({
    kind: "booked",
    title: "Booked & paid online",
    at: r.created_at,
  });
  if (r.checked_in_at) happened.push({ kind: "checked_in", title: "Checked in with OTP", at: r.checked_in_at });
  if (r.started_at) happened.push({ kind: "started", title: "Service started", at: r.started_at });
  if (r.completed_at) happened.push({ kind: "completed", title: "Marked completed", at: r.completed_at });
  if (r.no_show_at) {
    happened.push({ kind: "no_show", title: "Marked no-show by you", at: r.no_show_at, note: "Customer didn't come" });
  }
  if (r.no_show_reverted_at) {
    happened.push({
      kind: "reverted",
      title: r.completed_at ? "No-show changed to completed" : "No-show reverted to booked",
      at: r.no_show_reverted_at,
    });
  }

  const revertUntil =
    state === "no_show" && r.no_show_at ? new Date(new Date(r.no_show_at).getTime() + NO_SHOW_REVERT_MS) : null;

  return {
    ...base,
    slot_to_label: time12(r.slot_to),
    duration_min: totalMinutes,
    customer: {
      name: customerName(r),
      initials: customerName(r).split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || "").join(""),
      visit_count: visitCount,
      tag: visitCount >= 3 ? "Regular" : visitCount === 1 ? "New" : "Returning",
      no_show_count: Number(noShows?.cnt || 0),
      masked_phone: maskPhone(r.customer_phone || r.user_phone),
    },
    services: svc,
    payment: {
      paid_online: Number(r.amount || 0),
      method: r.is_wallet ? "GloUp wallet" : "Razorpay",
      to_collect: 0,
    },
    steps: {
      booked: true,
      checked_in: Boolean(r.checked_in_at) || ["checked_in", "started", "completed"].includes(state),
      started: Boolean(r.started_at) || state === "completed",
      completed: state === "completed",
      reviewed: false,
    },
    checked_in_at: r.checked_in_at || null,
    started_at: r.started_at || null,
    expected_finish_at: expectedFinish ? expectedFinish.toISOString() : null,
    undo_until:
      state === "started" && startedAt && now - startedAt.getTime() < UNDO_WINDOW_MS
        ? new Date(startedAt.getTime() + UNDO_WINDOW_MS).toISOString()
        : null,
    otp_locked: Number(r.checkin_failed_attempts || 0) >= MAX_OTP_ATTEMPTS,
    // 5.5: a no-show can only be marked once the grace period has passed.
    can_no_show: state === "booked" && now >= startAtMs + NO_SHOW_GRACE_MIN * 60000,
    no_show_grace_min: NO_SHOW_GRACE_MIN,
    no_show_note: `No-show can be marked ${NO_SHOW_GRACE_MIN} min after start time. Customer gets no refund.`,
    repeat_no_show_label: await repeatNoShowLabel(storeId, r),
    // 5.3 / 5.4: who cancelled, the money, and what happens next.
    cancellation:
      state === "cancelled" ? await getCancellationInfo(storeId, r.id) : null,
    can_cancel: state === "booked",
    no_show_revert_until: revertUntil ? revertUntil.toISOString() : null,
    can_revert_no_show: Boolean(revertUntil && now < revertUntil.getTime()),
    happened,
  };
}

/** ── Transitions ─────────────────────────────────────────────────────── */
export async function checkIn(storeId, bookingId, otpInput) {
  const r = await loadOwned(storeId, bookingId);
  const state = deriveState(r);
  if (state !== "booked") throw Error.BadRequest(`Booking cannot be checked in from state "${state}"`);
  if (toIstDatePart(r.booking_date) !== istToday()) {
    throw Error.BadRequest("Check-in is only possible on the booking day");
  }
  if (Number(r.checkin_failed_attempts || 0) >= MAX_OTP_ATTEMPTS) {
    throw Error.BadRequest("Too many wrong OTPs. Please contact GloUp support to check this customer in.", {
      code: "OTP_LOCKED",
    });
  }
  const otp = String(otpInput || "").trim();
  if (!/^\d{4}$/.test(otp)) throw Error.BadRequest("Enter the 4-digit OTP from the customer's GloUp app");

  if (otp !== servicePinFor(r.id, r.store_id)) {
    await connection.query(
      "UPDATE appointments SET checkin_failed_attempts = checkin_failed_attempts + 1 WHERE id = :id",
      { replacements: { id: r.id } },
    );
    const left = MAX_OTP_ATTEMPTS - Number(r.checkin_failed_attempts || 0) - 1;
    throw Error.BadRequest(
      left > 0
        ? `Wrong OTP. ${left} ${left === 1 ? "try" : "tries"} left.`
        : "Too many wrong OTPs. Please contact GloUp support to check this customer in.",
      { code: left > 0 ? "OTP_WRONG" : "OTP_LOCKED" },
    );
  }
  await connection.query(
    "UPDATE appointments SET status = 'confirmed', checked_in_at = NOW(), checkin_failed_attempts = 0 WHERE id = :id",
    { replacements: { id: r.id } },
  );
  return getBooking(storeId, bookingId);
}

export async function startService(storeId, bookingId) {
  const r = await loadOwned(storeId, bookingId);
  if (deriveState(r) !== "checked_in") throw Error.BadRequest("Check the customer in with their OTP first");
  await connection.query("UPDATE appointments SET started_at = NOW() WHERE id = :id", { replacements: { id: r.id } });
  return getBooking(storeId, bookingId);
}

export async function undoStart(storeId, bookingId) {
  const r = await loadOwned(storeId, bookingId);
  if (deriveState(r) !== "started") throw Error.BadRequest("This service has not been started");
  if (Date.now() - new Date(r.started_at).getTime() > UNDO_WINDOW_MS) {
    throw Error.BadRequest("The 2-minute undo window has passed");
  }
  await connection.query("UPDATE appointments SET started_at = NULL WHERE id = :id", { replacements: { id: r.id } });
  return getBooking(storeId, bookingId);
}

export async function completeService(storeId, bookingId) {
  const r = await loadOwned(storeId, bookingId);
  if (deriveState(r) !== "started") throw Error.BadRequest("Start the service before completing it");
  await connection.query("UPDATE appointments SET status = 'completed', completed_at = NOW() WHERE id = :id", {
    replacements: { id: r.id },
  });
  const booking = await getBooking(storeId, bookingId);
  const [today] = await connection.query(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total FROM appointments
     WHERE store_id = :storeId AND status = 'completed'
       AND DATE(DATE_ADD(completed_at, INTERVAL 330 MINUTE)) = :today`,
    { replacements: { storeId, today: istToday() }, type: SELECT },
  );
  const finishedAt = new Date(booking.completed_at || Date.now());
  const expected = booking.expected_finish_at ? new Date(booking.expected_finish_at) : null;
  // Money goes out on the next Friday payout, same rule as the Home dashboard.
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  const add = (5 - ist.getUTCDay() + 7) % 7 || 7;
  const friday = new Date(ist);
  friday.setUTCDate(friday.getUTCDate() + add);
  const payoutLabel = friday.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return {
    booking,
    summary: {
      earned: booking.amount,
      paid_online: true,
      finished_at_label: finishedAt.toLocaleTimeString("en-IN", {
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
        timeZone: "Asia/Kolkata",
      }).toUpperCase(),
      finished_on_time: expected ? finishedAt.getTime() <= expected.getTime() + 5 * 60000 : true,
      payout_label: payoutLabel,
      today_done: Number(today?.cnt || 0),
      today_earned: Number(today?.total || 0),
    },
  };
}

export async function markNoShow(storeId, bookingId) {
  const r = await loadOwned(storeId, bookingId);
  if (deriveState(r) !== "booked") throw Error.BadRequest("Only a booking that is still waiting can be a no-show");
  const startAt = new Date(buildAppointmentDateTime(r.booking_date, r.slot_from)).getTime();
  if (Date.now() < startAt) throw Error.BadRequest("A booking can be marked no-show only after its slot time");
  await connection.query("UPDATE appointments SET status = 'cancelled', no_show_at = NOW() WHERE id = :id", {
    replacements: { id: r.id },
  });
  return getBooking(storeId, bookingId);
}

export async function revertNoShow(storeId, bookingId, to = "completed") {
  const r = await loadOwned(storeId, bookingId);
  if (deriveState(r) !== "no_show") throw Error.BadRequest("This booking is not marked as a no-show");
  if (Date.now() - new Date(r.no_show_at).getTime() > NO_SHOW_REVERT_MS) {
    throw Error.BadRequest("A no-show can be changed within 24 hours. Please contact GloUp support.");
  }
  if (!["booked", "completed"].includes(to)) {
    throw Error.BadRequest("Revert a no-show to booked or completed");
  }
  await connection.query(
    to === "booked"
      ? "UPDATE appointments SET status = 'booked', no_show_at = NULL, no_show_reverted_at = NOW() WHERE id = :id"
      : "UPDATE appointments SET status = 'completed', completed_at = NOW(), no_show_at = NULL, no_show_reverted_at = NOW() WHERE id = :id",
    { replacements: { id: r.id } },
  );
  return getBooking(storeId, bookingId);
}

/** ── History (4.9) and no-show report (4.10) ─────────────────────────── */
function resolveRange({ range, from, to }) {
  if (from && to) return { from: assertDate(from, "from"), to: assertDate(to, "to") };
  const today = istToday();
  const days = { "7d": 7, "30d": 30, "90d": 90 }[range] || 30;
  const start = new Date(Date.parse(today) - (days - 1) * 86400000).toISOString().slice(0, 10);
  return { from: start, to: today };
}

const withoutRow = (b) => {
  const item = { ...b };
  delete item._row;
  return item;
};

async function bookingsBetween(storeId, from, to) {
  const rows = await connection.query(
    `${BOOKING_WITH_PAYOUT_SQL}
     WHERE a.store_id = :storeId
       AND DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE)) BETWEEN :from AND :to
       AND a.status IN ('completed','cancelled','refunded')
     ORDER BY a.booking_date DESC, sl.\`from\` DESC, a.id DESC`,
    { replacements: { storeId, from, to }, type: SELECT },
  );
  const svc = await servicesFor(rows.map((r) => r.id));
  return rows.map((r) => ({ ...summarize(r, svc.get(r.id) || []), _row: r }));
}

export async function getHistory(storeId, { range, from, to, filter = "all", limit = 200 }) {
  const window = resolveRange({ range, from, to });
  const all = await bookingsBetween(storeId, window.from, window.to);
  const completed = all.filter((b) => b.state === "completed");
  const noShows = all.filter((b) => b.state === "no_show");
  const cancelled = all.filter((b) => b.state === "cancelled");
  const sum = (list) => list.reduce((s, b) => s + b.amount, 0);

  const picked = { all, completed, cancelled, no_show: noShows }[filter] || all;
  const today = istToday();
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const days = [];
  for (const b of picked.slice(0, limit)) {
    const label =
      b.date === today
        ? `Today · ${weekdayShort(b.date)}, ${dayLabel(b.date)}`
        : b.date === yesterday
          ? `Yesterday · ${weekdayShort(b.date)}, ${dayLabel(b.date)}`
          : `${weekdayShort(b.date)}, ${dayLabel(b.date)}`;
    let group = days.find((d) => d.date === b.date);
    if (!group) {
      group = { date: b.date, label, items: [] };
      days.push(group);
    }
    const revertUntil = b.state === "no_show" ? new Date(new Date(b._row.no_show_at).getTime() + NO_SHOW_REVERT_MS) : null;
    group.items.push({
      ...withoutRow(b),
      payout_note:
        b.state === "completed" ? (b.paid_out ? "paid out" : `in ${nextPayoutDay()} payout`) : null,
      note: revertUntil && Date.now() < revertUntil.getTime()
        ? `can revert till ${revertUntil.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).toUpperCase()}`
        : null,
    });
  }

  return {
    from: window.from,
    to: window.to,
    filter,
    counts: { all: all.length, completed: completed.length, cancelled: cancelled.length, no_show: noShows.length },
    summary: {
      completed: completed.length,
      earned: sum(completed),
      no_shows: noShows.length,
      no_show_lost: sum(noShows),
    },
    days,
  };
}

export async function getNoShowReport(storeId, { range, from, to }) {
  const window = resolveRange({ range: range || "30d", from, to });
  const all = await bookingsBetween(storeId, window.from, window.to);
  const rows = all.filter((b) => b.state === "no_show" || b._row.no_show_reverted_at);
  const noShows = rows.filter((b) => b.state === "no_show");
  const perUser = new Map();
  for (const b of noShows) perUser.set(b._row.user_id, (perUser.get(b._row.user_id) || 0) + 1);
  const nth = new Map();
  const items = [...rows].reverse().map((b) => {
    const uid = b._row.user_id;
    let note = "Customer didn't come";
    if (b.state === "no_show") {
      nth.set(uid, (nth.get(uid) || 0) + 1);
      if (nth.get(uid) >= 2) note = `${nth.get(uid) === 2 ? "2nd" : `${nth.get(uid)}th`} no-show`;
    } else {
      note = "Reverted → Completed";
    }
    return { ...withoutRow(b), note };
  }).reverse();

  return {
    from: window.from,
    to: window.to,
    summary: {
      no_shows: noShows.length,
      lost_revenue: noShows.reduce((s, b) => s + b.amount, 0),
      repeat: [...perUser.values()].filter((n) => n >= 2).length,
    },
    items,
  };
}

export async function exportHistoryCsv(storeId, query) {
  const window = resolveRange(query);
  const all = await bookingsBetween(storeId, window.from, window.to);
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [["Booking", "Date", "Time", "Customer", "Services", "Amount", "Status"].map(esc).join(",")];
  for (const b of all) {
    lines.push([b.code, b.date, b.time_label, b.customer_name, b.services_label, b.amount, b.state].map(esc).join(","));
  }
  return { filename: `gloup-bookings-${window.from}_${window.to}.csv`, csv: lines.join("\n") };
}
