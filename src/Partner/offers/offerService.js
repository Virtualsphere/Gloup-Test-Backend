import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { inr } from "../catalog/catalogService.js";
import { istDate, istMinutesNow, loadOffers } from "../../core/utils/storeOffers.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** A flash offer runs from now until 8 PM the same day (6B.4). */
const FLASH_ENDS_AT = 20 * 60;

/** Floors from the GloUp starting prices shown on 6B.3. */
const STARTING_FLOORS = [
  { match: /haircut/i, amount: 49 },
  { match: /trim/i, amount: 29 },
  { match: /shave/i, amount: 29 },
];
const DEFAULT_FLOOR = 29;

export const floorFor = (name) =>
  STARTING_FLOORS.find((f) => f.match.test(String(name || "")))?.amount ??
  DEFAULT_FLOOR;

export const STARTING_PRICES_LABEL =
  "Offer price can’t go below GloUp starting prices (Trim ₹29 · Shave ₹29 · Haircut ₹49).";

const pad = (n) => String(n).padStart(2, "0");
const minutesToSql = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}:00`;

const timeLabel = (time) => {
  const m = String(time || "").match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const suffix = h >= 12 ? "PM" : "AM";
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return min === 0 ? `${hour12} ${suffix}` : `${hour12}:${pad(min)} ${suffix}`;
};

const dayLabel = (date, { weekday = false } = {}) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString("en-IN", {
    ...(weekday ? { weekday: "short" } : {}),
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  });

const dayNumber = (date) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString("en-IN", {
    day: "numeric",
    timeZone: "Asia/Kolkata",
  });

/** "5 – 14 Dec · 11 AM – 4 PM", or "Today · until 8 PM" for a flash. */
function runsLabel(offer) {
  if (offer.mode === "flash") {
    return `Today · until ${timeLabel(offer.quiet_to) || "8 PM"}`;
  }
  const from = timeLabel(offer.quiet_from);
  const to = timeLabel(offer.quiet_to);
  const dates = `${dayNumber(offer.starts_on)} – ${dayLabel(offer.ends_on)}`;
  return from && to ? `${dates} · ${from} – ${to}` : dates;
}

const discountLabel = (offer) =>
  offer.discount_type === "percent"
    ? `${Math.round(Number(offer.discount_value))}% off`
    : `${inr(offer.discount_value)} off`;

async function offerServices(offerIds) {
  if (!offerIds.length) return new Map();
  const rows = await connection.query(
    `SELECT os.*, s.service_name, s.duration, s.service_for
     FROM StoreOfferServices os
     INNER JOIN StoreServices s ON s.id = os.service_id
     WHERE os.offer_id IN (:offerIds)
     ORDER BY os.id ASC`,
    { replacements: { offerIds }, type: SELECT },
  );
  const byOffer = new Map();
  for (const row of rows) {
    const list = byOffer.get(Number(row.offer_id)) || [];
    list.push({
      service_id: Number(row.service_id),
      name: row.service_name,
      base_amount: Number(row.base_amount),
      base_label: inr(row.base_amount),
      offer_amount: Number(row.offer_amount),
      offer_label: inr(row.offer_amount),
    });
    byOffer.set(Number(row.offer_id), list);
  }
  return byOffer;
}

/** Bookings taken and money earned while each offer has been running. */
async function offerStats(offerIds) {
  if (!offerIds.length) return new Map();
  const rows = await connection.query(
    `SELECT o.id AS offer_id, COUNT(DISTINCT a.id) AS bookings,
            COALESCE(SUM(DISTINCT a.amount), 0) AS earned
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
  return new Map(
    rows.map((r) => [
      Number(r.offer_id),
      { bookings: Number(r.bookings), earned: Number(r.earned) },
    ]),
  );
}

const derivedStatus = (offer) => {
  if (offer.status === "ended") return "ended";
  if (String(offer.ends_on).slice(0, 10) < istDate()) return "ended";
  return offer.status;
};

function offerView(offer, services, stats) {
  const status = derivedStatus(offer);
  const used = stats?.bookings || 0;
  const limit = offer.booking_limit ? Number(offer.booking_limit) : null;
  const first = services?.[0];
  return {
    id: offer.id,
    title: offer.title,
    status,
    is_live: status === "live",
    status_label:
      status === "live" ? "Live" : status === "paused" ? "Paused" : "Ended",
    discount_label: discountLabel(offer),
    runs_label: runsLabel(offer),
    ends_label:
      offer.mode === "flash"
        ? `ends today ${timeLabel(offer.quiet_to) || "8 PM"}`
        : `ends ${dayLabel(offer.ends_on, { weekday: true })}`,
    services: services || [],
    services_label: (services || []).map((s) => s.name).join(", "),
    // "30% off · ₹450 · ends today 5 PM" under the offer name in the list.
    summary_label: [
      discountLabel(offer),
      first ? first.offer_label : null,
      offer.mode === "flash"
        ? `ends today ${timeLabel(offer.quiet_to) || "8 PM"}`
        : `till ${dayLabel(offer.ends_on)}`,
    ]
      .filter(Boolean)
      .join(" · "),
    bookings_used: used,
    booking_limit: limit,
    bookings_label: limit ? `${used} of ${limit}` : `${used}`,
    bookings_from_offer_label: `${used} ${used === 1 ? "booking" : "bookings"} from offer`,
    progress: limit ? Math.min(used / limit, 1) : null,
    limit_label: limit ? `First ${limit} bookings` : "No limit",
    earned: stats?.earned || 0,
    earned_label: inr(stats?.earned || 0),
    views: Number(offer.views || 0),
    paused_note:
      status === "paused" && offer.paused_at
        ? `Paused since ${new Date(offer.paused_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).toUpperCase()} today. Customers see regular prices. Resume anytime before ${dayLabel(offer.ends_on, { weekday: true })}.`
        : null,
    frozen_label:
      status === "paused" && limit ? `Paused · counts frozen at ${used} of ${limit}` : null,
  };
}

async function loadOffer(storeId, offerId) {
  const [offer] = await connection.query(
    "SELECT * FROM StoreOffers WHERE id = :offerId AND store_id = :storeId LIMIT 1",
    { replacements: { offerId, storeId }, type: SELECT },
  );
  if (!offer) throw Error.NotFound("Offer not found");
  return offer;
}

export async function getOffer(storeId, offerId) {
  const offer = await loadOffer(storeId, offerId);
  const [services, stats] = await Promise.all([
    offerServices([offer.id]),
    offerStats([offer.id]),
  ]);
  return offerView(offer, services.get(Number(offer.id)), stats.get(Number(offer.id)));
}

/** Services customers have skipped lately - the amber block on 6B.1. */
async function suggestions(storeId) {
  const rows = await connection.query(
    `SELECT s.id, s.service_name, s.amount, s.service_for,
            (SELECT COUNT(*) FROM appointment_items ai
               INNER JOIN appointments a ON a.id = ai.appointment_id
              WHERE ai.service_id = s.id AND a.store_id = :storeId
                AND a.status NOT IN ('cancelled','refunded')
                AND a.created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)) AS recent
     FROM StoreServices s
     WHERE s.store_id = :storeId AND s.status = 'active'
       AND s.id NOT IN (
         SELECT os.service_id FROM StoreOfferServices os
         INNER JOIN StoreOffers o ON o.id = os.offer_id
         WHERE o.store_id = :storeId AND o.status IN ('live','paused')
       )
     ORDER BY recent ASC, s.amount DESC
     LIMIT 3`,
    { replacements: { storeId }, type: SELECT },
  );
  const genders = { female: "women", male: "men", unisex: "unisex" };
  return rows
    .filter((r) => Number(r.recent) <= 1)
    .map((r) => ({
      service_id: Number(r.id),
      name: `${r.service_name} (${genders[r.service_for] || "unisex"})`,
      price_label: inr(r.amount),
      recent_label:
        Number(r.recent) === 0
          ? "no bookings in 7 days"
          : `${r.recent} booking in 7 days`,
    }));
}

/** 6B.1 / 6B.9 Offers tab. */
export async function listOffers(storeId) {
  const offers = await connection.query(
    "SELECT * FROM StoreOffers WHERE store_id = :storeId ORDER BY id DESC",
    { replacements: { storeId }, type: SELECT },
  );
  const [services, stats] = await Promise.all([
    offerServices(offers.map((o) => o.id)),
    offerStats(offers.map((o) => o.id)),
  ]);
  const views = offers.map((o) =>
    offerView(o, services.get(Number(o.id)), stats.get(Number(o.id))),
  );
  const live = views.filter((o) => o.status === "live");
  const paused = views.filter((o) => o.status === "paused");
  const ended = views.filter((o) => o.status === "ended");
  const picks = await suggestions(storeId);

  return {
    live,
    paused,
    ended_count: ended.length,
    suggestions: picks,
    suggestions_title: "Not booked often in the last 7 days",
    suggestions_body:
      "Customers are skipping these. An offer can bring them back.",
    flash_all_label: picks.length
      ? `Start 20% flash offer on all ${picks.length}`
      : null,
    paused_hint: 'Turn the switch on, or open the offer and tap “Resume offer”.',
  };
}

function priceFor(service, type, value) {
  const base = Number(service.amount || 0);
  const price =
    type === "percent" ? base * (1 - Number(value) / 100) : base - Number(value);
  return Math.max(Math.round(price), 0);
}

/** 6B.2 - 6B.5: start an offer on the chosen services. */
export async function createOffer(storeId, body) {
  const serviceIds = [...new Set((body?.service_ids || []).map(Number).filter(Boolean))];
  if (!serviceIds.length) throw Error.BadRequest("Pick at least one service");

  const type = body?.discount_type === "amount" ? "amount" : "percent";
  const value = Number(body?.discount_value);
  if (!Number.isFinite(value) || value <= 0) throw Error.BadRequest("Set a discount");
  if (type === "percent" && value >= 100) throw Error.BadRequest("Discount must be under 100%");

  const services = await connection.query(
    `SELECT s.id, s.service_name, s.amount, s.service_category, sc.name AS category_name
     FROM StoreServices s
     LEFT JOIN Servicecategory sc ON sc.id = s.service_category
     WHERE s.store_id = :storeId AND s.id IN (:serviceIds) AND s.status = 'active'`,
    { replacements: { storeId, serviceIds }, type: SELECT },
  );
  if (services.length !== serviceIds.length) {
    throw Error.BadRequest("Some of those services are not available");
  }

  const priced = services.map((s) => {
    const price = priceFor(s, type, value);
    const floor = floorFor(s.service_name);
    if (price < floor) {
      throw Error.BadRequest(
        `${s.service_name} would drop to ${inr(price)}. ${STARTING_PRICES_LABEL}`,
      );
    }
    return { ...s, offer_amount: price };
  });

  const flash = body?.mode === "flash";
  const today = istDate();
  const startsOn = flash ? today : String(body?.from || today).slice(0, 10);
  const endsOn = flash ? today : String(body?.to || startsOn).slice(0, 10);
  if (endsOn < startsOn) throw Error.BadRequest("The end date is before the start date");

  const quietFrom = flash
    ? minutesToSql(istMinutesNow())
    : body?.quiet_from
      ? String(body.quiet_from)
      : null;
  const quietTo = flash
    ? minutesToSql(FLASH_ENDS_AT)
    : body?.quiet_to
      ? String(body.quiet_to)
      : null;

  const limit = body?.booking_limit ? Number(body.booking_limit) : null;
  if (limit !== null && (!Number.isInteger(limit) || limit <= 0)) {
    throw Error.BadRequest("The booking limit must be a whole number");
  }

  const label = type === "percent" ? `${Math.round(value)}%` : inr(value);
  const categories = [...new Set(services.map((s) => s.category_name).filter(Boolean))];
  const title =
    String(body?.title || "").trim() ||
    (categories.length === 1
      ? `${label} off ${categories[0].toLowerCase()}`
      : `${label} off ${services.length} ${services.length === 1 ? "service" : "services"}`);

  const [result] = await connection.query(
    `INSERT INTO StoreOffers
       (store_id, title, discount_type, discount_value, mode, starts_on, ends_on, quiet_from, quiet_to, booking_limit, status)
     VALUES (:storeId, :title, :type, :value, :mode, :startsOn, :endsOn, :quietFrom, :quietTo, :limit, 'live')`,
    {
      replacements: {
        storeId,
        title: title.slice(0, 120),
        type,
        value,
        mode: flash ? "flash" : "dates",
        startsOn,
        endsOn,
        quietFrom,
        quietTo,
        limit,
      },
      type: Sequelize.QueryTypes.INSERT,
    },
  );
  const offerId = Array.isArray(result) ? result[0] : result;

  for (const service of priced) {
    await connection.query(
      `INSERT INTO StoreOfferServices (offer_id, service_id, base_amount, offer_amount)
       VALUES (:offerId, :serviceId, :base, :offer)`,
      {
        replacements: {
          offerId,
          serviceId: service.id,
          base: Number(service.amount || 0),
          offer: service.offer_amount,
        },
      },
    );
  }

  return { offer: await getOffer(storeId, offerId), toast: `${title} is live` };
}

/** 6B.2 / 6B.3: what the partner can put on offer, and the live price preview. */
export async function offerDraftOptions(storeId, query = {}) {
  const type = query?.discount_type === "amount" ? "amount" : "percent";
  const value = Number(query?.discount_value);

  const rows = await connection.query(
    `SELECT s.id, s.service_name, s.amount, s.duration, s.service_for,
            (SELECT COUNT(*) FROM appointment_items ai
               INNER JOIN appointments a ON a.id = ai.appointment_id
              WHERE ai.service_id = s.id AND a.store_id = :storeId
                AND a.status NOT IN ('cancelled','refunded')
                AND a.created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)) AS recent,
            EXISTS (
              SELECT 1 FROM StoreOfferServices os
              INNER JOIN StoreOffers o ON o.id = os.offer_id
              WHERE os.service_id = s.id AND o.store_id = :storeId
                AND o.status IN ('live','paused')
            ) AS on_offer
     FROM StoreServices s
     WHERE s.store_id = :storeId AND s.status = 'active'
     ORDER BY recent ASC, s.id DESC`,
    { replacements: { storeId }, type: SELECT },
  );

  const genders = { female: "Women", male: "Men", unisex: "Unisex" };
  const services = rows.map((r) => {
    const minutes = String(r.duration || "").match(/^(\d{1,2}):(\d{2})/);
    const duration = minutes ? Number(minutes[1]) * 60 + Number(minutes[2]) : 60;
    const base = Number(r.amount || 0);
    const preview =
      Number.isFinite(value) && value > 0 ? priceFor(r, type, value) : null;
    return {
      service_id: Number(r.id),
      name: r.service_name,
      meta_label: `${duration} min · ${genders[r.service_for] || "Unisex"}`,
      price: base,
      price_label: inr(base),
      low_bookings: Number(r.recent) <= 1,
      already_on_offer: Boolean(Number(r.on_offer)),
      offer_price: preview,
      offer_price_label: preview === null ? null : inr(preview),
      below_floor: preview !== null && preview < floorFor(r.service_name),
    };
  });

  return {
    services,
    suggested_first: true,
    percent_options: [10, 20, 30, 50],
    amount_options: [20, 50, 100, 200],
    limit_options: [
      { label: "No limit", value: null },
      { label: "20 bookings", value: 20 },
      { label: "50 bookings", value: 50 },
    ],
    quiet_hours_default: { from: "11:00:00", to: "16:00:00" },
    flash_label: `Ends ${timeLabel(minutesToSql(FLASH_ENDS_AT))} today. Shown with ⚡ to nearby customers.`,
    floor_note: STARTING_PRICES_LABEL,
    keep_price_note:
      "Bookings made during the offer keep the offer price, even if you end it early.",
  };
}

/** 6B.7: what pausing does, before the partner commits. */
export async function pausePreview(storeId, offerId) {
  const offer = await getOffer(storeId, offerId);
  return {
    offer,
    title: `Pause “${offer.title}”?`,
    subtitle: "You can resume it anytime",
    consequences: [
      { icon: "eye", text: "Customers see your regular prices again" },
      {
        icon: "check",
        text: `${offer.bookings_used} ${offer.bookings_used === 1 ? "booking" : "bookings"} already made keep the offer price`,
      },
      {
        icon: "calendar",
        text: `The end date stays ${offer.ends_label.replace("ends ", "")} — pausing doesn’t extend it`,
      },
      {
        icon: "chart",
        text: `Booking count stays at ${offer.bookings_label}`,
      },
    ],
  };
}

async function setStatus(storeId, offerId, status) {
  await loadOffer(storeId, offerId);
  const stamp =
    status === "paused"
      ? ", paused_at = NOW()"
      : status === "ended"
        ? ", ended_at = NOW()"
        : ", paused_at = NULL";
  await connection.query(
    `UPDATE StoreOffers SET status = :status${stamp} WHERE id = :offerId AND store_id = :storeId`,
    { replacements: { status, offerId, storeId } },
  );
  return getOffer(storeId, offerId);
}

export const pauseOffer = (storeId, offerId) => setStatus(storeId, offerId, "paused");
export const endOffer = (storeId, offerId) => setStatus(storeId, offerId, "ended");

export async function resumeOffer(storeId, offerId) {
  const offer = await loadOffer(storeId, offerId);
  if (derivedStatus(offer) === "ended") {
    throw Error.BadRequest("This offer has ended. Create a new one to run it again.");
  }
  return setStatus(storeId, offerId, "live");
}

/** The partner app's own view of what is live right now (ignores quiet hours). */
export const liveNow = (storeId) => loadOffers([storeId], { ignoreWindow: true });
