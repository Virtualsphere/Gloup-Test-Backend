import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { sendBookingCancelledNotifications } from "../../core/utils/bookingNotifications.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/** Flat fee taken off the salon's security deposit for every salon cancel (05.1). */
export const SALON_CANCEL_FEE = 200;

/** Minutes after the start time before a no-show can be marked (05.5). */
export const NO_SHOW_GRACE_MIN = 15;

export const SALON_CANCEL_REASONS = {
  customer_asked: "Customer asked",
  service_unavailable: "Service not available",
  other: "Other",
};

/**
 * What the customer app actually does today when a customer cancels:
 * `initiaterefund` refunds in full more than 2 hours before the appointment,
 * and cancels without a refund after that. The partner app shows this table,
 * so it has to stay in step with that rule - change both together.
 */
export const CUSTOMER_REFUND_POLICY = {
  free_cancel_hours: 2,
  columns: ["Cancel time", "Refund", "Salon keeps"],
  rows: [
    { when: "> 2 hrs before", refund: "100%", salon_keeps: "0%", highlight: true },
    { when: "< 2 hrs", refund: "None", salon_keeps: "—" },
  ],
  // Open decision (05.4): how the amount kept on a late cancel is split between
  // the salon and GloUp. Until that is settled a cancelled booking pays the
  // salon nothing, so there is no footnote to show the partner.
  note: null,
};

export const inr = (amount) =>
  `₹${Math.round(Number(amount) || 0).toLocaleString("en-IN")}`;

const time12 = (date) =>
  new Date(date)
    .toLocaleTimeString("en-IN", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: "Asia/Kolkata",
    })
    .toUpperCase();

/** "7 hrs before" / "35 min before" / "after the start time". */
const beforeLabel = (startAt, at) => {
  const mins = Math.round((new Date(startAt) - new Date(at)) / 60000);
  if (mins <= 0) return "after the start time";
  if (mins < 60) return `${mins} min before`;
  const hrs = Math.round(mins / 60);
  return `${hrs} ${hrs === 1 ? "hr" : "hrs"} before`;
};

const ordinal = (n) =>
  n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;

/** The refund request that cancelled this booking, if there is one. */
async function latestRefundRequest(bookingId) {
  const [row] = await connection.query(
    `SELECT id, reason, status, is_wallet, created_at
     FROM refund_requests WHERE appointment_id = :bookingId
     ORDER BY id DESC LIMIT 1`,
    { replacements: { bookingId }, type: SELECT },
  );
  return row || null;
}

const isSalonCancel = (refundRow) => /^Salon/i.test(refundRow?.reason || "");

/** Start of the current payout week (Monday, IST) - matches the payouts card. */
function weekStartIst() {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  const day = ist.getUTCDay();
  const monday = new Date(ist);
  monday.setUTCDate(ist.getUTCDate() - ((day + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

/**
 * Deposit and the fees already run up this payout week. Fees are not taken out
 * of the stored deposit; they come off the upcoming payout, which is what the
 * payouts card shows - so both screens count the same cancels.
 */
export async function depositState(storeId) {
  const [store] = await connection.query(
    "SELECT security_deposit FROM Store WHERE id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  const [row] = await connection.query(
    `SELECT COUNT(*) AS salon_cancels
     FROM refund_requests rr
     INNER JOIN appointments a ON a.id = rr.appointment_id
     WHERE a.store_id = :storeId
       AND DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE)) >= :weekStart
       AND rr.reason LIKE 'Salon%'`,
    { replacements: { storeId, weekStart: weekStartIst() }, type: SELECT },
  );
  const total = Number(store?.security_deposit ?? 2000);
  const used = Number(row?.salon_cancels || 0) * SALON_CANCEL_FEE;
  return {
    total,
    used,
    left: Math.max(total - used, 0),
    total_label: inr(total),
    left_label: inr(Math.max(total - used, 0)),
  };
}

async function loadBooking(storeId, bookingId) {
  const [row] = await connection.query(
    `SELECT a.id, a.user_id, a.store_id, a.status, a.amount, a.booking_date,
            a.no_show_at, a.created_at, a.updated_at, a.customer_name,
            sl.\`from\` AS slot_from, u.firstname,
            (SELECT GROUP_CONCAT(COALESCE(ss.service_name, cb.combo) SEPARATOR ' + ')
               FROM appointment_items ai
               LEFT JOIN StoreServices ss ON ss.id = ai.service_id
               LEFT JOIN Combo cb ON cb.id = ai.combo_id
              WHERE ai.appointment_id = a.id) AS services
     FROM appointments a
     LEFT JOIN Slots sl ON sl.id = a.slot_id
     LEFT JOIN User u ON u.id = a.user_id
     WHERE a.id = :bookingId AND a.store_id = :storeId LIMIT 1`,
    { replacements: { bookingId, storeId }, type: SELECT },
  );
  if (!row) throw Error.NotFound("Booking not found");
  return row;
}

/** 5.1 / 5.2: what the partner is told before they confirm. */
export async function getCancelPreview(storeId, bookingId) {
  const row = await loadBooking(storeId, bookingId);
  if (!["booked", "confirmed"].includes(row.status)) {
    throw Error.BadRequest("This booking can no longer be cancelled");
  }
  const deposit = await depositState(storeId);
  const amount = Number(row.amount || 0);
  return {
    booking_id: row.id,
    paid_online: amount,
    paid_online_label: inr(amount),
    refund_amount: amount,
    refund_label: `${inr(amount)} (100%)`,
    fee: SALON_CANCEL_FEE,
    fee_label: `− ${inr(SALON_CANCEL_FEE)}`,
    deposit_total: deposit.total,
    deposit_total_label: deposit.total_label,
    deposit_left_after: Math.max(deposit.left - SALON_CANCEL_FEE, 0),
    deposit_left_after_label: inr(Math.max(deposit.left - SALON_CANCEL_FEE, 0)),
    reasons: SALON_CANCEL_REASONS,
    // There is no free cancel in the app: it goes through customer care (5.1).
    free_cancel_available: false,
    title: "Cancel this booking?",
    fee_title: `${inr(SALON_CANCEL_FEE)} will be deducted from your security deposit`,
    fee_body: `Every cancellation by the salon deducts ${inr(SALON_CANCEL_FEE)} from your security deposit. Nothing to pay now. For a cancel without the fee, contact GloUp customer care.`,
    warning: "Repeated cancellations may suspend your salon on GloUp.",
  };
}

/** 5.1 → 5.3: cancel, refund the customer in full, charge the salon the fee. */
export async function cancelBooking(storeId, bookingId, body) {
  const reasonType = String(body?.reason_type || "");
  if (!SALON_CANCEL_REASONS[reasonType]) {
    throw Error.BadRequest("Pick a reason - the customer will see it");
  }
  const note = String(body?.note || "").trim().slice(0, 160) || null;
  const row = await loadBooking(storeId, bookingId);
  if (!["booked", "confirmed"].includes(row.status)) {
    throw Error.BadRequest("This booking can no longer be cancelled");
  }

  const reasonLabel = SALON_CANCEL_REASONS[reasonType];
  const amount = Number(row.amount || 0);

  await connection.query(
    "UPDATE appointments SET status = 'cancelled', refund_amount = :amount, updated_at = NOW() WHERE id = :id",
    { replacements: { id: row.id, amount } },
  );
  // "Salon" prefix: the payouts card counts these rows as the ₹200 cancel fees.
  await connection.query(
    `INSERT INTO refund_requests (user_id, appointment_id, status, reason, is_wallet, created_at)
     VALUES (:userId, :bookingId, 'pending', :reason, 0, NOW())`,
    {
      replacements: {
        userId: row.user_id,
        bookingId: row.id,
        reason: `Salon cancelled · ${reasonLabel}${note ? ` · ${note}` : ""}`,
      },
    },
  );

  const [store] = await connection.query(
    "SELECT name FROM Store WHERE id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  const salonName = store?.name || "Your salon";
  const serviceLabel = row.services || "appointment";
  const slotLabel = row.slot_from ? time12(`1970-01-01T${row.slot_from}Z`) : "";
  void sendBookingCancelledNotifications(row, reasonLabel, {
    by: "salon",
    message: `${salonName} had to cancel your ${slotLabel} ${serviceLabel}. Your full refund of ${inr(amount)} is on its way.`,
  });

  return { cancelled: true, toast: "Booking cancelled" };
}

/**
 * 5.3 / 5.4: what the booking detail shows once a booking is cancelled -
 * who cancelled, the money, and (for a salon cancel) what happens next.
 */
export async function getCancellationInfo(storeId, bookingId, loaded = null) {
  const row = loaded || (await loadBooking(storeId, bookingId));
  if (row.status !== "cancelled" || row.no_show_at) return null;

  const refundRow = await latestRefundRequest(row.id);
  const bySalon = isSalonCancel(refundRow);
  const amount = Number(row.amount || 0);
  const at = refundRow?.created_at || row.updated_at || row.created_at;
  const startAt = new Date(
    `${new Date(row.booking_date).toISOString().slice(0, 10)}T${row.slot_from || "00:00:00"}+05:30`,
  );
  const refunded = Boolean(refundRow);
  const refundAmount = refunded ? amount : 0;
  const reasonLabel = (refundRow?.reason || "")
    .replace(/^Salon cancelled · /i, "")
    .split(" · ")[0] || "Other";

  if (bySalon) {
    const [store] = await connection.query(
      "SELECT name FROM Store WHERE id = :storeId LIMIT 1",
      { replacements: { storeId }, type: SELECT },
    );
    const deposit = await depositState(storeId);
    return {
      by: "salon",
      status_label: "Cancelled by salon",
      at_label: time12(at),
      reason_label: reasonLabel,
      refund_amount: refundAmount,
      refund_label: inr(refundAmount),
      fee: SALON_CANCEL_FEE,
      deposit_left_label: deposit.left_label,
      deposit_total_label: deposit.total_label,
      title: "What happens now",
      steps: [
        {
          icon: "check",
          title: "Booking cancelled",
          sub: `${time12(at)} · reason: ${reasonLabel}`,
        },
        {
          icon: "message",
          title: "Customer notified in GloUp app",
          sub: "With apology + rebook link",
        },
        {
          icon: "wallet",
          title: `Refund ${inr(refundAmount)} started`,
          sub: "Reaches customer in 5–7 days",
        },
        {
          icon: "rupee",
          title: `Fee for you: ${inr(SALON_CANCEL_FEE)} from deposit`,
          sub: `Deposit left ${deposit.left_label} of ${deposit.total_label}`,
        },
      ],
      customer_message_title: "GloUp app notification sent to customer",
      customer_message: `“${store?.name || "The salon"} had to cancel your ${time12(startAt)} ${row.services || "appointment"}. Your full refund of ${inr(refundAmount)} is on its way.” · Rebook`,
    };
  }

  return {
    by: "customer",
    status_label: "Cancelled by customer",
    at_label: `${time12(at)} (${beforeLabel(startAt, at)})`,
    refund_amount: refundAmount,
    refund_label: refunded ? `${inr(refundAmount)} · 100%` : "No refund",
    // A cancelled booking is never part of a payout, whoever cancelled it.
    salon_receives: 0,
    salon_receives_label: inr(0),
    policy: CUSTOMER_REFUND_POLICY,
    slot_free_label: "The slot is free again for customers in the GloUp app.",
  };
}

/** 5.5: "2nd no-show by Arun K this month", or null on the first one. */
export async function repeatNoShowLabel(storeId, row) {
  if (!row?.no_show_at) return null;
  const [count] = await connection.query(
    `SELECT COUNT(*) AS cnt FROM appointments
     WHERE store_id = :storeId AND user_id = :userId AND no_show_at IS NOT NULL
       AND YEAR(no_show_at) = YEAR(:at) AND MONTH(no_show_at) = MONTH(:at)`,
    {
      replacements: { storeId, userId: row.user_id, at: row.no_show_at },
      type: SELECT,
    },
  );
  const n = Number(count?.cnt || 0);
  if (n < 2) return null;
  const name = (row.customer_name || row.firstname || "This customer").trim();
  return `${ordinal(n)} no-show by ${name} this month`;
}

export const cancelOptions = () => ({
  reasons: SALON_CANCEL_REASONS,
  fee: SALON_CANCEL_FEE,
  no_show_grace_min: NO_SHOW_GRACE_MIN,
  policy: CUSTOMER_REFUND_POLICY,
});
