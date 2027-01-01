import axios from "axios";
import dotenv from "dotenv";
import { acquirePushDedupeLock } from "./pushNotificationService.js";

dotenv.config();

// Transactional SMS through MSG91's Flow API, sent next to the matching
// WhatsApp messages in whatsappNotification.js. Each template is a
// DLT-approved MSG91 SMS template whose variables are var1..varN.
const MSG91_FLOW_URL = "https://control.msg91.com/api/v5/flow";
const INDIA_COUNTRY_CODE = "91";
// DLT allows at most 30 characters per variable; a longer value can get the
// whole SMS rejected, so values are cut to fit.
const DLT_VAR_MAX = 30;
// Each SMS goes out at most once per booking (Redis key, kept 2 days): the
// WhatsApp it rides with can be retried (cancel notify cron, job retries),
// and a retry must not text the customer again.
const SMS_ONCE_TTL_SECONDS = 2 * 86400;

// Template ids can be overridden per environment; the defaults are the ids
// approved in MSG91.
const SMS_TEMPLATES = {
  partnerBooking: process.env.MSG91_SMS_PARTNER_BOOKING_TEMPLATE_ID || "6b20fd89f1215e1e740e7512",
  userBooking: process.env.MSG91_SMS_USER_BOOKING_TEMPLATE_ID || "6b20fca4800f4eaacf05c742",
  userCancelled: process.env.MSG91_SMS_USER_CANCEL_TEMPLATE_ID || "6b20fc4211fef41b010da452",
  userRefund: process.env.MSG91_SMS_USER_REFUND_TEMPLATE_ID || "6b20fbec7b1c6e85ef0cb362",
  userRefundCredited: process.env.MSG91_SMS_USER_REFUND_CREDITED_TEMPLATE_ID || "6b20fb82492f75404b0dec54",
  userRefundWallet: process.env.MSG91_SMS_USER_REFUND_WALLET_TEMPLATE_ID || "6b20d9a69e2360668c0e3412",
  userRescheduled: process.env.MSG91_SMS_USER_RESCHEDULE_TEMPLATE_ID || "6b35eae4b7dadedb100646f3",
  partnerRescheduled: process.env.MSG91_SMS_PARTNER_RESCHEDULE_TEMPLATE_ID || "6b35eb5188416340880837f2",
};

function formatMobile(raw) {
  if (!raw) return null;
  let digits = String(raw).replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 12 && digits.startsWith(INDIA_COUNTRY_CODE)) {
    return /^[6-9]\d{9}$/.test(digits.slice(2)) ? digits : null;
  }
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) return INDIA_COUNTRY_CODE + digits;
  return null;
}

function smsVar(value) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim() || "-";
  return text.length > DLT_VAR_MAX ? text.slice(0, DLT_VAR_MAX).trim() : text;
}

function formatPaymentStatus(status) {
  if (status === "success" || status === "sucssess") return "Paid";
  if (status === "pending") return "Pending";
  if (status === "failed") return "Failed";
  return status || "N/A";
}

/**
 * Sends one MSG91 Flow SMS. `vars` is the ordered list of values for
 * var1, var2, ... `onceKey` (optional) makes it send at most once for that
 * key; a send that fails after taking the key is not retried. Never throws:
 * an SMS failure must not break the booking flow or the WhatsApp message
 * sent beside it.
 */
async function sendFlowSMS({ label, templateId, to, vars, onceKey }) {
  try {
    if (!process.env.AUTHKEY) {
      console.error(`[SMS] AUTHKEY not configured, skipping ${label}`);
      return null;
    }
    if (!templateId) {
      console.warn(`[SMS] No template id for ${label}, skipping`);
      return null;
    }
    const mobiles = formatMobile(to);
    if (!mobiles) {
      console.warn(`[SMS] Invalid/missing number for ${label}: "${to}", skipping`);
      return null;
    }
    if (onceKey && !(await acquirePushDedupeLock(`sms:${onceKey}`, SMS_ONCE_TTL_SECONDS))) {
      console.log(`[SMS] ${label} already sent, skipping`);
      return null;
    }
    const recipient = { mobiles };
    vars.forEach((value, i) => {
      recipient[`var${i + 1}`] = smsVar(value);
    });
    const response = await axios.post(
      MSG91_FLOW_URL,
      { template_id: templateId, short_url: "0", recipients: [recipient] },
      {
        headers: { accept: "application/json", "content-type": "application/json", authkey: process.env.AUTHKEY },
        timeout: 10000,
      }
    );
    console.log(`[SMS] Sent ${label} to ${mobiles}`, response.data);
    return response.data;
  } catch (error) {
    console.error(`[SMS] Failed to send ${label} to ${to}:`, error?.response?.data || error.message);
    return null;
  }
}

/**
 * "New booking" SMS to the partner (salon), the SMS twin of the gloup_sms
 * WhatsApp template, with the same nine values in the same order.
 * `data` is getBookingWhatsAppPayload()'s row. Goes to the salon's phone,
 * falling back to its WhatsApp number.
 */
export async function sendPartnerBookingSMS(data) {
  return sendFlowSMS({
    label: `partner booking SMS (appointment ${data.id})`,
    templateId: SMS_TEMPLATES.partnerBooking,
    onceKey: `booking:${data.id}:partner`,
    to: data.salon_phone || data.salon_whatsapp,
    vars: [
      data.salon_name, // var1 partner name
      data.id, // var2 booking id
      data.user_phone, // var3 customer mobile
      data.booking_date_fmt, // var4 booking date
      data.booking_time_fmt, // var5 booking time
      data.service_names, // var6 services
      formatPaymentStatus(data.payment_status), // var7 payment status
      data.salon_address, // var8 salon address
      data.salon_phone, // var9 salon phone
    ],
  });
}

/**
 * "Booking confirmed" SMS to the customer, the SMS twin of the
 * gloup_user_booking WhatsApp template, with the same eight values in the
 * same order. Goes to the booking's customer phone (else the account phone).
 */
export async function sendUserBookingSMS(data, { onceKey, label } = {}) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";
  return sendFlowSMS({
    label: label || `customer booking SMS (appointment ${data.id})`,
    templateId: SMS_TEMPLATES.userBooking,
    onceKey: onceKey || `booking:${data.id}:user`,
    to: data.user_phone,
    vars: [
      customerName, // var1 customer name
      data.booking_date_fmt, // var2 booking date
      data.booking_time_fmt, // var3 booking time
      data.salon_name, // var4 salon name
      data.salon_address, // var5 salon address
      data.salon_phone, // var6 salon phone
      data.service_names, // var7 services
      formatPaymentStatus(data.payment_status), // var8 payment status
    ],
  });
}

/**
 * "Booking rescheduled" SMS to the customer (gloup_rescheduling_customer):
 * old and new slot. `previous` is the slot before the change
 * ({ booking_date_fmt, booking_time_fmt }). Sent once per new slot (a second
 * reschedule texts again).
 */
export async function sendUserRescheduledSMS(data, previous) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";
  return sendFlowSMS({
    label: `customer reschedule SMS (appointment ${data.id})`,
    templateId: SMS_TEMPLATES.userRescheduled,
    onceKey: `reschedule:${data.id}:${data.booking_date_fmt}:${data.booking_time_fmt}`,
    to: data.user_phone,
    vars: [
      customerName, // var1 customer name
      data.id, // var2 booking id
      data.salon_name, // var3 salon name
      previous?.booking_date_fmt, // var4 old date
      previous?.booking_time_fmt, // var5 old time
      data.booking_date_fmt, // var6 new date
      data.booking_time_fmt, // var7 new time
      data.service_names, // var8 services
      data.salon_address, // var9 salon address
      data.salon_phone, // var10 salon phone
    ],
  });
}

/**
 * "Booking rescheduled" SMS to the partner (salon), gloup_rescheduling_partner.
 * Goes to the salon's phone, else its WhatsApp number.
 */
export async function sendPartnerRescheduledSMS(data, previous) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";
  return sendFlowSMS({
    label: `partner reschedule SMS (appointment ${data.id})`,
    templateId: SMS_TEMPLATES.partnerRescheduled,
    onceKey: `reschedule:${data.id}:${data.booking_date_fmt}:${data.booking_time_fmt}:partner`,
    to: data.salon_phone || data.salon_whatsapp,
    vars: [
      data.salon_name, // var1 salon name
      data.id, // var2 booking id
      customerName, // var3 customer name
      data.user_phone, // var4 customer mobile
      previous?.booking_date_fmt, // var5 old date
      previous?.booking_time_fmt, // var6 old time
      data.booking_date_fmt, // var7 new date
      data.booking_time_fmt, // var8 new time
      data.service_names, // var9 services
      formatPaymentStatus(data.payment_status), // var10 payment status
    ],
  });
}

/**
 * "Booking cancelled" SMS to the customer, the SMS twin of the
 * gloup_booking_cancel WhatsApp template, with the same seven values in the
 * same order.
 */
export async function sendUserCancelledSMS(data) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";
  return sendFlowSMS({
    label: `customer cancel SMS (appointment ${data.id})`,
    templateId: SMS_TEMPLATES.userCancelled,
    onceKey: `cancel:${data.id}:user`,
    to: data.user_phone,
    vars: [
      customerName, // var1 customer name
      data.id, // var2 booking id
      data.salon_name, // var3 salon name
      data.booking_date_fmt, // var4 booking date
      data.booking_time_fmt, // var5 booking time
      data.service_names, // var6 services
      formatPaymentStatus(data.payment_status), // var7 payment status
    ],
  });
}

/**
 * "Refund initiated (5-7 business days)" SMS to the customer, the SMS twin
 * of the gloup_booking_refund WhatsApp template, with the same seven values
 * in the same order.
 */
export async function sendUserRefundSMS(data, refundAmount) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";
  return sendFlowSMS({
    label: `customer refund SMS (appointment ${data.id})`,
    templateId: SMS_TEMPLATES.userRefund,
    onceKey: `refund:${data.id}:user`,
    to: data.user_phone,
    vars: [
      customerName, // var1 customer name
      data.id, // var2 booking id
      data.salon_name, // var3 salon name
      data.booking_date_fmt, // var4 booking date
      data.booking_time_fmt, // var5 booking time
      data.service_names, // var6 services
      refundAmount, // var7 refund amount
    ],
  });
}

/**
 * "Refund credited" SMS (instant Razorpay refund) to the customer, the SMS
 * twin of the gloup_refund_credited WhatsApp template: the refund SMS's
 * seven values plus the bank reference, in the same order.
 */
export async function sendUserRefundCreditedSMS(data, refundAmount, refundReference) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";
  return sendFlowSMS({
    label: `customer refund credited SMS (appointment ${data.id})`,
    templateId: SMS_TEMPLATES.userRefundCredited,
    onceKey: `refund-credited:${data.id}:user`,
    to: data.user_phone,
    vars: [
      customerName, // var1 customer name
      data.id, // var2 booking id
      data.salon_name, // var3 salon name
      data.booking_date_fmt, // var4 booking date
      data.booking_time_fmt, // var5 booking time
      data.service_names, // var6 services
      refundAmount, // var7 refund amount
      refundReference, // var8 bank reference
    ],
  });
}

/**
 * "Refund added to wallet" SMS to the customer, the SMS twin of the
 * gloup_refund_wallet WhatsApp template: the refund SMS's seven values plus
 * the wallet balance after the refund, in the same order.
 */
export async function sendUserRefundWalletSMS(data, refundAmount, walletBalance) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";
  return sendFlowSMS({
    label: `customer wallet refund SMS (appointment ${data.id})`,
    templateId: SMS_TEMPLATES.userRefundWallet,
    onceKey: `refund-wallet:${data.id}:user`,
    to: data.user_phone,
    vars: [
      customerName, // var1 customer name
      data.id, // var2 booking id
      data.salon_name, // var3 salon name
      data.booking_date_fmt, // var4 booking date
      data.booking_time_fmt, // var5 booking time
      data.service_names, // var6 services
      refundAmount, // var7 refund amount
      walletBalance, // var8 wallet balance after the refund
    ],
  });
}

export { sendFlowSMS };
