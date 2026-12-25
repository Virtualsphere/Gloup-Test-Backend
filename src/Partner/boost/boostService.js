/**
 * 09 Marketing & Boost.
 *
 * A boost is paid visibility: for a few days the salon sorts first for
 * customers inside a radius, shows in the home-page ad slot and (optionally)
 * under search "Recommended". Every screen repeats the same promise — a boost
 * buys how often you are seen, never bookings.
 *
 * Prices live in BoostPrices so an admin can change them without a release.
 */

import { Sequelize } from "sequelize";
import Razorpay from "razorpay";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { inr } from "../catalog/catalogService.js";
import { compactInr } from "../insights/insightsService.js";
import { istDate } from "../../core/utils/storeOffers.js";
import { verifyPin, pinStatus } from "../insights/payoutService.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** Reach the slider allows, in km (9.2). */
export const RADIUS = { min: 4, max: 10, default: 4 };

/** 18% GST on top of the boost price (9.3 shows one inclusive total). */
const GST_RATE = 0.18;

/**
 * Customers within reach, estimated from an average city density rather than
 * counted: the number is a guide on the slider, not a promise. Tuned so 10 km
 * reads "≈ 21,000 customers", as in the design.
 */
const CUSTOMERS_PER_SQ_KM = 67;

/** A boost starts the next morning, so the salon has time to get ready. */
const START_HOUR_LABEL = "6 AM";

export const PLACEMENTS = [
  {
    key: "top_list",
    label: "Top of nearby list",
    note: "Appear above other salons within your reach",
    default: true,
  },
  {
    key: "home_ad",
    label: "Home page ad",
    note: "A card on the customer home page",
    default: true,
  },
  {
    key: "search_recommended",
    label: 'Search "Recommended"',
    note: "Show under Recommended in search results",
    default: false,
  },
];

const PLACEMENT_LABELS = {
  top_list: "Top list",
  home_ad: "Home ad",
  search_recommended: "Search",
};

const dayLabel = (date) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    { day: "numeric", month: "short", timeZone: "Asia/Kolkata" },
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

/** "Top list + Home ad" from the stored comma list. */
const placementLabel = (placements) =>
  String(placements || "")
    .split(",")
    .map((key) => PLACEMENT_LABELS[key.trim()])
    .filter(Boolean)
    .join(" + ") || "Top list";

const parsePlacements = (value) => {
  const keys = (Array.isArray(value) ? value : String(value || "").split(","))
    .map((key) => String(key).trim())
    .filter((key) => PLACEMENTS.some((p) => p.key === key));
  const unique = [...new Set(keys)];
  if (!unique.length) throw Error.BadRequest("Choose at least one placement");
  return unique;
};

const parseRadius = (value) => {
  const km = Math.round(Number(value ?? RADIUS.default));
  if (!Number.isFinite(km) || km < RADIUS.min || km > RADIUS.max) {
    throw Error.BadRequest(
      `Reach has to be between ${RADIUS.min} and ${RADIUS.max} km`,
    );
  }
  return km;
};

/** "4 km · standard" / "10 km · extended". */
export const radiusLabel = (km) =>
  `${km} km · ${km > RADIUS.min ? "extended" : "standard"}`;

/** "≈ 21,000 customers in 10 km · extended reach costs more". */
export function reachNote(km) {
  const people = Math.PI * km * km * CUSTOMERS_PER_SQ_KM;
  const rounded =
    people >= 10000
      ? Math.round(people / 1000) * 1000
      : Math.round(people / 100) * 100;
  const count = rounded.toLocaleString("en-IN");
  return km > RADIUS.min
    ? `≈ ${count} customers in ${radiusLabel(km)} reach costs more`
    : `≈ ${count} customers in ${radiusLabel(km)} reach`;
}

async function priceRows() {
  const rows = await connection.query(
    `SELECT duration_key, label, days, price, extended_extra FROM BoostPrices
     WHERE status = 'active' ORDER BY sort ASC`,
    { type: SELECT },
  );
  if (!rows.length) throw Error.BadRequest("Boost prices are not set up yet");
  return rows;
}

/**
 * Extra for reaching past the standard 4 km, charged in proportion to how far
 * the slider was pushed, so the price moves with it.
 */
function extendedExtra(row, km) {
  const span = RADIUS.max - RADIUS.min;
  const extra = (Number(row.extended_extra) * (km - RADIUS.min)) / span;
  return Math.round(extra);
}

function priceFor(row, km) {
  const base = Number(row.price) + extendedExtra(row, km);
  const gst = Math.round(base * GST_RATE);
  return { base, gst, total: base + gst };
}

async function storeArea(storeId) {
  const [row] = await connection.query(
    `SELECT s.name, pa.area, pa.city FROM Store s
     LEFT JOIN PartnerAddress pa
            ON pa.store_id = s.id AND pa.status = 'active'
     WHERE s.id = :storeId
     ORDER BY pa.id DESC LIMIT 1`,
    { replacements: { storeId }, type: SELECT },
  );
  return {
    name: (row?.name || "Your salon").trim(),
    area: (row?.area || row?.city || "your area").trim(),
  };
}

/** The boost a salon is paying for right now, scheduled or live. */
async function currentBoost(storeId) {
  const today = istDate();
  const [row] = await connection.query(
    `SELECT * FROM StoreBoosts
     WHERE store_id = :storeId AND status IN ('scheduled','live')
       AND payment_status IN ('paid','pending') AND ends_on >= :today
     ORDER BY id DESC LIMIT 1`,
    { replacements: { storeId, today }, type: SELECT },
  );
  return row || null;
}

/** ── 9.1 Marketing hub ──────────────────────────────────────────────── */

export async function getHub(storeId) {
  const today = istDate();
  const monthStart = `${today.slice(0, 7)}-01`;

  const [views] = await connection.query(
    `SELECT COALESCE(SUM(views), 0) AS views FROM StoreProfileViews
     WHERE store_id = :storeId AND view_date >= :monthStart`,
    { replacements: { storeId, monthStart }, type: SELECT },
  );
  const boost = await currentBoost(storeId);
  const prices = await priceRows();
  const from = Math.min(...prices.map((row) => Number(row.price)));

  return {
    title: "Marketing",
    subtitle: "Get seen by more customers nearby",
    boost_card: {
      title: "Boost your salon",
      body: `Show up first to customers within ${RADIUS.default} km. A few promoted salons share the top spots. Per day, week or month.`,
      from_label: `From ${inr(from)}`,
      cta: boost ? "View your boost" : "Start a boost",
      has_boost: Boolean(boost),
      boost_id: boost?.id ?? null,
    },
    views: {
      count: Number(views?.views || 0),
      label: `${Number(views?.views || 0).toLocaleString("en-IN")} profile views this month`,
      note: "Boosted salons nearby get about 3× more views",
    },
    options: [
      {
        key: "top_list",
        label: "Top listing",
        note: `Within about ${RADIUS.default} km`,
        available: true,
      },
      {
        key: "home_ad",
        label: "Home page ad",
        note: "A card on the customer home page",
        available: true,
      },
      {
        key: "search_recommended",
        label: "Search: Recommended",
        note: "Under Recommended in search",
        available: true,
      },
      {
        key: "pay_day_offer",
        label: "Pay-day offer (1st–5th)",
        note: "Coming later",
        available: false,
        badge: "V2",
      },
      {
        key: "festival_push",
        label: "Festival push offer",
        note: "Coming later",
        available: false,
        badge: "V2",
      },
    ],
  };
}

/** ── 9.2 Boost · setup ──────────────────────────────────────────────── */

export async function getBoostOptions(storeId, query = {}) {
  const prices = await priceRows();
  const { area } = await storeArea(storeId);
  // The app asks again as the reach slider moves, so the prices and the note
  // it shows always come from here.
  const asked = query.radius_km;
  const km =
    asked === undefined || asked === null || asked === ""
      ? RADIUS.default
      : parseRadius(asked);

  return {
    step: { current: 1, total: 2 },
    placements: PLACEMENTS,
    reach: {
      ...RADIUS,
      value: km,
      min_label: radiusLabel(RADIUS.min),
      max_label: radiusLabel(RADIUS.max),
      note: reachNote(km),
      area,
    },
    durations: prices.map((row) => {
      const price = priceFor(row, km);
      return {
        key: row.duration_key,
        label: row.label,
        days: Number(row.days),
        amount: price.base,
        amount_label: inr(price.base),
      };
    }),
    pin_required: true,
    next_label: "Next: Review & pay",
  };
}

/** ── 9.3 Boost · review & pay ───────────────────────────────────────── */

export async function getQuote(storeId, body = {}) {
  const placements = parsePlacements(body.placements);
  const km = parseRadius(body.radius_km);
  const prices = await priceRows();
  const row = prices.find(
    (option) => option.duration_key === String(body.duration_key || "week"),
  );
  if (!row) throw Error.BadRequest("Pick how long the boost should run");

  const { area } = await storeArea(storeId);
  const price = priceFor(row, km);
  const startsOn = addDays(istDate(), 1);
  const endsOn = addDays(startsOn, Number(row.days) - 1);
  const pin = await pinStatus(storeId);

  return {
    step: { current: 2, total: 2 },
    placements,
    placement_label: placementLabel(placements.join(",")),
    radius_km: km,
    area_label: `${km} km around ${area}`,
    duration: { key: row.duration_key, label: row.label, days: Number(row.days) },
    dates_label: `${dayLabel(startsOn)} – ${dayLabel(endsOn)} (${row.days} ${Number(row.days) === 1 ? "day" : "days"})`,
    starts_on: startsOn,
    ends_on: endsOn,
    amount: price.base,
    gst: price.gst,
    total: price.total,
    total_label: `${inr(price.total)}`,
    total_caption: "Total (incl. GST)",
    disclaimer:
      "Boost increases how often you are seen. It does not guarantee bookings.",
    schedule_note: `Starts tomorrow ${START_HOUR_LABEL} · Scheduled`,
    payment_modes: [
      { key: "payout", label: "Pay from next payout" },
      { key: "upi", label: "UPI now" },
    ],
    pin_required: true,
    pin_set: pin.is_set,
    cta: "Pay & schedule boost",
  };
}

/**
 * Creates the boost. Paying from the next payout schedules it straight away
 * (the amount comes off the payout); UPI leaves it pending until Razorpay
 * confirms the payment.
 */
export async function createBoost(storeId, body = {}) {
  // PIN-gated like payouts (7.6); a salon that has not set one yet is sent to
  // the PIN screen by the app before it gets here.
  if ((await pinStatus(storeId)).is_set) await verifyPin(storeId, body);

  const quote = await getQuote(storeId, body);
  const mode = body.payment_mode === "upi" ? "upi" : "payout";
  if (await currentBoost(storeId)) {
    throw Error.BadRequest("A boost is already running. End it first.");
  }

  const result = await connection.query(
    `INSERT INTO StoreBoosts
       (store_id, placements, radius_km, duration_key, starts_on, ends_on,
        price, gst, total, payment_mode, payment_status, status)
     VALUES (:storeId, :placements, :radius, :duration, :startsOn, :endsOn,
        :price, :gst, :total, :mode, :paymentStatus, 'scheduled')`,
    {
      replacements: {
        storeId,
        placements: quote.placements.join(","),
        radius: quote.radius_km,
        duration: quote.duration.key,
        startsOn: quote.starts_on,
        endsOn: quote.ends_on,
        price: quote.amount,
        gst: quote.gst,
        total: quote.total,
        mode,
        paymentStatus: mode === "payout" ? "paid" : "pending",
      },
      type: Sequelize.QueryTypes.INSERT,
    },
  );
  const id = Array.isArray(result) ? result[0] : result;

  if (mode === "payout") {
    return {
      boost_id: id,
      status: "scheduled",
      payment_status: "paid",
      message: `Boost scheduled. ${inr(quote.total)} comes off your next payout.`,
      schedule_note: quote.schedule_note,
    };
  }

  if (!process.env.RZ_PAY_ID || !process.env.RZ_PAY_KEY) {
    throw Error.BadRequest("Online payment is not available right now");
  }
  const razorpay = new Razorpay({
    key_id: process.env.RZ_PAY_ID,
    key_secret: process.env.RZ_PAY_KEY,
  });
  const order = await razorpay.orders.create({
    amount: Math.round(quote.total * 100),
    currency: "INR",
    receipt: `boost_${id}`,
    notes: { store_id: String(storeId), boost_id: String(id) },
  });
  await connection.query(
    "UPDATE StoreBoosts SET razorpay_order_id = :orderId WHERE id = :id",
    { replacements: { orderId: order.id, id } },
  );

  return {
    boost_id: id,
    status: "scheduled",
    payment_status: "pending",
    order_id: order.id,
    amount: quote.total,
    razorpay_key: process.env.RZ_PAY_ID,
    schedule_note: quote.schedule_note,
  };
}

/** Marks a UPI boost paid once Razorpay's signature checks out. */
export async function verifyBoostPayment(storeId, body = {}) {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body;
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    throw Error.BadRequest("Payment details are incomplete");
  }

  const { createHmac } = await import("crypto");
  const expected = createHmac("sha256", process.env.RZ_PAY_KEY || "")
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest("hex");
  if (expected !== razorpay_signature) {
    throw Error.BadRequest("Payment could not be verified");
  }

  const [row] = await connection.query(
    "SELECT id, total FROM StoreBoosts WHERE store_id = :storeId AND razorpay_order_id = :orderId LIMIT 1",
    { replacements: { storeId, orderId: razorpay_order_id }, type: SELECT },
  );
  if (!row) throw Error.NotFound("Boost not found");

  await connection.query(
    "UPDATE StoreBoosts SET payment_status = 'paid' WHERE id = :id",
    { replacements: { id: row.id } },
  );
  return {
    boost_id: row.id,
    payment_status: "paid",
    message: "Boost scheduled. You are all set.",
  };
}

/** ── 9.4 Boost · live stats ─────────────────────────────────────────── */

async function boostStats(boost) {
  const [visits] = await connection.query(
    `SELECT COALESCE(SUM(views), 0) AS views FROM StoreProfileViews
     WHERE store_id = :storeId AND view_date BETWEEN :from AND :to`,
    {
      replacements: {
        storeId: boost.store_id,
        from: boost.starts_on,
        to: boost.ends_on,
      },
      type: SELECT,
    },
  );
  const [bookings] = await connection.query(
    `SELECT COUNT(*) AS bookings, COALESCE(SUM(a.amount), 0) AS revenue
     FROM appointments a
     WHERE a.store_id = :storeId
       AND a.status NOT IN ('cancelled','refunded')
       AND DATE(DATE_ADD(a.created_at, INTERVAL 330 MINUTE)) BETWEEN :from AND :to`,
    {
      replacements: {
        storeId: boost.store_id,
        from: boost.starts_on,
        to: boost.ends_on,
      },
      type: SELECT,
    },
  );

  /** How much more the salon is seen, against the fortnight before the boost. */
  const [before] = await connection.query(
    `SELECT COALESCE(SUM(views), 0) AS views FROM StoreProfileViews
     WHERE store_id = :storeId AND view_date BETWEEN :from AND :to`,
    {
      replacements: {
        storeId: boost.store_id,
        from: addDays(boost.starts_on, -14),
        to: addDays(boost.starts_on, -1),
      },
      type: SELECT,
    },
  );

  const today = istDate();
  const elapsed = Math.max(
    1,
    Math.min(daysBetween(boost.starts_on, today), daysBetween(boost.starts_on, boost.ends_on)),
  );
  const perDay = Number(visits?.views || 0) / elapsed;
  const beforePerDay = Number(before?.views || 0) / 14;
  const lift = beforePerDay > 0 ? perDay / beforePerDay : 0;

  return {
    impressions: Number(boost.impressions || 0),
    visits: Number(visits?.views || 0),
    bookings: Number(bookings?.bookings || 0),
    revenue: Number(bookings?.revenue || 0),
    lift_label: lift >= 1.5 ? `↑ ${Math.round(lift)}× vs before` : null,
    elapsed_days: elapsed,
  };
}

export async function getLiveBoost(storeId) {
  const boost = await currentBoost(storeId);
  if (!boost) {
    return { has_boost: false, empty: "No boost is running right now" };
  }

  const stats = await boostStats(boost);
  const totalDays = daysBetween(boost.starts_on, boost.ends_on);

  return {
    has_boost: true,
    id: boost.id,
    title: "Boost",
    subtitle: `${placementLabel(boost.placements)} · ${boost.radius_km} km`,
    status: boost.payment_status === "paid" ? "live" : "pending",
    status_label: boost.payment_status === "paid" ? "Live" : "Payment pending",
    progress_label: `Day ${stats.elapsed_days} of ${totalDays}`,
    ends_label: `Ends ${dayLabel(boost.ends_on)}`,
    progress: Math.min(1, stats.elapsed_days / totalDays),
    tiles: [
      {
        key: "seen_by",
        label: "Seen by",
        value: stats.impressions.toLocaleString("en-IN"),
        note: stats.lift_label,
      },
      {
        key: "visits",
        label: "Profile visits",
        value: stats.visits.toLocaleString("en-IN"),
      },
      {
        key: "bookings",
        label: "Bookings after visit",
        value: String(stats.bookings),
      },
      {
        key: "revenue",
        label: "Revenue from them",
        value: compactInr(stats.revenue),
      },
    ],
    disclaimer:
      "Bookings are shown for information — boosts pay for visibility only.",
    end_label: "End boost early",
  };
}

/**
 * Ends a boost before its last day. Nothing is refunded for a boost the salon
 * stops itself; only an admin pause refunds the unused days (9.5).
 */
export async function endBoost(storeId, boostId) {
  const [row] = await connection.query(
    "SELECT id, status FROM StoreBoosts WHERE id = :id AND store_id = :storeId LIMIT 1",
    { replacements: { id: boostId, storeId }, type: SELECT },
  );
  if (!row) throw Error.NotFound("Boost not found");
  if (row.status === "ended") throw Error.BadRequest("This boost has ended");

  await connection.query(
    `UPDATE StoreBoosts SET status = 'ended', ended_at = NOW(), ends_on = :today
     WHERE id = :id`,
    { replacements: { id: row.id, today: istDate() } },
  );
  return { ok: true, message: "Boost ended. You keep today's visibility." };
}

/** ── 9.5 Boost history ──────────────────────────────────────────────── */

export async function getHistory(storeId) {
  const rows = await connection.query(
    `SELECT * FROM StoreBoosts WHERE store_id = :storeId
     ORDER BY starts_on DESC, id DESC LIMIT 20`,
    { replacements: { storeId }, type: SELECT },
  );

  const items = [];
  for (const boost of rows) {
    const stats = await boostStats(boost);
    const paused = boost.status === "paused";
    items.push({
      id: boost.id,
      title: `${dayLabel(boost.starts_on)}–${dayLabel(boost.ends_on)} · ${placementLabel(boost.placements)}`,
      status: boost.status,
      status_label: paused ? "Paused by admin" : boost.status === "ended" ? "Ended" : "Live",
      status_tone: paused ? "error" : boost.status === "ended" ? "neutral" : "success",
      stats: [
        { label: "Seen by", value: stats.impressions.toLocaleString("en-IN") },
        { label: "Profile visits", value: stats.visits.toLocaleString("en-IN") },
        { label: "Bookings after visit", value: String(stats.bookings) },
      ],
      paused_reason: paused
        ? boost.paused_reason ||
          "Paused by the GloUp team. Unused days are refunded to your payout."
        : null,
      support: paused ? "WhatsApp support" : null,
      again_label: paused ? null : "Boost again",
      again: paused
        ? null
        : {
            placements: String(boost.placements || "").split(","),
            radius_km: Number(boost.radius_km),
            duration_key: boost.duration_key,
          },
    });
  }
  return { items, empty: "No boosts yet" };
}
