/**
 * Pure pricing resolution helper with no database or Redis imports so unit
 * tests and formatters can evaluate dynamic tier / category discounts offline.
 */
export function resolveDiscountedAmount(service, bookingCount, categoryDiscountPercent) {
  const resolved = resolveWithoutOffer(service, bookingCount, categoryDiscountPercent);

  // A live partner offer (06B) never raises a price: the lowest one wins.
  const offer = Number(service?.offer_amount);
  if (Number.isFinite(offer) && offer > 0) {
    const best = resolved ?? Number(service?.amount);
    return Number.isFinite(best) && best > 0 ? Math.min(best, offer) : offer;
  }
  return resolved;
}

function resolveWithoutOffer(service, bookingCount, categoryDiscountPercent) {
  if (categoryDiscountPercent != null && categoryDiscountPercent > 0) {
    const base = Number(service?.amount) || 0;
    return Number((base * (1 - categoryDiscountPercent / 100)).toFixed(2));
  }

  let tiers = service?.tier_discounts;
  if (typeof tiers === "string") {
    try {
      tiers = JSON.parse(tiers);
    } catch {
      tiers = null;
    }
  }
  if (!Array.isArray(tiers)) tiers = [];

  if (bookingCount != null && bookingCount >= 0 && bookingCount < tiers.length) {
    const tierValue = Number(tiers[bookingCount]);
    if (!Number.isNaN(tierValue) && tierValue > 0) {
      return tierValue;
    }
  }

  return service?.discounted_amount ?? null;
}
