import { Sequelize } from "sequelize";
import bcrypt from "bcrypt";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { inr } from "../catalog/catalogService.js";
import { istDate } from "../../core/utils/storeOffers.js";
import { PAYOUT } from "./insightsService.js";

const SELECT = Sequelize.QueryTypes.SELECT;
const PIN_LENGTH = 4;
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 15;

const dayLabel = (date, { weekday = false } = {}) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    {
      ...(weekday ? { weekday: "short" } : {}),
      day: "numeric",
      month: "short",
      timeZone: "Asia/Kolkata",
    },
  );

const addDays = (date, days) => {
  const d = new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`);
  d.setDate(d.getDate() + days);
  return istDate(d);
};

/** ── 7.6 Owner PIN ───────────────────────────────────────────────────── */

export async function pinStatus(storeId) {
  const [row] = await connection.query(
    "SELECT pin_hash, failed_attempts, locked_until FROM StorePins WHERE store_id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  const lockedUntil = row?.locked_until ? new Date(row.locked_until) : null;
  const locked = Boolean(lockedUntil && lockedUntil.getTime() > Date.now());
  return {
    is_set: Boolean(row?.pin_hash),
    locked,
    locked_until: locked ? lockedUntil.toISOString() : null,
    length: PIN_LENGTH,
    title: row?.pin_hash ? "Enter owner PIN" : "Set an owner PIN",
    subtitle: row?.pin_hash
      ? null
      : "Four digits. Only the owner should know it — it guards payouts.",
    reset_label: "Forgot PIN? Reset with OTP",
  };
}

const assertPin = (pin) => {
  const clean = String(pin || "").trim();
  if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(clean)) {
    throw Error.BadRequest(`The PIN is ${PIN_LENGTH} digits`);
  }
  return clean;
};

/** First run, or after an OTP reset. */
export async function setPin(storeId, body) {
  const pin = assertPin(body?.pin);
  const hash = await bcrypt.hash(pin, 10);
  await connection.query(
    `INSERT INTO StorePins (store_id, pin_hash) VALUES (:storeId, :hash)
     ON DUPLICATE KEY UPDATE pin_hash = VALUES(pin_hash), failed_attempts = 0, locked_until = NULL`,
    { replacements: { storeId, hash } },
  );
  return { ok: true, ...(await pinStatus(storeId)) };
}

export async function verifyPin(storeId, body) {
  const pin = assertPin(body?.pin);
  const [row] = await connection.query(
    "SELECT pin_hash, failed_attempts, locked_until FROM StorePins WHERE store_id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );
  if (!row?.pin_hash) throw Error.BadRequest("Set an owner PIN first");

  const lockedUntil = row.locked_until ? new Date(row.locked_until) : null;
  if (lockedUntil && lockedUntil.getTime() > Date.now()) {
    throw Error.BadRequest(
      `Too many tries. Try again after ${lockedUntil.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })}.`,
    );
  }

  const ok = await bcrypt.compare(pin, row.pin_hash);
  if (!ok) {
    const attempts = Number(row.failed_attempts || 0) + 1;
    const lock = attempts >= MAX_PIN_ATTEMPTS;
    await connection.query(
      `UPDATE StorePins SET failed_attempts = :attempts,
              locked_until = ${lock ? `DATE_ADD(NOW(), INTERVAL ${PIN_LOCK_MINUTES} MINUTE)` : "NULL"}
       WHERE store_id = :storeId`,
      { replacements: { storeId, attempts: lock ? 0 : attempts } },
    );
    throw Error.BadRequest(
      lock
        ? `Too many tries. Payouts are locked for ${PIN_LOCK_MINUTES} minutes.`
        : `Wrong PIN. ${MAX_PIN_ATTEMPTS - attempts} ${MAX_PIN_ATTEMPTS - attempts === 1 ? "try" : "tries"} left.`,
    );
  }

  await connection.query(
    "UPDATE StorePins SET failed_attempts = 0, locked_until = NULL WHERE store_id = :storeId",
    { replacements: { storeId } },
  );
  return { ok: true };
}

/**
 * The OTP itself goes through the partner's usual login OTP, so this only
 * clears the PIN: once it is gone the next screen asks for a new one.
 */
export async function resetPin(storeId) {
  await connection.query("DELETE FROM StorePins WHERE store_id = :storeId", {
    replacements: { storeId },
  });
  return {
    ok: true,
    message: "PIN cleared. Set a new one to open payouts.",
    ...(await pinStatus(storeId)),
  };
}

/** ── 7.7 Payouts ─────────────────────────────────────────────────────── */

const IST_DAY = "DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE))";

async function dayTotals(storeId, day) {
  const [row] = await connection.query(
    `SELECT COALESCE(SUM(a.amount), 0) AS revenue, COUNT(*) AS completed
     FROM appointments a
     WHERE a.store_id = :storeId AND ${IST_DAY} = :day AND a.status = 'completed'`,
    { replacements: { storeId, day }, type: SELECT },
  );
  return {
    revenue: Number(row?.revenue || 0),
    completed: Number(row?.completed || 0),
  };
}

/** Cancel fees already counted against the salon for that day (05.1). */
async function cancelFees(storeId, day) {
  const [row] = await connection.query(
    `SELECT COUNT(*) AS cancels
     FROM refund_requests rr
     INNER JOIN appointments a ON a.id = rr.appointment_id
     WHERE a.store_id = :storeId AND ${IST_DAY} = :day AND rr.reason LIKE 'Salon%'`,
    { replacements: { storeId, day }, type: SELECT },
  );
  return Number(row?.cancels || 0) * 200;
}

/**
 * Boosts (09) the salon chose to pay from its payout. They come off the day
 * they were booked, the same way cancellation fees do.
 */
async function boostCharges(storeId, day) {
  const rows = await connection
    .query(
      `SELECT COALESCE(SUM(total), 0) AS total FROM StoreBoosts
       WHERE store_id = :storeId AND payment_mode = 'payout'
         AND payment_status = 'paid'
         AND DATE(DATE_ADD(created_at, INTERVAL 330 MINUTE)) = :day`,
      { replacements: { storeId, day }, type: SELECT },
    )
    .catch(() => []);
  return Number(rows[0]?.total || 0);
}

export function breakdown(revenue, fees = 0) {
  const commission = Math.round((revenue * PAYOUT.commission_pct) / 100);
  const gateway = Math.round((revenue * PAYOUT.gateway_pct) / 100);
  const net = Math.max(revenue - commission - gateway - fees, 0);
  return { commission, gateway, fees, net };
}

export async function getPayouts(storeId) {
  const today = istDate();
  const [store] = await connection.query(
    "SELECT name, account_number, ifsc_code, partner_code FROM Store WHERE id = :storeId LIMIT 1",
    { replacements: { storeId }, type: SELECT },
  );

  const account = String(store?.account_number || "");
  const bankLabel = account
    ? `Bank ••${account.slice(-4)}`
    : "Bank account not added";

  // T+1: today's completed bookings are paid out tomorrow.
  const forDay = today;
  const payDay = addDays(today, PAYOUT.settle_after_days);
  const totals = await dayTotals(storeId, forDay);
  const fees = await cancelFees(storeId, forDay);
  const boosts = await boostCharges(storeId, forDay);
  const parts = breakdown(totals.revenue, fees + boosts);

  const settlements = await connection.query(
    `SELECT amount_paid, transaction_date, status FROM SettlementLogs
     WHERE store_id = :storeId ORDER BY transaction_date DESC LIMIT 10`,
    { replacements: { storeId }, type: SELECT },
  );

  const history = settlements.map((s) => ({
    date_label: dayLabel(istDate(new Date(s.transaction_date))),
    amount_label: inr(s.amount_paid),
    status: s.status === "active" ? "paid" : "held",
    status_label: s.status === "active" ? "Paid" : "Held",
  }));

  if (!history.length) {
    // Nothing settled yet: show the days that are queued to be paid.
    for (let i = 1; i <= 3; i++) {
      const day = addDays(today, -i);
      const dayTotal = await dayTotals(storeId, day);
      if (!dayTotal.revenue) continue;
      const dayParts = breakdown(
        dayTotal.revenue,
        (await cancelFees(storeId, day)) + (await boostCharges(storeId, day)),
      );
      history.push({
        date_label: dayLabel(day),
        amount_label: inr(dayParts.net),
        status: "queued",
        status_label: "Queued",
      });
    }
  }

  return {
    title: "Payouts",
    bank_label: bankLabel,
    partner_code: store?.partner_code || `GLP-${100000 + Number(storeId)}`,
    next: {
      label: `NEXT PAYOUT · ${dayLabel(payDay, { weekday: true })}`,
      amount: parts.net,
      amount_label: inr(parts.net),
      sub_label: `For ${dayLabel(forDay)} bookings · auto-transfer`,
    },
    breakdown: {
      title: `How we got ${inr(parts.net)}`,
      rows: [
        {
          label: `Bookings completed (${totals.completed})`,
          value_label: inr(totals.revenue),
        },
        {
          label: `GloUp commission`,
          value_label: `− ${inr(parts.commission)}`,
          tone: "debit",
        },
        {
          label: "Payment gateway fee",
          value_label: `− ${inr(parts.gateway)}`,
          tone: "debit",
        },
        {
          label: "Cancellation fees",
          value_label: fees ? `− ${inr(fees)}` : inr(0),
          tone: fees ? "debit" : null,
        },
        ...(boosts
          ? [
              {
                label: "Boost",
                value_label: `− ${inr(boosts)}`,
                tone: "debit",
              },
            ]
          : []),
      ],
      total_label: "You receive",
      total_value_label: inr(parts.net),
    },
    history_title: "History",
    history,
    // Still to be settled with the business (07.7 open decision).
    rates: {
      commission_pct: PAYOUT.commission_pct,
      gateway_pct: PAYOUT.gateway_pct,
      settle_after_days: PAYOUT.settle_after_days,
    },
  };
}
