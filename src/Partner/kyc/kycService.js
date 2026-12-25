/**
 * 10A.4 - 10A.8 KYC & bank.
 *
 * KYC is read-only in the app: it was checked when the salon was approved and
 * only customer care can change it. The bank account can be changed, but the
 * new one has to clear a 1 rupee test transfer and a GloUp review first -
 * until then every payout keeps going to the account we already trust.
 */

import { Sequelize } from "sequelize";
import * as Error from "../../core/errors/ErrorConstant.js";
import { connection } from "../../core/database/connection.js";
import { inr } from "../catalog/catalogService.js";
import { istDate } from "../../core/utils/storeOffers.js";
import { PAYOUT } from "../insights/insightsService.js";
import {
  breakdown,
  verifyPin,
  pinStatus,
} from "../insights/payoutService.js";

const SELECT = Sequelize.QueryTypes.SELECT;

/**
 * When payouts land. 07 settles a day's bookings the next day (T+1), which is
 * what the Payouts screen shows; the KYC screen says it in words.
 */
const payoutLabel = () =>
  PAYOUT.settle_after_days === 1
    ? "Next day after each booking day"
    : `Every ${PAYOUT.settle_after_days} days`;

const dayLabel = (date) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" },
  );

const dateLabel = (date) =>
  new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" },
  );

const timeLabel = (value) =>
  new Date(value).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Kolkata",
  });

const addDays = (date, days) => {
  const d = new Date(`${String(date).slice(0, 10)}T12:00:00+05:30`);
  d.setDate(d.getDate() + days);
  return istDate(d);
};

/** "••••4521" - only ever the last four digits leave the server. */
const maskTail = (value, visible = 4) => {
  const text = String(value || "").replace(/\s+/g, "");
  if (!text) return null;
  return `••••${text.slice(-visible)}`;
};

/** "•••••234F" for a PAN, "33AB•••••1Z5" for a GSTIN. */
const maskMiddle = (value, lead = 0, tail = 4) => {
  const text = String(value || "").replace(/\s+/g, "");
  if (!text) return null;
  return `${text.slice(0, lead)}•••••${text.slice(-tail)}`;
};

async function storeRow(storeId) {
  const [row] = await connection.query(
    `SELECT s.*, pa.area, pa.city FROM Store s
     LEFT JOIN PartnerAddress pa ON pa.store_id = s.id AND pa.status = 'active'
     WHERE s.id = :storeId ORDER BY pa.id DESC LIMIT 1`,
    { replacements: { storeId }, type: SELECT },
  );
  if (!row) throw Error.NotFound("Salon not found");
  return row;
}

const partnerCode = (store) =>
  store.partner_code || `GLP-${100000 + Number(store.id)}`;

/** The bank name sits in front of the IFSC, e.g. "HDFC0001234" -> "HDFC Bank". */
const bankFromIfsc = (ifsc) => {
  const code = String(ifsc || "").slice(0, 4).toUpperCase();
  if (!code) return null;
  const known = {
    HDFC: "HDFC Bank",
    ICIC: "ICICI Bank",
    SBIN: "State Bank of India",
    UTIB: "Axis Bank",
    KKBK: "Kotak Mahindra Bank",
    IDIB: "Indian Bank",
    CNRB: "Canara Bank",
    PUNB: "Punjab National Bank",
    IOBA: "Indian Overseas Bank",
    UBIN: "Union Bank of India",
  };
  return known[code] || `${code} Bank`;
};

/** ── 10A.4 KYC & bank ───────────────────────────────────────────────── */

export async function getKyc(storeId) {
  const store = await storeRow(storeId);
  const pending = await currentBankChange(storeId);

  const kycRows = [
    { label: "PAN", value: maskMiddle(store.pan_number, 0, 4) },
    { label: "Aadhaar", value: maskTail(store.aadhaar_last4) },
    { label: "GSTIN", value: maskMiddle(store.gstin, 4, 3) },
  ].filter((row) => row.value);

  const verified = Boolean(store.documents_checked);
  const bankVerified = Boolean(store.bank_verified);

  return {
    title: "KYC & bank",
    subtitle: "Needed for your weekly payouts",
    partner_id: {
      label: "Partner ID",
      value: partnerCode(store),
      copy_label: "Copy",
    },
    kyc: {
      title: "KYC",
      status_label: verified ? "Verified" : "Being checked",
      is_verified: verified,
      rows: kycRows,
      note:
        verified && store.approved_at
          ? `Verified on ${dateLabel(istDate(new Date(store.approved_at)))}`
          : "We'll tell you once it is checked",
      empty: "KYC details are with GloUp customer care",
    },
    bank: {
      title: store.account_number
        ? `${bankFromIfsc(store.ifsc_code)} ${maskTail(store.account_number)}`
        : "Bank account not added",
      sub_label: [store.bank_account_holder, store.ifsc_code]
        .filter(Boolean)
        .join(" · "),
      status_label: bankVerified ? "Verified" : "Being checked",
      is_verified: bankVerified,
      payouts_label: "Payouts",
      payouts_value: payoutLabel(),
    },
    documents: {
      label: "Documents",
      note: "PAN card, cancelled cheque",
    },
    info: "To change KYC details, contact GloUp customer care.",
    change_bank_label: "Change bank",
    // 10A.6 - 10A.8: a change already on its way takes over the screen.
    pending_change: pending ? pending.status : null,
  };
}

/** ── 10A.5 Change bank account ──────────────────────────────────────── */

async function currentBankChange(storeId) {
  const [row] = await connection
    .query(
      `SELECT * FROM StoreBankChanges
       WHERE store_id = :storeId AND status IN ('verifying','failed')
       ORDER BY id DESC LIMIT 1`,
      { replacements: { storeId }, type: SELECT },
    )
    .catch(() => []);
  return row || null;
}

export async function getBankForm(storeId) {
  const store = await storeRow(storeId);
  return {
    title: "Change bank account",
    step: { current: 1, total: 3, label: "Step 1 of 3 · New account" },
    fields: {
      holder: {
        label: "Account holder name",
        value: store.bank_account_holder || "",
        hint: "Must match the name on your PAN",
      },
      account: { label: "Account number", value: "" },
      ifsc: { label: "IFSC code", value: "" },
    },
    upload_label: "Upload cancelled cheque",
    pin_required: true,
    cta: "Verify account",
  };
}

/**
 * The one check we can run on the spot: the name on the account has to be the
 * name GloUp already holds. Anything else is left to the test transfer and
 * the GloUp review.
 */
function nameMatches(holder, expected) {
  const clean = (text) =>
    String(text || "")
      .toLowerCase()
      .replace(/[^a-z\s]/g, "")
      .split(/\s+/)
      .filter(Boolean);
  const a = clean(holder);
  const b = clean(expected);
  if (!a.length || !b.length) return true;
  return a.some((word) => b.includes(word) && word.length > 2);
}

export async function startBankChange(storeId, body = {}) {
  // Moving where the money lands needs the owner PIN, as payouts do (7.6).
  if ((await pinStatus(storeId)).is_set) await verifyPin(storeId, body);

  const store = await storeRow(storeId);
  const holder = String(body.holder_name || "").trim();
  const account = String(body.account_number || "").replace(/\s+/g, "");
  const ifsc = String(body.ifsc_code || "").trim().toUpperCase();

  if (holder.length < 3) throw Error.BadRequest("Give the account holder name");
  if (!/^\d{6,20}$/.test(account)) {
    throw Error.BadRequest("Check the account number");
  }
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
    throw Error.BadRequest("Check the IFSC code");
  }
  if (await currentBankChange(storeId)) {
    throw Error.BadRequest("A bank change is already being checked");
  }

  const expected = store.bank_account_holder || store.name;
  const ok = nameMatches(holder, expected);

  const result = await connection.query(
    `INSERT INTO StoreBankChanges
       (store_id, holder_name, account_number, ifsc_code, bank_name,
        previous_account, previous_ifsc, status, failure_reason,
        test_transfer_at)
     VALUES (:storeId, :holder, :account, :ifsc, :bank, :prevAccount, :prevIfsc,
             :status, :reason, :testAt)`,
    {
      replacements: {
        storeId,
        holder: holder.slice(0, 120),
        account,
        ifsc,
        bank: bankFromIfsc(ifsc),
        prevAccount: store.account_number || null,
        prevIfsc: store.ifsc_code || null,
        status: ok ? "verifying" : "failed",
        reason: ok
          ? null
          : `The name on the bank account (${holder}) doesn't match your PAN (${expected}).`,
        testAt: ok ? new Date() : null,
      },
      type: Sequelize.QueryTypes.INSERT,
    },
  );
  const id = Array.isArray(result) ? result[0] : result;

  return { change_id: id, status: ok ? "verifying" : "failed" };
}

/** ── 10A.6 / 10A.7 / 10A.8 Where the change has got to ──────────────── */

async function nextPayout(storeId) {
  const day = istDate();
  const [row] = await connection
    .query(
      `SELECT COALESCE(SUM(a.amount), 0) AS revenue
       FROM appointments a
       WHERE a.store_id = :storeId AND a.status = 'completed'
         AND DATE(DATE_ADD(a.booking_date, INTERVAL 330 MINUTE)) = :day`,
      { replacements: { storeId, day }, type: SELECT },
    )
    .catch(() => [{ revenue: 0 }]);
  const parts = breakdown(Number(row?.revenue || 0));
  return {
    date: addDays(day, PAYOUT.settle_after_days),
    amount: parts.net,
  };
}

export async function getBankChange(storeId) {
  const store = await storeRow(storeId);
  const change = await currentBankChange(storeId);

  if (!change) {
    const [done] = await connection
      .query(
        `SELECT * FROM StoreBankChanges WHERE store_id = :storeId AND status = 'verified'
         ORDER BY id DESC LIMIT 1`,
        { replacements: { storeId }, type: SELECT },
      )
      .catch(() => []);
    if (!done) return { status: "none" };
    const payout = await nextPayout(storeId);
    return {
      status: "verified",
      title: "Change bank account",
      step: { current: 3, total: 3, label: "Step 3 of 3 · Done" },
      headline: "New bank account added",
      sub_label: `${done.bank_name || bankFromIfsc(done.ifsc_code)} ${maskTail(done.account_number)} · ${done.holder_name}`,
      rows: [
        { label: "Next payout", value: dayLabel(payout.date) },
        { label: "Amount", value: inr(payout.amount) },
        {
          label: "Paid to",
          value: `${(done.bank_name || bankFromIfsc(done.ifsc_code) || "").split(" ")[0]} ${maskTail(done.account_number)}`,
        },
      ],
      note: done.previous_account
        ? `${bankFromIfsc(done.previous_ifsc)} ${maskTail(done.previous_account)} is removed. We also sent this update by SMS.`
        : "We also sent this update by SMS.",
      cta: "Done",
    };
  }

  if (change.status === "failed") {
    return {
      status: "failed",
      title: "Change bank account",
      headline: "We couldn't verify this account",
      body: change.failure_reason || "The details didn't check out.",
      help_title: "What you can do",
      help: [
        "Check the account number and IFSC",
        "Use an account in your salon's name",
        store.account_number
          ? `Payouts still go to ${bankFromIfsc(store.ifsc_code)} ${maskTail(store.account_number)}`
          : "Payouts wait until an account is verified",
      ],
      retry_label: "Try again",
      support_label: "Contact GloUp customer care",
    };
  }

  return {
    status: "verifying",
    title: "Change bank account",
    step: { current: 2, total: 3, label: "Step 2 of 3 · Verifying" },
    headline: "Verifying your account",
    body: `We sent ₹1 to ${(change.bank_name || bankFromIfsc(change.ifsc_code) || "").split(" ")[0]} ${maskTail(change.account_number)}. This takes up to 30 minutes.`,
    steps: [
      {
        label: "Details received",
        note: `Today ${timeLabel(change.details_at)}`,
        state: "done",
      },
      {
        label: "₹1 test transfer",
        note: "In progress",
        state: change.reviewed_at ? "done" : "active",
      },
      {
        label: "GloUp review",
        note: "Up to 1 working day",
        state: change.reviewed_at ? "active" : "waiting",
      },
      { label: "New account active", note: "You get an SMS", state: "waiting" },
    ],
    info: store.account_number
      ? `Payouts keep going to ${bankFromIfsc(store.ifsc_code)} ${maskTail(store.account_number)} until the new account is verified.`
      : "Payouts start once the new account is verified.",
    back_label: "Back to KYC & bank",
  };
}

/** 10A.8 "Try again" clears the failed attempt so the form opens empty. */
export async function retryBankChange(storeId) {
  const change = await currentBankChange(storeId);
  if (!change || change.status !== "failed") {
    throw Error.BadRequest("There is nothing to try again");
  }
  await connection.query(
    "UPDATE StoreBankChanges SET status = 'cancelled' WHERE id = :id",
    { replacements: { id: change.id } },
  );
  return { ok: true };
}
