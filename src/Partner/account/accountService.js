/**
 * 10 More · Profile, Settings & Help.
 *
 * The More tab is the salon's own corner of the app: who they are (10.2),
 * how the app behaves (10.3), how to reach us (10.4), how to leave (10.5)
 * and how customers see them (10.6). Nothing here is destructive on its own -
 * closing an account always goes through support.
 */

import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { inr, durationMinutes } from "../catalog/catalogService.js";
import { istDate } from "../../core/utils/storeOffers.js";
import { loadOffers, getActiveOfferPrices } from "../../core/utils/storeOffers.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** Where "Call us" and "WhatsApp" go (10.4). */
const SUPPORT_PHONE = process.env.SUPPORT_PHONE || "+917538808796";

const FONT_SIZES = ["small", "normal", "large", "larger"];

/** What 10.3 shows beside "Font size". */
const FONT_LABELS = {
  small: "Small",
  normal: "Normal",
  large: "Large",
  larger: "Larger",
};

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const dayLabel = (date) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    { day: "numeric", month: "short", timeZone: "Asia/Kolkata" },
  );

/** "9:00 AM" from a TIME column. */
function timeLabel(value) {
  if (!value) return null;
  const [h, m] = String(value).split(":").map(Number);
  if (!Number.isFinite(h)) return null;
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m || 0).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

async function storeRow(storeId) {
  const [row] = await connection.query(
    `SELECT s.*, pa.area, pa.city, pa.addressLine1, pa.addressLine2
     FROM Store s
     LEFT JOIN PartnerAddress pa
            ON pa.store_id = s.id AND pa.status = 'active'
     WHERE s.id = :storeId
     ORDER BY pa.id DESC LIMIT 1`,
    { replacements: { storeId }, type: SELECT },
  );
  if (!row) throw Error.NotFound("Salon not found");
  return row;
}

const initialsOf = (name) =>
  String(name || "")
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() || "")
    .join("") || "GL";

const partnerCode = (store) =>
  store.partner_code || `GLP-${100000 + Number(store.id)}`;

/** "Live · Synced 1 min ago" under the salon name (10.1). */
function syncedLabel(store) {
  if (store.is_online === false) return "Paused · customers can't book";
  const updated = store.updatedAt || store.updated_at;
  if (!updated) return "Live";
  const minutes = Math.max(
    0,
    Math.round((Date.now() - new Date(updated).getTime()) / 60000),
  );
  if (minutes < 1) return "Live · Synced just now";
  if (minutes === 1) return "Live · Synced 1 min ago";
  if (minutes < 60) return `Live · Synced ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return `Live · Synced ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
}

/** ── 10.1 More menu ─────────────────────────────────────────────────── */

/** "Weekly off: Sun · Next: 24–26 Dec" under Holidays & weekly off. */
async function holidayNote(storeId) {
  const weekly = await connection
    .query(
      "SELECT weekday FROM StoreWeeklyHolidays WHERE store_id = :storeId ORDER BY weekday",
      { replacements: { storeId }, type: SELECT },
    )
    .catch(() => []);
  const upcoming = await connection
    .query(
      `SELECT holiday_date FROM StoreHolidays
       WHERE store_id = :storeId AND holiday_date >= :today
       ORDER BY holiday_date LIMIT 3`,
      { replacements: { storeId, today: istDate() }, type: SELECT },
    )
    .catch(() => []);

  const parts = [];
  if (weekly.length) {
    parts.push(
      `Weekly off: ${weekly
        .map((row) => DAY_NAMES[Number(row.weekday)]?.slice(0, 3))
        .filter(Boolean)
        .join(", ")}`,
    );
  }
  if (upcoming.length) {
    const first = dayLabel(upcoming[0].holiday_date);
    const last = dayLabel(upcoming[upcoming.length - 1].holiday_date);
    parts.push(`Next: ${first === last ? first : `${first}–${last}`}`);
  }
  return parts.join(" · ") || "Set your weekly off and holidays";
}

/** "Premium · Active" under Subscription. */
async function subscriptionNote(storeId) {
  const [row] = await connection
    .query(
      `SELECT p.plan_name, ps.payment_status, ps.is_active
       FROM PartnerSubscriptions ps
       LEFT JOIN PartnerSubscriptionPlans p ON p.plan_id = ps.plan_id
       WHERE ps.salon_id = :storeId
       ORDER BY ps.subscription_id DESC LIMIT 1`,
      { replacements: { storeId }, type: SELECT },
    )
    .catch(() => []);
  // Same reading as 08: paid and live is Active, anything else is still due.
  if (!row || row.payment_status !== "paid") return "Choose a plan";
  const grace = row.is_active === false || row.is_active === 0;
  return `${row.plan_name || "Plan"} · ${grace ? "Grace period" : "Active"}`;
}

export async function getMore(storeId) {
  const store = await storeRow(storeId);
  const [alerts] = await connection
    .query(
      `SELECT COUNT(*) AS unread FROM PartnerNotificationLogs
       WHERE partner_id = :storeId AND (is_read = 0 OR is_read IS NULL)`,
      { replacements: { storeId }, type: SELECT },
    )
    .catch(() => [{ unread: 0 }]);

  const kyc = store.bank_verified
    ? "Verified"
    : store.account_number
      ? "Checking your details"
      : "Add your bank account";

  return {
    header: {
      name: (store.name || "Your salon").trim(),
      initials: initialsOf(store.name),
      is_live: store.is_online !== false,
      status_label: syncedLabel(store),
      partner_id_label: `Partner ID · ${partnerCode(store)}`,
      alerts_count: Number(alerts?.unread || 0),
    },
    groups: [
      {
        rows: [
          {
            key: "profile",
            label: "Salon profile",
            note: "Photos, address, hours",
          },
          {
            key: "see_as_customer",
            label: "See as customer",
            note: "How your salon looks on GloUp",
          },
          {
            key: "booking_history",
            label: "Booking history",
            note: "Past bookings & no-shows",
          },
          {
            key: "close_salon",
            label: "Close salon",
            note: "Close hours or a full day",
          },
          {
            key: "holidays",
            label: "Holidays & weekly off",
            note: await holidayNote(storeId),
          },
        ],
      },
      {
        rows: [
          {
            key: "subscription",
            label: "Subscription",
            note: await subscriptionNote(storeId),
            locked: true,
          },
          { key: "marketing", label: "Marketing & boost" },
          { key: "kyc", label: "KYC & bank", note: kyc, locked: true },
        ],
      },
      {
        rows: [
          {
            key: "settings",
            label: "Settings",
            note: "Open hours, font size, alerts",
          },
          {
            key: "help",
            label: "Help & support",
            note: "Tips, Q&A, call, WhatsApp",
          },
          { key: "tutorials", label: "Tutorial videos" },
          // The flow arrows run More -> Account, so logging out lives here.
          {
            key: "account",
            label: "Account",
            note: "Log out, close account",
          },
        ],
      },
    ],
  };
}

/** ── 10.2 Salon profile ─────────────────────────────────────────────── */

/**
 * Onboarding stores monthly income as a plain number ("450000"), but older
 * rows hold a band someone typed ("3 to 5 Lakhs"). Numbers become money;
 * anything else is shown as it was written.
 */
const incomeLabel = (value) => {
  const text = String(value ?? "").trim();
  if (!text) return "Not shared · Private";
  const amount = Number(text.replace(/[,\s₹]/g, ""));
  return Number.isFinite(amount) && amount > 0
    ? `${inr(amount)} · Private`
    : `${text} · Private`;
};

/** "owner" -> "Sole owner", "employee_operated" -> "Run by employees". */
const ownershipLabel = (value) => {
  const text = String(value ?? "").trim();
  if (!text) return "Not set";
  const known = {
    owner: "Sole owner",
    sole_owner: "Sole owner",
    employee_operated: "Run by employees",
    manager_operated: "Run by a manager",
    partnership: "Partnership",
    family: "Family business",
    chain: "Chain · more than one outlet",
  };
  return (
    known[text.toLowerCase()] ||
    text.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())
  );
};

async function languagesOf(storeId) {
  const rows = await connection
    .query(
      `SELECT l.name FROM StoreLanguages sl
       JOIN Languages l ON l.id = sl.language_id
       WHERE sl.store_id = :storeId`,
      { replacements: { storeId }, type: SELECT },
    )
    .catch(() => []);
  return rows.map((row) => row.name).filter(Boolean);
}

async function amenitiesOf(storeId) {
  const rows = await connection
    .query(
      `SELECT a.name FROM StoreAminities sa
       JOIN Aminities a ON a.id = sa.aminity_id
       WHERE sa.store_id = :storeId`,
      { replacements: { storeId }, type: SELECT },
    )
    .catch(() => []);
  return rows.map((row) => row.name).filter(Boolean);
}

const photoCount = (store) => {
  const images = Array.isArray(store.images)
    ? store.images
    : (() => {
        try {
          return JSON.parse(store.images || "[]");
        } catch {
          return [];
        }
      })();
  return images.filter(Boolean).length;
};

/** Fields the salon may edit from 10.2, and where each one is kept. */
const EDITABLE = {
  ownership: { column: "ownership_type", label: "Ownership & operations" },
  income: { column: "income", label: "Monthly income" },
  capacity: { column: null, label: "Capacity" },
  business_name: { column: "name", label: "Business name" },
  owner_name: { column: "owner_name", label: "Owner name" },
  salon_phone: { column: "salon_phone", label: "Salon phone" },
  owner_phone: { column: "phone", label: "Owner phone" },
  about: { column: "about", label: "About" },
};

export async function getProfile(storeId) {
  const store = await storeRow(storeId);
  const [languages, amenities] = await Promise.all([
    languagesOf(storeId),
    amenitiesOf(storeId),
  ]);

  const area = [store.area, store.city].filter(Boolean).join(", ");
  const chairs = Number(store.chair_count || 0);
  const staff = Number(store.employee_count || 0);

  return {
    title: "Salon profile",
    see_as_customer_label: "See as customer",
    salon: {
      name: (store.name || "Your salon").trim(),
      initials: initialsOf(store.name),
      sub_label: [store.store_type, store.area].filter(Boolean).join(" · "),
      is_live: store.is_online !== false,
      status_label: store.is_online === false ? "Paused" : "Live",
    },
    partner_id: {
      label: "Partner ID",
      value: partnerCode(store),
      copy_label: "Copy",
      note: "Given by GloUp after approval · can't be changed",
    },
    business: {
      title: "Business & team",
      rows: [
        {
          key: "ownership",
          label: "Ownership & operations",
          value: ownershipLabel(store.ownership_type),
        },
        {
          key: "income",
          label: "Monthly income",
          value: incomeLabel(store.income),
        },
        {
          key: "languages",
          label: "Languages known",
          value: languages.join(", ") || "Not set",
          editable: false,
        },
        {
          key: "capacity",
          label: "Capacity",
          value:
            chairs || staff
              ? `${chairs} chairs · ${staff} employees`
              : "Not set",
        },
      ],
    },
    fields: [
      { key: "business_name", label: "Business name", value: store.name || "" },
      { key: "owner_name", label: "Owner name", value: store.owner_name || "" },
      {
        key: "address",
        label: "Address & map",
        value: [store.addressLine1, area].filter(Boolean).join(", "),
        editable: false,
      },
      {
        key: "salon_phone",
        label: "Salon phone",
        value: store.salon_phone || "",
      },
      { key: "owner_phone", label: "Owner phone", value: store.phone || "" },
      {
        key: "type",
        label: "Type",
        value: store.store_type || "",
        editable: false,
      },
      { key: "about", label: "About", value: store.about || "" },
      {
        key: "amenities",
        label: "Amenities",
        value: amenities.join(" · ") || "Not set",
        editable: false,
      },
      {
        key: "images",
        label: "Business images",
        value: `${photoCount(store)} photos`,
        editable: false,
      },
    ],
  };
}

/** One field at a time, the way 10.2's pencils work. */
export async function updateProfile(storeId, body = {}) {
  const field = EDITABLE[String(body.field || "")];
  if (!field) throw Error.BadRequest("That field can't be edited here");

  if (field.column === null) {
    // Capacity is two numbers behind one row.
    const chairs = Number(body.chairs);
    const staff = Number(body.employees);
    if (!Number.isFinite(chairs) || !Number.isFinite(staff)) {
      throw Error.BadRequest("Chairs and employees are both needed");
    }
    await connection.query(
      "UPDATE Store SET chair_count = :chairs, employee_count = :staff WHERE id = :storeId",
      { replacements: { chairs, staff, storeId } },
    );
    return { ok: true, message: "Capacity updated" };
  }

  const value = String(body.value ?? "").trim();
  if (!value) throw Error.BadRequest(`${field.label} can't be empty`);

  await connection.query(
    `UPDATE Store SET \`${field.column}\` = :value WHERE id = :storeId`,
    { replacements: { value: value.slice(0, 255), storeId } },
  );
  return { ok: true, message: `${field.label} updated` };
}

/** ── 10.3 Settings ──────────────────────────────────────────────────── */

export async function getSettings(storeId) {
  const store = await storeRow(storeId);
  return {
    title: "Settings",
    hours: {
      title: "Open & close automatically",
      note: "Your salon shows as open on the GloUp app only in these hours",
      enabled: store.auto_hours !== 0 && store.auto_hours !== false,
      opens_at: timeLabel(store.opening_time) || "9:00 AM",
      closes_at: timeLabel(store.closing_time) || "8:00 PM",
      opens_label: "Opens at",
      closes_label: "Closes at",
      warning:
        "Hours with bookings can't be closed. For help, contact GloUp customer care.",
    },
    font: (() => {
      const value = FONT_SIZES.includes(store.font_size)
        ? store.font_size
        : "normal";
      return {
        title: "Font size",
        value,
        options: FONT_SIZES,
        // This used to read "Large" whatever was chosen.
        value_label: FONT_LABELS[value],
        preview: { title: "Priya R · 10:30 AM", subtitle: "Haircut + Hair spa" },
      };
    })(),
    toggles: [
      {
        key: "booking_sound",
        label: "New booking sound",
        value: store.booking_sound !== 0 && store.booking_sound !== false,
      },
      {
        key: "whatsapp_alerts",
        label: "WhatsApp alerts",
        value: store.whatsapp_alerts !== 0 && store.whatsapp_alerts !== false,
      },
      {
        key: "daily_summary",
        label: "Daily summary at 9 PM",
        value: store.daily_summary !== 0 && store.daily_summary !== false,
      },
    ],
  };
}

const TOGGLE_COLUMNS = {
  auto_hours: "auto_hours",
  booking_sound: "booking_sound",
  whatsapp_alerts: "whatsapp_alerts",
  daily_summary: "daily_summary",
};

/** Accepts one toggle, the font size, or new opening hours. */
export async function updateSettings(storeId, body = {}) {
  const sets = [];
  const replacements = { storeId };

  for (const [key, column] of Object.entries(TOGGLE_COLUMNS)) {
    if (body[key] === undefined) continue;
    sets.push(`\`${column}\` = :${key}`);
    replacements[key] = body[key] === true || body[key] === "true" ? 1 : 0;
  }

  if (body.font_size !== undefined) {
    if (!FONT_SIZES.includes(body.font_size)) {
      throw Error.BadRequest("That font size is not available");
    }
    sets.push("`font_size` = :font_size");
    replacements.font_size = body.font_size;
  }

  for (const [key, column] of [
    ["opens_at", "opening_time"],
    ["closes_at", "closing_time"],
  ]) {
    if (body[key] === undefined) continue;
    const value = String(body[key]).trim();
    if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(value)) {
      throw Error.BadRequest("Give the time as HH:MM");
    }
    sets.push(`\`${column}\` = :${key}`);
    replacements[key] = value.length === 5 ? `${value}:00` : value;
  }

  if (!sets.length) throw Error.BadRequest("Nothing to change");

  await connection.query(
    `UPDATE Store SET ${sets.join(", ")} WHERE id = :storeId`,
    { replacements },
  );
  return getSettings(storeId);
}

/** ── 10.4 Help & support ────────────────────────────────────────────── */

export async function getHelp(storeId) {
  const store = await storeRow(storeId);
  return {
    title: "Help & support",
    subtitle: "We usually reply within 2 hours",
    partner_id: {
      label: "Your Partner ID",
      value: partnerCode(store),
      copy_label: "Copy",
      note: "Tell us this ID when you call or WhatsApp — we find your salon faster.",
    },
    call: { label: "Call us", phone: SUPPORT_PHONE },
    whatsapp: {
      label: "WhatsApp",
      url: `https://wa.me/${SUPPORT_PHONE.replace(/[^0-9]/g, "")}`,
    },
    chat: { label: "In-app chat", badge: "Coming soon", available: false },
    tips_title: "Quick tips",
    tips: [
      { key: "flash", label: "Fill quiet hours with a flash offer" },
      { key: "reviews", label: "Reply to every review" },
    ],
    faqs: [
      {
        q: "When will I get my money?",
        a: "Money for a day's completed bookings reaches your bank the next day. You can see every payout under Insights · Payouts.",
      },
      {
        q: "Customer forgot the OTP — what now?",
        a: "Ask them to open the booking in the GloUp app; the OTP is on the booking. If they still can't find it, call us and we'll check them in.",
      },
      {
        q: "What does a cancellation cost?",
        a: "Cancelling a confirmed booking yourself costs ₹200, taken from your next payout. A customer cancelling more than 2 hours ahead costs you nothing.",
      },
      {
        q: "How do refunds work?",
        a: "We refund the customer to the way they paid, usually in 3-5 working days. Your payout shows the fee on the day it happens.",
      },
    ],
    links: [
      { label: "Terms & conditions", url: "https://gloup.in/terms" },
      { label: "Privacy policy", url: "https://gloup.in/privacy" },
    ],
  };
}

/** ── 10.5 Account: log out, close account ───────────────────────────── */

export async function getAccount(storeId) {
  const store = await storeRow(storeId);
  return {
    title: "Account",
    rows: [
      {
        key: "logout",
        label: "Log out",
        note: "You can log in again with OTP",
      },
      {
        key: "close",
        label: "Close salon account",
        note: "Done only by GloUp support",
        tone: "danger",
      },
    ],
    close_dialog: {
      title: `Want to close ${(store.name || "your salon").trim()}?`,
      body: "Accounts are closed only by GloUp support, so nothing is closed by mistake. We'll help finish bookings and settle payouts and your deposit.",
      keep_label: "Keep my salon",
      contact_label: "Contact support",
      whatsapp_url: `https://wa.me/${SUPPORT_PHONE.replace(/[^0-9]/g, "")}`,
      phone: SUPPORT_PHONE,
    },
  };
}

/**
 * Hands the salon to support instead of closing anything. Asking twice does
 * not pile up: an open request is reused.
 */
export async function requestAccountClose(storeId, body = {}) {
  const [open] = await connection.query(
    "SELECT id FROM StoreSupportRequests WHERE store_id = :storeId AND kind = 'close_account' AND status = 'open' LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  if (!open) {
    await connection.query(
      `INSERT INTO StoreSupportRequests (store_id, kind, message)
       VALUES (:storeId, 'close_account', :message)`,
      {
        replacements: {
          storeId,
          message: String(body.message || "").slice(0, 500) || null,
        },
      },
    );
  }
  return {
    ok: true,
    message: "Support has your request. We'll call you to finish up.",
    phone: SUPPORT_PHONE,
  };
}

/** ── 10.6 See as customer ───────────────────────────────────────────── */

/** "50% off Fruit facial" from a live offer. */
function offerStrip(offer, serviceName) {
  if (!offer) return null;
  const value = Number(offer.discount_value);
  const title =
    offer.discount_type === "percent"
      ? `${value}% off ${serviceName || "services"}`
      : `${inr(value)} off ${serviceName || "services"}`;
  const until =
    offer.mode === "flash" && offer.quiet_to
      ? `Today till ${timeLabel(offer.quiet_to)}`
      : `Till ${dayLabel(offer.ends_on)}`;
  return { title, note: `${until} · on GloUp only` };
}

export async function seeAsCustomer(storeId) {
  const store = await storeRow(storeId);
  const [languages, amenities] = await Promise.all([
    languagesOf(storeId),
    amenitiesOf(storeId),
  ]);

  const [rating] = await connection
    .query(
      `SELECT ROUND(COALESCE(AVG(rating), 0), 1) AS avg_rating,
              COUNT(*) AS review_count
       FROM Reviews WHERE store_id = :storeId AND status = 'active'`,
      { replacements: { storeId }, type: SELECT },
    )
    .catch(() => [{ avg_rating: 0, review_count: 0 }]);

  const services = await connection.query(
    `SELECT ss.id, ss.service_name AS name, ss.amount, ss.duration
     FROM StoreServices ss
     WHERE ss.store_id = :storeId
     ORDER BY ss.id DESC`,
    { replacements: { storeId }, type: SELECT },
  );
  const offerPrices = await getActiveOfferPrices([storeId]);
  const [offer] = await loadOffers([storeId], { ignoreWindow: true });

  const shown = services.slice(0, 3).map((row) => {
    const offerAmount = offerPrices.get(Number(row.id));
    return {
      service_id: Number(row.id),
      name: row.name,
      price_label: inr(offerAmount ?? row.amount),
      was_label: offerAmount ? inr(row.amount) : null,
      duration_label: `${durationMinutes(row.duration)} min`,
      book_label: "Book",
    };
  });

  const offerService = offer
    ? services.find((row) => offerPrices.has(Number(row.id)))?.name
    : null;

  return {
    title: "See as customer",
    subtitle: "Your page in the GloUp app",
    banner:
      "Preview only. Customers don't see this banner, and booking is switched off here.",
    photos: photoCount(store),
    photo_label: `1 / ${Math.max(photoCount(store), 1)}`,
    name: (store.name || "Your salon").trim(),
    audience: store.store_type || null,
    rating: Number(rating?.avg_rating || 0),
    rating_label: `${Number(rating?.avg_rating || 0).toFixed(1)}`,
    reviews_label: `(${Number(rating?.review_count || 0)} reviews)`,
    area: store.area || store.city || "",
    open_label: store.is_online === false ? "Closed now" : "Open now",
    is_open: store.is_online !== false,
    closes_label: timeLabel(store.closing_time)
      ? `Closes ${timeLabel(store.closing_time)}`
      : null,
    languages_label: languages.length
      ? `Speaks ${languages.join(", ")}`
      : null,
    amenities,
    offer: offerStrip(offer, offerService),
    services_title: `Services · ${services.length}`,
    see_all_label: "See all",
    services: shown,
    share_label: "Share link",
    edit_label: "Edit profile",
  };
}
