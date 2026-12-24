import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { formatSlotTime, toIstDatePart } from "../../core/schema/formats.js";

const SELECT = Sequelize.QueryTypes.SELECT;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const CLOSE_REASONS = {
  staff_away: "Staff away",
  lunch_break: "Lunch break",
  personal: "Personal",
  maintenance: "Maintenance",
  other: "Other",
};
export const EMERGENCY_REASONS = {
  power_cut: "Power cut",
  health_emergency: "Health emergency",
  stylist_unwell: "Stylist unwell",
  other: "Other",
};

/** ── time helpers (everything is IST, minutes since midnight) ───────── */
const istNow = () => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === "hour").value);
  const m = Number(parts.find((p) => p.type === "minute").value);
  return { date: toIstDatePart(new Date()), minutes: h * 60 + m };
};

const toMin = (v) => {
  const t = formatSlotTime(v) || String(v || "");
  const m = t.match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const sql = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00`;

const label12 = (minutes) => {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
};

/** "1:00 – 4:00 PM" (same meridiem) or "11:30 AM – 2:00 PM". */
export const rangeLabel = (from, to) => {
  const a = label12(from);
  const b = label12(to >= 1440 ? 1439 : to);
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)} – ${b}` : `${a} – ${b}`;
};

/** "1 – 4 PM" for toasts (drops :00). */
export const shortRangeLabel = (from, to) => {
  const strip = (s) => s.replace(":00", "");
  const a = strip(label12(from));
  const b = strip(label12(to >= 1440 ? 1439 : to));
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)} – ${b}` : `${a} – ${b}`;
};

async function workingWindow(storeId) {
  const [store] = await connection.query(
    "SELECT shifts, opening_time, closing_time FROM Store WHERE id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  let shifts = [];
  try {
    const raw = typeof store?.shifts === "string" ? JSON.parse(store.shifts) : store?.shifts;
    if (Array.isArray(raw)) shifts = raw.filter((s) => s?.from && s?.to);
  } catch {
    shifts = [];
  }
  if (!shifts.length && store?.opening_time && store?.closing_time) {
    shifts = [{ from: store.opening_time, to: store.closing_time }];
  }
  if (!shifts.length) shifts = [{ from: "09:00", to: "20:00" }];
  return {
    open: Math.min(...shifts.map((s) => toMin(s.from))),
    close: Math.max(...shifts.map((s) => toMin(s.to))),
  };
}

const view = (r) => {
  const from = toMin(r.from_time);
  const to = toMin(r.to_time);
  const now = istNow();
  return {
    id: r.id,
    date: toIstDatePart(r.closure_date),
    from: sql(from).slice(0, 5),
    to: sql(to).slice(0, 5),
    from_label: label12(from),
    to_label: label12(to >= 1440 ? 1439 : to),
    range_label: rangeLabel(from, to),
    short_label: shortRangeLabel(from, to),
    reason_type: r.reason_type,
    reason_label: CLOSE_REASONS[r.reason_type] || "Other",
    note: r.note || null,
    rest_of_day: Boolean(Number(r.rest_of_day)),
    source: r.source,
    is_active_now:
      r.status === "active" &&
      toIstDatePart(r.closure_date) === now.date &&
      from <= now.minutes &&
      now.minutes < to,
  };
};

/** Active closures of one IST date. */
export async function getClosuresForDate(storeId, date) {
  const rows = await connection.query(
    `SELECT * FROM StoreClosures
     WHERE store_id = :storeId AND closure_date = :date AND status = 'active'
     ORDER BY from_time ASC`,
    { replacements: { storeId, date }, type: SELECT },
  );
  return rows.map(view);
}

export async function listTodayClosures(storeId) {
  const now = istNow();
  return { date: now.date, now_label: label12(now.minutes), closures: await getClosuresForDate(storeId, now.date) };
}

/** The closure the salon is in right now (drives Home "Salon closed"), or null. */
export async function getActiveClosure(storeId) {
  const list = await getClosuresForDate(storeId, istNow().date);
  const c = list.find((x) => x.is_active_now);
  if (!c) return null;
  if (c.rest_of_day) {
    const w = await workingWindow(storeId);
    return { ...c, until_label: `tomorrow ${label12(w.open)}` };
  }
  return { ...c, until_label: c.to_label };
}

/** Booked / checked-in appointments whose slot starts inside [from, to). */
export async function bookingsInRange(storeId, date, from, to) {
  const rows = await connection.query(
    `SELECT a.id, a.customer_name, u.firstname, sl.\`from\` AS slot_from,
            (SELECT GROUP_CONCAT(COALESCE(ss.service_name, cb.combo) SEPARATOR ' + ')
               FROM appointment_items ai
               LEFT JOIN StoreServices ss ON ss.id = ai.service_id
               LEFT JOIN Combo cb ON cb.id = ai.combo_id
              WHERE ai.appointment_id = a.id) AS services
     FROM appointments a
     LEFT JOIN Slots sl ON sl.id = a.slot_id
     LEFT JOIN User u ON u.id = a.user_id
     WHERE a.store_id = :storeId
       AND DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE)) = :date
       AND a.status IN ('booked','confirmed')
     ORDER BY sl.\`from\` ASC`,
    { replacements: { storeId, date }, type: SELECT },
  );
  return rows
    .map((r) => ({ ...r, minutes: toMin(r.slot_from) }))
    .filter((r) => r.minutes !== null && r.minutes >= from && r.minutes < to)
    .map((r) => ({
      booking_id: r.id,
      time_label: label12(r.minutes),
      customer: r.customer_name || r.firstname || "Customer",
      service: r.services || "Salon service",
      minutes: r.minutes,
    }));
}

/** Turns what the app sent into a concrete [from, to) in minutes. */
async function resolveRange(storeId, body) {
  const now = istNow();
  const mode = body?.mode || "hours";
  if (mode === "hours") {
    const from = toMin(body?.from);
    const to = toMin(body?.to) === 0 ? 1440 : toMin(body?.to);
    if (from === null || to === null || to <= from) throw Error.BadRequest("Pick a valid from and to time");
    return { from, to, restOfDay: false };
  }
  if (mode === "duration") {
    const hours = Number(body?.duration_hours);
    if (![1, 2, 3, 4].includes(hours)) throw Error.BadRequest("duration_hours must be 1 to 4");
    return { from: now.minutes, to: Math.min(now.minutes + hours * 60, 1440), restOfDay: false };
  }
  if (mode === "rest_of_day") {
    const w = await workingWindow(storeId);
    if (now.minutes >= w.close) throw Error.BadRequest("The salon is already done for today");
    return { from: now.minutes, to: 1440, restOfDay: true };
  }
  throw Error.BadRequest("mode must be hours, duration or rest_of_day");
}

async function overlapsExisting(storeId, date, from, to, ignoreId = null) {
  const list = await getClosuresForDate(storeId, date);
  return list.some((c) => c.id !== ignoreId && toMin(c.from) < to && from < toMin(c.to));
}

const withoutMinutes = (b) => {
  const out = { ...b };
  delete out.minutes;
  return out;
};

const tag = (id) => `closure:${id}`;

async function blockSlots(storeId, closureId, date, from, to) {
  await connection.query(
    `INSERT INTO SlotBlockedDates (slot_id, store_id, blocked_date, reason)
     SELECT s.id, s.store_id, :date, :tag FROM Slots s
     WHERE s.store_id = :storeId AND s.status = 'active'
       AND (s.day = :dayName OR s.day IS NULL)
       AND s.\`from\` >= :fromTime AND s.\`from\` < :toTime
       AND NOT EXISTS (
         SELECT 1 FROM SlotBlockedDates b WHERE b.slot_id = s.id AND b.blocked_date = :date
       )`,
    {
      replacements: {
        storeId,
        date,
        tag: tag(closureId),
        dayName: DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()],
        fromTime: sql(from),
        toTime: to >= 1440 ? "24:00:00" : sql(to),
      },
    },
  );
}

async function unblockSlots(storeId, closureId) {
  await connection.query(
    "DELETE FROM SlotBlockedDates WHERE store_id = :storeId AND reason = :tag",
    { replacements: { storeId, tag: tag(closureId) } },
  );
}

async function loadOwned(storeId, id) {
  const [row] = await connection.query(
    "SELECT * FROM StoreClosures WHERE id = :id AND store_id = :storeId LIMIT 1",
    { replacements: { id, storeId }, type: SELECT },
  );
  if (!row) throw Error.NotFound("Closure not found");
  return row;
}

/** Which closed hours would clash with bookings, before the partner commits. */
export async function checkClosure(storeId, body) {
  const now = istNow();
  const r = await resolveRange(storeId, body);
  const conflicts = await bookingsInRange(storeId, now.date, r.from, r.to);
  return {
    date: now.date,
    from: sql(r.from).slice(0, 5),
    to: sql(Math.min(r.to, 1439)).slice(0, 5),
    range_label: rangeLabel(r.from, r.to),
    short_label: shortRangeLabel(r.from, r.to),
    rest_of_day: r.restOfDay,
    can_close: conflicts.length === 0,
    overlaps_existing: await overlapsExisting(storeId, now.date, r.from, r.to),
    conflicts: conflicts.map(withoutMinutes),
  };
}

export async function createClosure(storeId, body) {
  const now = istNow();
  const reasonType = String(body?.reason_type || "other");
  if (!CLOSE_REASONS[reasonType]) throw Error.BadRequest("Pick a reason for closing");
  const note = String(body?.note || "").trim().slice(0, 160) || null;

  const r = await resolveRange(storeId, body);
  const conflicts = await bookingsInRange(storeId, now.date, r.from, r.to);

  // Ranges to close: all of it, or (free_only) only the hours without bookings.
  let runs = [[r.from, r.to]];
  if (conflicts.length) {
    if (!body?.free_only) {
      throw Error.BadRequest(
        `${conflicts.length} ${conflicts.length === 1 ? "customer has" : "customers have"} already booked and paid for these hours. You can't close while bookings exist. For help, contact GloUp customer care.`,
        { code: "BOOKINGS_EXIST", count: conflicts.length },
      );
    }
    const busyHours = new Set(conflicts.map((c) => Math.floor(c.minutes / 60)));
    runs = [];
    let start = null;
    for (let t = Math.floor(r.from / 60) * 60; t < r.to; t += 60) {
      const free = !busyHours.has(t / 60);
      const segFrom = Math.max(t, r.from);
      const segTo = Math.min(t + 60, r.to);
      if (free && start === null) start = segFrom;
      if (!free && start !== null) {
        runs.push([start, t]);
        start = null;
      }
      if (free && segTo === r.to && start !== null) {
        runs.push([start, segTo]);
        start = null;
      }
    }
    if (!runs.length) throw Error.BadRequest("Every hour in this range has a booking, so nothing can be closed.");
  }

  for (const [a, b] of runs) {
    if (await overlapsExisting(storeId, now.date, a, b)) {
      throw Error.BadRequest("Part of this time is already closed.");
    }
  }

  const created = [];
  for (const [a, b] of runs) {
    const [result] = await connection.query(
      `INSERT INTO StoreClosures (store_id, closure_date, from_time, to_time, reason_type, note, rest_of_day, source)
       VALUES (:storeId, :date, :fromTime, :toTime, :reasonType, :note, :restOfDay, 'partner')`,
      {
        replacements: {
          storeId,
          date: now.date,
          fromTime: sql(a),
          toTime: sql(Math.min(b, 1439)),
          reasonType,
          note,
          restOfDay: r.restOfDay ? 1 : 0,
        },
        type: Sequelize.QueryTypes.INSERT,
      },
    );
    const id = Array.isArray(result) ? result[0] : result;
    await blockSlots(storeId, id, now.date, a, b);
    created.push(view(await loadOwned(storeId, id)));
  }
  return { closures: created, toast: `Salon closed ${created.length === 1 ? created[0].short_label : "for the selected hours"}` };
}

export async function reopenClosure(storeId, id) {
  const row = await loadOwned(storeId, id);
  if (row.status !== "active") return view(row);
  await unblockSlots(storeId, id);
  await connection.query(
    "UPDATE StoreClosures SET status = 'reopened', reopened_at = NOW() WHERE id = :id",
    { replacements: { id } },
  );
  return view({ ...row, status: "reopened" });
}

export async function changeClosureHours(storeId, id, body) {
  const row = await loadOwned(storeId, id);
  if (row.status !== "active") throw Error.BadRequest("This closure was already reopened");
  const date = toIstDatePart(row.closure_date);
  const from = toMin(body?.from);
  const to = toMin(body?.to) === 0 ? 1440 : toMin(body?.to);
  if (from === null || to === null || to <= from) throw Error.BadRequest("Pick a valid from and to time");
  const conflicts = await bookingsInRange(storeId, date, from, to);
  if (conflicts.length) {
    throw Error.BadRequest(
      `${conflicts.length} ${conflicts.length === 1 ? "customer has" : "customers have"} already booked and paid for these hours. You can't close while bookings exist.`,
      { code: "BOOKINGS_EXIST", count: conflicts.length },
    );
  }
  if (await overlapsExisting(storeId, date, from, to, id)) throw Error.BadRequest("Part of this time is already closed.");
  await unblockSlots(storeId, id);
  await connection.query(
    "UPDATE StoreClosures SET from_time = :fromTime, to_time = :toTime, rest_of_day = 0 WHERE id = :id",
    { replacements: { id, fromTime: sql(from), toTime: sql(Math.min(to, 1439)) } },
  );
  await blockSlots(storeId, id, date, from, to);
  return view(await loadOwned(storeId, id));
}

/** ── Emergency close requests (4A.7 / 4A.8) ───────────────────────────── */
const requestStatus = (r) => {
  const created = new Date(r.created_at);
  const createdLabel = created
    .toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })
    .toUpperCase();
  const from = toMin(r.from_time);
  const to = toMin(r.to_time);
  const st = r.status;
  const step = (key, title, sub, state) => ({ key, title, sub, state });
  return {
    id: r.id,
    code: `CR-${r.id}`,
    status: st,
    created_label: createdLabel,
    range_label: rangeLabel(from, to),
    reason_label: EMERGENCY_REASONS[r.reason_type] || "Other",
    steps: [
      step("sent", "Request sent", createdLabel, "done"),
      step("call", "GloUp calls you", "Within 15 min", st === "pending" ? "in_progress" : st === "rejected" ? "pending" : "done"),
      step(
        "customers",
        "Customers moved or refunded",
        "GloUp informs them",
        st === "called" ? "in_progress" : st === "resolved" ? "done" : "pending",
      ),
      step("closed", "Salon shows Closed", rangeLabel(from, to), st === "resolved" ? "done" : "pending"),
    ],
    salon_still_open: st !== "resolved",
  };
};

export async function createCloseRequest(storeId, body) {
  const now = istNow();
  const reasonType = String(body?.reason_type || "");
  if (!EMERGENCY_REASONS[reasonType]) throw Error.BadRequest("Pick what happened");
  const note = String(body?.note || "").trim().slice(0, 255) || null;

  let range;
  if (body?.from && body?.to) range = await resolveRange(storeId, { mode: "hours", from: body.from, to: body.to });
  else range = await resolveRange(storeId, { mode: "rest_of_day" });
  const bookings = await bookingsInRange(storeId, now.date, range.from, range.to);

  const [result] = await connection.query(
    `INSERT INTO PartnerCloseRequests (store_id, closure_date, from_time, to_time, reason_type, note, bookings_json)
     VALUES (:storeId, :date, :fromTime, :toTime, :reasonType, :note, :bookings)`,
    {
      replacements: {
        storeId,
        date: now.date,
        fromTime: sql(range.from),
        toTime: sql(Math.min(range.to, 1439)),
        reasonType,
        note,
        bookings: JSON.stringify(bookings.map(withoutMinutes)),
      },
      type: Sequelize.QueryTypes.INSERT,
    },
  );
  const id = Array.isArray(result) ? result[0] : result;
  return getCloseRequest(storeId, id);
}

export async function getCloseRequest(storeId, id) {
  const [row] = await connection.query(
    "SELECT * FROM PartnerCloseRequests WHERE id = :id AND store_id = :storeId LIMIT 1",
    { replacements: { id, storeId }, type: SELECT },
  );
  if (!row) throw Error.NotFound("Request not found");
  return requestStatus(row);
}

/** "9:00 AM": when the salon next opens by itself (from its working hours). */
export async function reopenLabel(storeId) {
  const w = await workingWindow(storeId);
  return label12(w.open);
}

export const closeReasonOptions = () => ({ close: CLOSE_REASONS, emergency: EMERGENCY_REASONS });
