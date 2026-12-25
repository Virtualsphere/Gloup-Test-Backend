import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { loadOffers } from "../../core/utils/storeOffers.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** Live bookings - the ones that still count against turning a service off. */
const LIVE_BOOKING_STATUSES = "'booked','confirmed'";

/**
 * 6.2 Step 1. Groups the partner picks from, each with the service types they
 * tick. Group keys map onto rows of the `category` table by name; a group with
 * no matching category falls back to the store's first category, so a service
 * always has a valid category id.
 */
export const TAXONOMY = [
  {
    key: "hair",
    title: "Hair",
    subtitle: "Haircut · Colour · Spa",
    icon: "scissors",
    types: ["Haircut", "U-cut", "V-cut", "Hair colour", "Hair spa", "Colour package"],
  },
  {
    key: "face_skin",
    title: "Face & Skin",
    subtitle: "Facial · Clean-up · Bleach · De-tan",
    icon: "sun",
    types: ["Facial", "Clean-up", "Bleach", "De-tan"],
  },
  {
    key: "beard_shave",
    title: "Beard & Shave",
    subtitle: "Men only",
    icon: "user",
    only_for: "male",
    types: ["Beard trim", "Shave", "Beard colour"],
  },
  {
    key: "brows_waxing",
    title: "Brows & Waxing",
    subtitle: "Threading · Eyebrow · Wax",
    icon: "eye",
    types: ["Threading", "Eyebrow", "Full-arm wax", "Full-leg wax"],
  },
  {
    key: "hands_feet",
    title: "Hands & Feet",
    subtitle: "Manicure · Pedicure",
    icon: "star",
    types: ["Manicure", "Pedicure", "Nail art"],
  },
  {
    key: "massage",
    title: "Massage",
    subtitle: "Head · Body",
    icon: "moon",
    types: ["Head massage", "Body massage"],
  },
  {
    key: "makeup_bridal",
    title: "Makeup & Bridal",
    subtitle: "Makeup · Bridal",
    icon: "crown",
    types: ["Party makeup", "Bridal makeup", "Saree draping"],
  },
  {
    key: "packages_combos",
    title: "Packages & Combos",
    subtitle: "Combo offers",
    icon: "tag",
    types: ["Combo"],
  },
];

/** Shown under the price field on step 2 (6.3). */
export const STARTING_PRICES = [
  { label: "Trim", amount: 29 },
  { label: "Shave", amount: 29 },
  { label: "Haircut", amount: 49 },
];

export const DURATION_OPTIONS = [
  { label: "30m", minutes: 30 },
  { label: "45m", minutes: 45 },
  { label: "60m", minutes: 60 },
  { label: "90m", minutes: 90 },
  { label: "2h+", minutes: 120 },
];

const GENDERS = {
  female: "Women",
  male: "Men",
  unisex: "Unisex",
};

export const inr = (amount) =>
  `₹${Math.round(Number(amount) || 0).toLocaleString("en-IN")}`;

const slug = (name) =>
  String(name || "").trim().toLowerCase().replace(/&/g, "and").replace(/\s+/g, "_");

/** "01:30:00" -> 90 */
export const durationMinutes = (time) => {
  const m = String(time || "").match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 60;
};

const durationLabel = (time) => `${durationMinutes(time)} min`;

const sqlDuration = (minutes) => {
  const safe = Math.max(5, Math.min(Number(minutes) || 60, 600));
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}:00`;
};

async function categories() {
  return connection.query(
    "SELECT id, name, image FROM category WHERE status = 'active' ORDER BY id ASC",
    { type: SELECT },
  );
}

/** Group key -> category row, by name. */
async function categoryByGroup() {
  const rows = await categories();
  const byKey = new Map(rows.map((c) => [slug(c.name), c]));
  const resolved = new Map();
  for (const group of TAXONOMY) {
    const match =
      byKey.get(group.key) ||
      byKey.get(slug(group.title)) ||
      rows.find((c) => slug(c.name).startsWith(group.key.split("_")[0]));
    if (match) resolved.set(group.key, match);
  }
  return { rows, resolved };
}

/** 6.2: the picker, with the categories this environment actually has. */
export async function getTaxonomy() {
  const { rows, resolved } = await categoryByGroup();
  return {
    genders: Object.entries(GENDERS).map(([key, label]) => ({ key, label })),
    groups: TAXONOMY.map((group) => ({
      key: group.key,
      title: group.title,
      subtitle: group.subtitle,
      icon: group.icon,
      only_for: group.only_for || null,
      category_id: resolved.get(group.key)?.id || null,
      types: group.types,
    })),
    starting_prices: STARTING_PRICES,
    starting_prices_label: `GloUp starting prices: ${STARTING_PRICES.map((p) => `${p.label} ${inr(p.amount)}`).join(" · ")}`,
    durations: DURATION_OPTIONS,
    offer_hint: "Want to give a discount? Create an offer after this service is live.",
    has_categories: rows.length > 0,
  };
}

/** Live bookings per service, for the turn-off guard (6.8) and remove (6.12). */
async function bookingCounts(storeId) {
  const rows = await connection.query(
    `SELECT ai.service_id AS id, COUNT(*) AS cnt
     FROM appointment_items ai
     INNER JOIN appointments a ON a.id = ai.appointment_id
     WHERE a.store_id = :storeId
       AND a.status IN (${LIVE_BOOKING_STATUSES})
       AND DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE)) >= DATE(DATE_ADD(NOW(), INTERVAL 330 MINUTE))
       AND ai.service_id IS NOT NULL
     GROUP BY ai.service_id`,
    { replacements: { storeId }, type: SELECT },
  );
  return new Map(rows.map((r) => [Number(r.id), Number(r.cnt)]));
}

const serviceView = (row, booked) => {
  const price = Number(row.amount || 0);
  return {
    id: row.id,
    name: row.service_name,
    description: row.description || null,
    price,
    price_label: inr(price),
    duration_min: durationMinutes(row.duration),
    duration_label: durationLabel(row.duration),
    gender: row.service_for || "unisex",
    gender_label: GENDERS[row.service_for] || "Unisex",
    is_active: row.status === "active",
    status_label: row.status === "active" ? "Active" : "Disabled",
    category_id: row.service_category || null,
    category_name: row.category_name || "Other",
    image: row.image || row.category_image || null,
    booked_count: booked,
    // 06B Offers is not built yet; the row keeps the shape the list expects.
    offer: null,
  };
};

/** 6.1 Services list: chips, gender tabs and rows grouped by category. */
export async function listCatalog(storeId, query = {}) {
  const search = String(query.search || "").trim();
  const gender = String(query.gender || "all");
  const categoryId = query.category_id ? Number(query.category_id) : null;

  const rows = await connection.query(
    `SELECT s.*, sc.name AS category_name, c.image AS category_image
     FROM StoreServices s
     LEFT JOIN Servicecategory sc ON sc.id = s.service_category
     LEFT JOIN (
       SELECT name, MIN(image) AS image FROM category
       WHERE status = 'active' GROUP BY name
     ) c ON c.name = sc.name
     WHERE s.store_id = :storeId
     ORDER BY sc.name ASC, s.priority ASC, s.id DESC`,
    { replacements: { storeId }, type: SELECT },
  );
  const counts = await bookingCounts(storeId);
  // 06B: services on a live offer show their offer price and badge.
  const offerRows = await connection.query(
    `SELECT os.service_id, os.offer_amount, o.id AS offer_id, o.title, o.status,
            o.discount_type, o.discount_value
     FROM StoreOfferServices os
     INNER JOIN StoreOffers o ON o.id = os.offer_id
     WHERE o.store_id = :storeId AND o.status IN ('live','paused')`,
    { replacements: { storeId }, type: SELECT },
  );
  const offerByService = new Map(
    offerRows.map((r) => [
      Number(r.service_id),
      {
        id: Number(r.offer_id),
        label: `Part of the offer “${r.title}”`,
        title: r.title,
        status: r.status,
        price_label: inr(r.offer_amount),
        discount_label:
          r.discount_type === "percent"
            ? `${Math.round(Number(r.discount_value))}% OFF`
            : `${inr(r.discount_value)} OFF`,
      },
    ]),
  );
  const all = rows.map((r) => ({
    ...serviceView(r, counts.get(Number(r.id)) || 0),
    offer: offerByService.get(Number(r.id)) || null,
  }));

  const chips = [];
  for (const service of all) {
    const chip = chips.find((c) => c.id === service.category_id);
    if (chip) chip.count += 1;
    else
      chips.push({
        id: service.category_id,
        label: service.category_name,
        count: 1,
      });
  }

  const matches = all.filter((s) => {
    if (categoryId && s.category_id !== categoryId) return false;
    if (gender !== "all" && s.gender !== gender) return false;
    if (search && !s.name.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const sections = [];
  for (const service of matches) {
    const title = (service.category_name || "Other").toUpperCase();
    const section = sections.find((s) => s.title === title);
    if (section) section.services.push(service);
    else sections.push({ title, services: [service] });
  }

  const [store] = await connection.query(
    "SELECT name, is_online FROM Store WHERE id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  const salonName = (store?.name || "Your salon").trim();

  return {
    // The list keeps the salon header of 6.1.
    store: {
      name: salonName,
      initials:
        salonName
          .split(/\s+/)
          .slice(0, 2)
          .map((w) => w[0]?.toUpperCase() || "")
          .join("") || "GL",
      is_live: store?.is_online !== false,
    },
    summary: {
      services_count: all.length,
      offers_count: (await loadOffers([storeId], { ignoreWindow: true })).length,
    },
    chips: [{ id: null, label: "All", count: all.length }, ...chips],
    genders: [
      { key: "all", label: "All" },
      ...Object.entries(GENDERS).map(([key, label]) => ({ key, label })),
    ],
    sections,
    services: matches,
  };
}

async function loadService(storeId, serviceId) {
  const [row] = await connection.query(
    `SELECT s.*, sc.name AS category_name, c.image AS category_image
     FROM StoreServices s
     LEFT JOIN Servicecategory sc ON sc.id = s.service_category
     LEFT JOIN (
       SELECT name, MIN(image) AS image FROM category
       WHERE status = 'active' GROUP BY name
     ) c ON c.name = sc.name
     WHERE s.id = :serviceId AND s.store_id = :storeId LIMIT 1`,
    { replacements: { serviceId, storeId }, type: SELECT },
  );
  if (!row) throw Error.NotFound("Service not found");
  return row;
}

export async function getService(storeId, serviceId) {
  const row = await loadService(storeId, serviceId);
  const counts = await bookingCounts(storeId);
  return serviceView(row, counts.get(Number(row.id)) || 0);
}

/** 6.5 / 6.6: the GloUp photo library, this service's own group first. */
export async function listPhotos(storeId, query = {}) {
  const groupKey = String(query.group || "").trim();
  const serviceName = String(query.service_name || "").trim();

  const rows = await connection.query(
    "SELECT id, group_key, label, url, is_default, sort FROM ServicePhotos WHERE status = 'active' ORDER BY sort ASC, id ASC",
    { type: SELECT },
  );

  const groups = [];
  for (const row of rows) {
    const group = groups.find((g) => g.key === row.group_key);
    const photo = {
      id: row.id,
      url: row.url,
      is_default: Boolean(Number(row.is_default)),
    };
    if (group) group.photos.push(photo);
    else groups.push({ key: row.group_key, title: row.label, photos: [photo] });
  }

  // The service's own group leads, labelled "This service" (6.5).
  const own = groups.findIndex((g) => g.key === groupKey);
  if (own > 0) groups.unshift(...groups.splice(own, 1));
  if (groups.length && groups[0].key === groupKey) {
    groups[0] = {
      ...groups[0],
      title: serviceName || groups[0].title,
      badge: "This service",
    };
  }

  const defaultPhoto =
    groups[0]?.photos.find((p) => p.is_default) || groups[0]?.photos[0] || null;

  return {
    groups,
    default_photo: defaultPhoto,
    note: "GloUp photos only - we add one for you so your menu never looks empty.",
  };
}

function parseService(body, fallbackCategory) {
  const name = String(body?.name || "").trim();
  if (!name) throw Error.BadRequest("Give the service a name");
  const price = Number(body?.price);
  if (!Number.isFinite(price) || price <= 0) {
    throw Error.BadRequest(`Set a price for ${name}`);
  }
  const gender = String(body?.gender || "unisex");
  if (!GENDERS[gender]) throw Error.BadRequest("Pick who the service is for");
  const categoryId = Number(body?.category_id) || fallbackCategory;
  if (!categoryId) throw Error.BadRequest("Pick a group for the service");
  return {
    service_name: name.slice(0, 120),
    description: String(body?.description || "").trim().slice(0, 500) || null,
    amount: Math.round(price),
    duration: sqlDuration(body?.duration_min),
    service_for: gender,
    service_category: categoryId,
    image: String(body?.image || "").trim() || null,
    status: body?.is_active === false ? "inactive" : "active",
  };
}

/**
 * 6.2 - 6.7: publish one service, or all of the ones the partner ticked in
 * step 1. Every service carries its own name, price, duration and photo.
 */
export async function createServices(storeId, body) {
  const items = Array.isArray(body?.services) ? body.services : [body];
  if (!items.length) throw Error.BadRequest("Nothing to publish");
  if (items.length > 10) throw Error.BadRequest("Add up to 10 services at a time");

  const { rows } = await categoryByGroup();
  const fallback = rows[0]?.id || null;
  const payloads = items.map((item) => parseService(item, fallback));

  const created = [];
  for (const payload of payloads) {
    const [result] = await connection.query(
      `INSERT INTO StoreServices
         (store_id, service_name, description, amount, duration, service_for, service_category, image, status, priority)
       VALUES (:store_id, :service_name, :description, :amount, :duration, :service_for, :service_category, :image, :status, 0)`,
      {
        replacements: { store_id: storeId, ...payload },
        type: Sequelize.QueryTypes.INSERT,
      },
    );
    const id = Array.isArray(result) ? result[0] : result;
    created.push(await getService(storeId, id));
  }

  return {
    services: created,
    toast:
      created.length === 1
        ? `${created[0].name} is live`
        : `${created.length} services are live`,
  };
}

/** 6.9: edit a field, or the "Available for booking" switch (6.8). */
export async function updateService(storeId, serviceId, body) {
  const row = await loadService(storeId, serviceId);
  const fields = {};

  if (body?.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) throw Error.BadRequest("Give the service a name");
    fields.service_name = name.slice(0, 120);
  }
  if (body?.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price <= 0) throw Error.BadRequest("Set a valid price");
    fields.amount = Math.round(price);
  }
  if (body?.duration_min !== undefined) fields.duration = sqlDuration(body.duration_min);
  if (body?.gender !== undefined) {
    if (!GENDERS[body.gender]) throw Error.BadRequest("Pick who the service is for");
    fields.service_for = body.gender;
  }
  if (body?.description !== undefined) {
    fields.description = String(body.description).trim().slice(0, 500) || null;
  }
  if (body?.image !== undefined) fields.image = String(body.image).trim() || null;
  if (body?.is_active !== undefined) {
    fields.status = body.is_active ? "active" : "inactive";
  }
  if (!Object.keys(fields).length) return getService(storeId, serviceId);

  const sets = Object.keys(fields).map((key) => `${key} = :${key}`).join(", ");
  await connection.query(
    `UPDATE StoreServices SET ${sets} WHERE id = :id AND store_id = :storeId`,
    { replacements: { ...fields, id: row.id, storeId } },
  );
  return getService(storeId, serviceId);
}

/** 6.10 / 6.12: can this service be removed, and what should we warn about? */
export async function removeCheck(storeId, serviceId) {
  const service = await getService(storeId, serviceId);
  const bookings = await connection.query(
    `SELECT a.id, a.booking_date, sl.\`from\` AS slot_from,
            COALESCE(a.customer_name, u.firstname, 'Customer') AS customer
     FROM appointment_items ai
     INNER JOIN appointments a ON a.id = ai.appointment_id
     LEFT JOIN Slots sl ON sl.id = a.slot_id
     LEFT JOIN User u ON u.id = a.user_id
     WHERE a.store_id = :storeId AND ai.service_id = :serviceId
       AND a.status IN (${LIVE_BOOKING_STATUSES})
       AND DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE)) >= DATE(DATE_ADD(NOW(), INTERVAL 330 MINUTE))
     ORDER BY a.booking_date ASC, sl.\`from\` ASC`,
    { replacements: { storeId, serviceId }, type: SELECT },
  );

  const fmt = (row) => {
    const date = new Date(`${new Date(row.booking_date).toISOString().slice(0, 10)}T${row.slot_from || "00:00:00"}+05:30`);
    const day = date.toLocaleDateString("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "Asia/Kolkata",
    });
    const time = date
      .toLocaleTimeString("en-IN", {
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
        timeZone: "Asia/Kolkata",
      })
      .toUpperCase();
    return { label: `${day} · ${time}`, customer: row.customer, day };
  };

  const upcoming = bookings.map(fmt);
  const last = upcoming[upcoming.length - 1];

  return {
    service,
    can_remove: upcoming.length === 0,
    upcoming_count: upcoming.length,
    upcoming,
    last_booking_label: last ? last.day : null,
    title: upcoming.length
      ? `You can’t remove ${service.name} yet`
      : `Remove ${service.name}?`,
    subtitle: upcoming.length
      ? `${upcoming.length} ${upcoming.length === 1 ? "customer has" : "customers have"} booked it. Remove it after the last booking on ${last.day}.`
      : "No upcoming bookings",
    consequences: [
      { icon: "eye", text: "Customers won’t see or book it any more" },
      { icon: "chart", text: "Past bookings and earnings stay in your reports" },
      { icon: "alert", text: "This can’t be undone. You’d have to add it again" },
    ],
    tip: "Only need a break? Turn it off instead — you can turn it back on anytime.",
  };
}

/** 6.10 / 6.11: remove for good, once nothing is booked. */
export async function removeService(storeId, serviceId) {
  const check = await removeCheck(storeId, serviceId);
  if (!check.can_remove) {
    throw Error.BadRequest(check.subtitle, {
      code: "HAS_UPCOMING_BOOKINGS",
      count: check.upcoming_count,
    });
  }
  await connection.query(
    "DELETE FROM StoreServices WHERE id = :serviceId AND store_id = :storeId",
    { replacements: { serviceId, storeId } },
  );
  return { removed: true, toast: `${check.service.name} removed` };
}
