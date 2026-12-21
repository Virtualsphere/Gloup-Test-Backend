import { resolveDiscountedAmount } from "./resolveDiscountedAmount.js";

/**
 * Escapes LIKE wildcards (`!`, `%`, `_`) using `!` as the escape character
 * so user input like `%%%` matches only literal `%` characters when queried with
 * `LIKE ... ESCAPE '!'`.
 */
export function escapeLikePattern(term) {
  if (term == null) return "";
  return String(term).replace(/[!%_]/g, "!$&");
}

const KNOWN_CITY_NAMES = [
  "ahmedabad",
  "bangalore",
  "bengaluru",
  "bhopal",
  "chandigarh",
  "chennai",
  "coimbatore",
  "delhi",
  "gurgaon",
  "gurugram",
  "hyderabad",
  "indore",
  "jaipur",
  "kochi",
  "kolkata",
  "lucknow",
  "madurai",
  "mumbai",
  "nagpur",
  "nashik",
  "noida",
  "patna",
  "pune",
  "raipur",
  "rajkot",
  "surat",
  "thane",
  "vadodara",
  "varanasi",
  "vijayawada",
  "visakhapatnam",
];

function normalizeCityName(raw) {
  if (!raw) return "";
  const lower = String(raw).trim().toLowerCase();
  if (lower === "bangalore") return "bengaluru";
  return lower;
}

/**
 * Infers any explicit city restrictions on a coupon from:
 * 1. Explicit `city` / `cities` fields on the coupon record (if present),
 * 2. Phrases like "bookings in <City>" / "valid in <City>" / "only in <City>" in description,
 * 3. Known city prefixes on the coupon code (e.g. `INDORE50`).
 * Returns normalized city names, or `[]` when the coupon is global.
 */
export function extractCouponCityScope(coupon) {
  if (!coupon || typeof coupon !== "object") return [];

  const found = new Set();

  if (typeof coupon.city === "string" && coupon.city.trim()) {
    for (const part of coupon.city.split(",")) {
      const normalized = normalizeCityName(part);
      if (normalized) found.add(normalized);
    }
  }
  if (Array.isArray(coupon.cities)) {
    for (const part of coupon.cities) {
      const normalized = normalizeCityName(part);
      if (normalized) found.add(normalized);
    }
  }

  const desc = typeof coupon.description === "string" ? coupon.description : "";
  if (desc) {
    const phraseMatch = desc.match(
      /\b(?:bookings?|valid|available|applicable|only)\s+in\s+([a-zA-Z\s]{3,30})/gi
    );
    if (phraseMatch) {
      for (const phrase of phraseMatch) {
        const lowerPhrase = phrase.toLowerCase();
        for (const city of KNOWN_CITY_NAMES) {
          if (new RegExp(`\\b${city}\\b`, "i").test(lowerPhrase)) {
            found.add(normalizeCityName(city));
          }
        }
      }
    }
  }

  const code = typeof coupon.code === "string" ? coupon.code.trim().toLowerCase() : "";
  if (code) {
    for (const city of KNOWN_CITY_NAMES) {
      if (code.startsWith(city) && (code.length === city.length || /^\d/.test(code.slice(city.length)))) {
        found.add(normalizeCityName(city));
      }
    }
  }

  return [...found];
}

/** The coupon's service_category_ids as numbers ([] = not limited). */
export function couponServiceCategoryIds(coupon) {
  let raw = coupon?.service_category_ids;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch (_) {
      raw = null;
    }
  }
  return Array.isArray(raw) ? raw.map(Number).filter((n) => Number.isFinite(n)) : [];
}

/**
 * Checks whether a coupon is active at `now` and applicable to `storeCity` / `storeId`.
 */
export function isCouponValidForContext(
  coupon,
  { now = new Date(), storeCity = null, storeId = null, serviceCategoryIds = null } = {}
) {
  if (!coupon || typeof coupon !== "object") return false;
  if (coupon.status && String(coupon.status).toLowerCase() !== "active") {
    return false;
  }

  const ts = now instanceof Date ? now : new Date(now);
  if (coupon.start_date) {
    const start = new Date(coupon.start_date);
    if (!Number.isNaN(start.getTime()) && start > ts) return false;
  }
  if (coupon.end_date) {
    const end = new Date(coupon.end_date);
    if (!Number.isNaN(end.getTime()) && end < ts) return false;
  }

  if (storeId != null && coupon.store_id != null) {
    if (Number(coupon.store_id) !== Number(storeId)) return false;
  }
  if (storeId != null && Array.isArray(coupon.store_ids) && coupon.store_ids.length > 0) {
    if (!coupon.store_ids.map(Number).includes(Number(storeId))) return false;
  }

  // A coupon limited to some service categories needs one of them in the booking.
  // When the caller doesn't know the services (null), it is not filtered.
  const limitedTo = couponServiceCategoryIds(coupon);
  if (limitedTo.length > 0 && Array.isArray(serviceCategoryIds)) {
    const wanted = new Set(limitedTo);
    if (!serviceCategoryIds.some((id) => wanted.has(Number(id)))) return false;
  }

  const scopedCities = extractCouponCityScope(coupon);
  if (scopedCities.length > 0 && storeCity && String(storeCity).trim()) {
    const targetCity = normalizeCityName(storeCity);
    if (!scopedCities.includes(targetCity)) {
      return false;
    }
  }

  return true;
}

/**
 * Deduplicates category items by case-insensitive trimmed label/name while
 * preserving first-seen order and preferring entries that have an imageUrl.
 */
export function deduplicateCategoriesByName(categories = []) {
  if (!Array.isArray(categories)) return [];
  const byKey = new Map();
  const order = [];

  for (const item of categories) {
    if (!item || typeof item !== "object") continue;
    const rawName = (item.label ?? item.name ?? "").toString().trim();
    if (!rawName) continue;
    const key = rawName.toLowerCase().replace(/\s+/g, " ");
    if (!byKey.has(key)) {
      byKey.set(key, item);
      order.push(key);
    } else {
      const existing = byKey.get(key);
      const existingHasImg = Boolean(existing.imageUrl || existing.image);
      const nextHasImg = Boolean(item.imageUrl || item.image);
      if (!existingHasImg && nextHasImg) {
        byKey.set(key, item);
      }
    }
  }

  return order.map((key) => byKey.get(key));
}

/**
 * Applies `resolveDiscountedAmount` across a list of service rows so search,
 * listing, and detail endpoints compute identical effective prices.
 */
export function applyServicePricing(rows = [], bookingCount = null, categoryDiscounts = null) {
  if (!Array.isArray(rows)) return [];
  const map = categoryDiscounts instanceof Map ? categoryDiscounts : null;
  return rows.map((row) => {
    const catPercent = map ? map.get(row.service_category) : undefined;
    const resolved = resolveDiscountedAmount(row, bookingCount, catPercent);
    return {
      ...row,
      discounted_amount: resolved ?? row.discounted_amount,
    };
  });
}
