/**
 * Release switches. Read at request time so a flag flips with an env change + restart,
 * without a new app build.
 *
 * PARTNER_V2_READY  false until the new partner app ships. While false the user app hides the
 *                   features the current partner app cannot honour: the Service PIN (no PIN check
 *                   in the partner app), the reschedule fee/limit text (not enforced or announced
 *                   to the salon) and the "salon cancelled -> refund + credit" promise.
 */
const on = (name) => String(process.env[name] ?? "").trim().toLowerCase() === "true";

export const partnerV2Ready = () => on("PARTNER_V2_READY");

export const publicFeatures = () => ({ partnerV2Ready: partnerV2Ready() });
