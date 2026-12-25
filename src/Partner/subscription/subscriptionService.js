import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { inr } from "../catalog/catalogService.js";
import { istDate } from "../../core/utils/storeOffers.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** Plan prices in this backend include GST; the screens split it out. */
const GST_RATE = 0.18;

/** Razorpay keeps retrying a failed mandate for this long (8.5). */
export const GRACE_DAYS = 7;

export const exGst = (inclusive) =>
  Math.round(Number(inclusive || 0) / (1 + GST_RATE));

export const gstOn = (inclusive) =>
  Math.round(Number(inclusive || 0)) - exGst(inclusive);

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
  );

async function plans() {
  return connection.query(
    `SELECT * FROM PartnerSubscriptionPlans
     WHERE status IS NULL OR status = 'active'
     ORDER BY sort_order ASC, discount_price ASC`,
    { type: SELECT },
  ).catch(() =>
    connection.query(
      "SELECT * FROM PartnerSubscriptionPlans ORDER BY discount_price ASC",
      { type: SELECT },
    ),
  );
}

async function currentSubscription(storeId) {
  const [row] = await connection.query(
    `SELECT s.*, p.plan_name, p.discount_price, p.duration_months
     FROM PartnerSubscriptions s
     LEFT JOIN PartnerSubscriptionPlans p ON p.plan_id = s.plan_id
     WHERE s.salon_id = :storeId
     ORDER BY s.subscription_id DESC LIMIT 1`,
    { replacements: { storeId }, type: SELECT },
  );
  return row || null;
}

export async function depositState(storeId) {
  const [store] = await connection.query(
    "SELECT security_deposit FROM Store WHERE id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  const [row] = await connection.query(
    "SELECT * FROM StoreSecurityDeposits WHERE store_id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  const amount = Number(row?.amount ?? store?.security_deposit ?? 2000);
  const status = row?.status || "due";
  return {
    amount,
    amount_label: inr(amount),
    status,
    status_label: status === "paid" ? "Paid" : status === "refunded" ? "Refunded" : "Due",
    is_paid: status === "paid",
    label: "Security deposit",
    sub_label: `${inr(amount)} · held safely · refundable`,
  };
}

const featureList = (plan) => {
  let features = plan?.features;
  if (typeof features === "string") {
    try {
      features = JSON.parse(features);
    } catch {
      features = [];
    }
  }
  if (!Array.isArray(features)) features = [];
  return features
    .map((f) =>
      typeof f === "string"
        ? { text: f, included: true }
        : { text: f?.text || f?.label || "", included: f?.included !== false },
    )
    .filter((f) => f.text);
};

/** 8.1 Compare plans. */
export async function getPlans(storeId) {
  const rows = await plans();
  const current = await currentSubscription(storeId);
  const top = rows.reduce(
    (best, p) =>
      Number(p.discount_price || 0) > Number(best?.discount_price || 0) ? p : best,
    rows[0],
  );

  return {
    title: "Choose a plan",
    subtitle: "Pick what suits your salon",
    plans: rows.map((plan) => {
      const inclusive = Number(plan.discount_price || 0);
      const base = exGst(inclusive);
      return {
        plan_id: plan.plan_id,
        name: plan.plan_name,
        // The card shows the price without GST; 8.2 adds it back.
        price: base,
        price_label: inclusive > 0 ? inr(base) : "₹ TBD",
        price_suffix: "/mo",
        // Starter's price is still an open decision (note 8.1).
        price_is_set: inclusive > 0,
        recommended: rows.length > 1 && plan.plan_id === top?.plan_id,
        is_current:
          current?.plan_id === plan.plan_id && current?.payment_status === "paid",
        features: featureList(plan),
        booking_limit: plan.booking_limit ?? null,
        is_unlimited: Boolean(plan.is_unlimited),
      };
    }),
    cta_prefix: "Continue with",
  };
}

/** 8.2 Confirm & pay: what today's payment is made of. */
export async function getQuote(storeId, query = {}) {
  const planId = Number(query.plan_id);
  if (!planId) throw Error.BadRequest("Pick a plan first");
  const [plan] = await connection.query(
    "SELECT * FROM PartnerSubscriptionPlans WHERE plan_id = :planId LIMIT 1",
    { replacements: { planId }, type: SELECT },
  );
  if (!plan) throw Error.BadRequest("That plan is not available");

  const inclusive = Math.round(Number(plan.discount_price || 0));
  if (inclusive <= 0) {
    throw Error.BadRequest(`${plan.plan_name} has no price set yet`);
  }
  const base = exGst(inclusive);
  const gst = gstOn(inclusive);
  const deposit = await depositState(storeId);
  const payToday = inclusive + (deposit.is_paid ? 0 : deposit.amount);
  const renewsOn = addDays(istDate(), 30);

  return {
    title: "Confirm & pay",
    subtitle: `${plan.plan_name} plan`,
    plan_id: plan.plan_id,
    rows: [
      { label: `${plan.plan_name} plan (first month)`, value_label: inr(base) },
      ...(deposit.is_paid
        ? []
        : [
            {
              label: "Security deposit (refundable)",
              value_label: inr(deposit.amount),
            },
          ]),
      { label: "GST 18% on plan", value_label: inr(gst) },
    ],
    total_label: "Pay today",
    total_value_label: inr(payToday),
    total: payToday,
    include_deposit: !deposit.is_paid,
    autopay_note:
      `From ${dayLabel(renewsOn)}, ${inr(inclusive)} is auto-debited monthly. ` +
      "We remind you on WhatsApp 3 days before. " +
      "Deposit is ₹1,000–3,000 based on salon size.",
    methods_title: "Set up autopay with",
    methods: [
      {
        key: "upi",
        title: "UPI AutoPay",
        subtitle: "GPay, PhonePe, Paytm",
        icon: "zap",
      },
      {
        key: "emandate",
        title: "Bank e-mandate",
        subtitle: "Netbanking / debit card",
        icon: "bank",
      },
    ],
    cta: `Pay ${inr(payToday)} & start`,
    // The app opens Razorpay checkout with this key; the secret stays here.
    razorpay_key: process.env.RZ_PAY_ID || null,
  };
}

/** 8.3 Confirming payment… */
export async function getPaymentStatus(storeId, query = {}) {
  const orderId = String(query.order_id || "").trim();
  const [row] = orderId
    ? await connection.query(
        `SELECT amount_paid, payment_status, razorpay_order_id, razorpay_payment_id
         FROM PartnerSubscriptions
         WHERE salon_id = :storeId AND razorpay_order_id = :orderId LIMIT 1`,
        { replacements: { storeId, orderId }, type: SELECT },
      )
    : [await currentSubscription(storeId)];

  const status = row?.payment_status || "pending";
  const ref = row?.razorpay_payment_id || row?.razorpay_order_id || orderId;
  return {
    status,
    is_pending: status === "pending",
    title:
      status === "paid"
        ? "Payment received"
        : status === "failed"
          ? "Payment failed"
          : "Confirming payment…",
    body:
      status === "paid"
        ? "Your plan is active."
        : status === "failed"
          ? "No money was taken. You can try again."
          : "This can take up to 2 minutes. Don’t pay again — we’ll tell you on WhatsApp once it’s done.",
    amount_label: inr(row?.amount_paid || 0),
    ref_label: ref ? `${String(ref).slice(0, 8)}…${String(ref).slice(-3)}` : "—",
    status_label:
      status === "paid"
        ? "Paid"
        : status === "failed"
          ? "Failed"
          : "Payment confirming",
  };
}

/** 8.4 Subscription · Active, and 8.5 when a debit has failed. */
export async function getSubscription(storeId) {
  const sub = await currentSubscription(storeId);
  const deposit = await depositState(storeId);
  const [store] = await connection.query(
    "SELECT partner_code FROM Store WHERE id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  const partnerCode = store?.partner_code || `GLP-${100000 + Number(storeId)}`;

  if (!sub || sub.payment_status !== "paid") {
    return {
      status: "none",
      status_label: "No plan",
      partner_code: partnerCode,
      deposit,
      title: "Subscription",
      empty_body: "Pick a plan to list your salon and take bookings.",
      cta: "Choose a plan",
    };
  }

  const payments = await connection.query(
    `SELECT amount, created_at, status FROM PartnerSubscriptionsPayments
     WHERE salon_id = :storeId ORDER BY created_at DESC LIMIT 12`,
    { replacements: { storeId }, type: SELECT },
  ).catch(() => []);

  const inclusive = Math.round(Number(sub.discount_price || sub.amount_paid || 0));
  const paid = payments
    .filter((p) => String(p.status || "").toLowerCase() !== "failed")
    .reduce((sum, p) => sum + Number(p.amount || 0), Number(sub.amount_paid || 0));
  const renewsOn = sub.end_date ? istDate(new Date(sub.end_date)) : addDays(istDate(), 30);
  const grace = sub.is_active === false || sub.payment_status === "failed";
  const graceEnds = addDays(renewsOn, GRACE_DAYS);
  const daysLeft = Math.max(daysBetween(istDate(), graceEnds), 0);

  return {
    status: grace ? "grace" : "active",
    status_label: grace ? "Grace period" : "Active",
    title: "Subscription",
    partner_code: partnerCode,
    plan_name: `${sub.plan_name || "Plan"} plan`,
    plan_sub_label: `Renews ${dayLabel(renewsOn)} · ${inr(inclusive)} auto-debit (UPI AutoPay)`,
    details_title: "Subscription details",
    details: [
      { label: "Total", value_label: inr(paid + inclusive) },
      { label: "Paid", value_label: inr(paid), tone: "success" },
      { label: "Due", value_label: inr(inclusive), tone: "pending" },
    ],
    deposit,
    invoices_title: "Invoices",
    invoices: payments.map((p) => ({
      label: new Date(p.created_at).toLocaleDateString("en-IN", {
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      }),
      amount_label: inr(p.amount),
    })),
    change_plan_label: "Change plan",
    cancel_label: "Cancel plan? Contact GloUp customer care",
    grace: grace
      ? {
          title: `Auto-debit failed · ${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`,
          body: `Pay ${inr(inclusive)} by ${dayLabel(graceEnds)} or your salon is hidden from customers.`,
          reason: "Low balance in the linked account",
          tried_label: `${dayLabel(renewsOn)}, ${dayLabel(addDays(renewsOn, 1))}`,
          amount: inclusive,
          cta: `Pay ${inr(inclusive)} now`,
          change_method_label: "Change payment method",
          footer: "Your bookings and payouts continue during grace period.",
        }
      : null,
  };
}

/** The 8.5 banner, for every tab that wants to show it. */
export async function graceBanner(storeId) {
  const state = await getSubscription(storeId);
  return state.status === "grace" ? state.grace : null;
}
