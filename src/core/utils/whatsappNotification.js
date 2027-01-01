import axios from "axios";
import dotenv from "dotenv";
import { connection } from "../database/connection.js";
import { Sequelize } from "sequelize";
import { sendPartnerBookingSMS, sendUserBookingSMS, sendUserCancelledSMS, sendUserRefundSMS, sendUserRefundCreditedSMS, sendUserRefundWalletSMS } from "./smsNotification.js";
dotenv.config();

const MSG91_BASE_URL = "https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/";
const INTEGRATED_NUMBER = process.env.MSG91_WHATSAPP_NUMBER || "917538808796";
const INDIA_COUNTRY_CODE = "91";

// MSG91 bulk sends can include many "to" numbers per to_and_components entry,
// but we still chunk requests so one bad/huge sheet can't produce one giant payload
// and so a single failed batch doesn't take down the whole campaign.
const MARKETING_BATCH_SIZE = 100;

function formatIndianMobileNumber(raw) {
  if (!raw) return null;

  // Strip everything except digits (drops +, spaces, dashes, parens, etc.)
  let digits = String(raw).replace(/\D/g, "");

  if (!digits) return null;

  // Strip a single leading 0 (common local-format prefix, e.g. "09876543210")
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }

  // Already has country code (12 digits, starts with 91) -> validate the rest
  if (digits.length === 12 && digits.startsWith(INDIA_COUNTRY_CODE)) {
    const localPart = digits.slice(2);
    if (/^[6-9]\d{9}$/.test(localPart)) {
      return digits;
    }
    console.warn(`[WhatsApp] Number has country code but invalid local part: "${raw}"`);
    return null;
  }

  // Plain 10-digit Indian mobile number (starts 6-9) -> prepend country code
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return INDIA_COUNTRY_CODE + digits;
  }

  // Anything else (wrong length, landline, garbled data) — don't guess, just bail
  console.warn(`[WhatsApp] Could not normalize to a valid Indian mobile number: "${raw}"`);
  return null;
}

/**
 * Generic MSG91 WhatsApp template sender
 */
async function sendWhatsAppTemplate({ templateName, languageCode, namespace, to, components }) {
  try {
    if (!process.env.AUTHKEY) {
      console.error("[WhatsApp] AUTHKEY not configured, skipping send");
      return null;
    }

    const formattedTo = formatIndianMobileNumber(to);
    if (!formattedTo) {
      console.warn(`[WhatsApp] Invalid/missing 'to' number for template ${templateName}, skipping`);
      return null;
    }

    const payload = {
      integrated_number: INTEGRATED_NUMBER,
      content_type: "template",
      payload: {
        messaging_product: "whatsapp",
        type: "template",
        template: {
          name: templateName,
          language: {
            code: languageCode,
            policy: "deterministic",
          },
          namespace: namespace || null,
          to_and_components: [
            {
              to: [formattedTo],
              components,
            },
          ],
        },
      },
    };

    const response = await axios.post(MSG91_BASE_URL, payload, {
      headers: {
        "Content-Type": "application/json",
        authkey: process.env.AUTHKEY,
      },
    });

    console.log(`[WhatsApp] Sent template "${templateName}" to ${formattedTo}`, response.data);
    return response.data;
  } catch (error) {
    console.error(
      `[WhatsApp] Failed to send template "${templateName}" to ${to}:`,
      error?.response?.data || error.message
    );
    // Never throw — WhatsApp failures shouldn't break the booking flow
    return null;
  }
}

// NOTE: value must be the raw text to display — MSG91 does NOT want
// literal angle brackets around it. (The "<{{param}}>" you see in MSG91's
// docs is just documentation notation showing where a placeholder goes,
// not literal characters to send.)
function textComponent(paramName, value) {
  return {
    type: "text",
    value: String(value ?? ""),
    parameter_name: paramName,
  };
}

function formatPaymentStatus(status) {
  if (status === "success" || status === "sucssess") return "Paid";
  if (status === "pending") return "Pending";
  if (status === "failed") return "Failed";
  return status || "N/A";
}

/**
 * Pulls everything needed for the WhatsApp templates from a single query.
 * Works for both service and combo bookings.
 */
async function getBookingWhatsAppPayload(appointmentId) {
  const rows = await connection.query(
    `
    SELECT
      a.id,
      a.payment_status,
      DATE_FORMAT(a.booking_date, '%d-%m-%Y') AS booking_date_fmt,
      TIME_FORMAT(e.\`from\`, '%h:%i %p') AS booking_time_fmt,
      u.firstname AS user_firstname,
      u.lastname AS user_lastname,
      COALESCE(NULLIF(TRIM(a.customer_phone), ''), u.phone) AS user_phone,
      d.name AS salon_name,
      d.phone AS salon_phone,
      d.whatsapp_number AS salon_whatsapp,
      CONCAT_WS(' | ', f.area, f.city, f.district) AS salon_address,
      GROUP_CONCAT(DISTINCT COALESCE(ss.service_name, c.combo) SEPARATOR ', ') AS service_names
    FROM appointments a
    INNER JOIN User u ON a.user_id = u.id
    INNER JOIN Store d ON a.store_id = d.id
    LEFT JOIN Slots e ON a.slot_id = e.id
    LEFT JOIN PartnerAddress f ON d.address_id = f.id
    LEFT JOIN appointment_items ai ON a.id = ai.appointment_id
    LEFT JOIN StoreServices ss ON ai.service_id = ss.id
    LEFT JOIN Combo c ON ai.combo_id = c.id
    WHERE a.id = :id
    GROUP BY a.id
    `,
    {
      replacements: { id: appointmentId },
      type: Sequelize.QueryTypes.SELECT,
    }
  );

  return rows?.[0] || null;
}

/**
 * Sends the "booking confirmed" WhatsApp message to the customer.
 */
async function sendUserBookingWhatsApp(data) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";

  return sendWhatsAppTemplate({
    templateName: "gloup_user_booking",
    languageCode: "en_GB",
    namespace: null,
    to: data.user_phone,
    components: {
      body_customer_name: textComponent("customer_name", customerName),
      body_booking_date: textComponent("booking_date", data.booking_date_fmt),
      body_booking_time: textComponent("booking_time", data.booking_time_fmt),
      body_salon_name: textComponent("salon_name", data.salon_name),
      body_salon_address: textComponent("salon_address", data.salon_address),
      body_salon_phoneno: textComponent("salon_phoneno", data.salon_phone),
      body_service_name: textComponent("service_name", data.service_names),
      body_payment_status: textComponent("payment_status", formatPaymentStatus(data.payment_status)),
    },
  });
}

/**
 * Sends the "new booking" WhatsApp message to the partner (salon).
 * Uses the partner's dedicated WhatsApp number, falling back to their regular phone.
 */
async function sendPartnerBookingWhatsApp(data) {
  const partnerTo = data.salon_whatsapp || data.salon_phone;

  return sendWhatsAppTemplate({
    templateName: "gloup_sms",
    languageCode: "en",
    namespace: "7e6a90a7_e658_4047_acdf_4f945d9a45f4",
    to: partnerTo,
    components: {
      body_partner_name: textComponent("partner_name", data.salon_name),
      body_booking_id: textComponent("booking_id", data.id),
      body_customer_mobileno: textComponent("customer_mobileno", data.user_phone),
      body_booking_date: textComponent("booking_date", data.booking_date_fmt),
      body_booking_time: textComponent("booking_time", data.booking_time_fmt),
      body_service_details_name: textComponent("service_details_name", data.service_names),
      body_payment_status: textComponent("payment_status", formatPaymentStatus(data.payment_status)),
      body_salon_address: textComponent("salon_address", data.salon_address),
      body_salon_phoneno: textComponent("salon_phoneno", data.salon_phone),
    },
  });
}

/**
 * Single entry point: fetches booking data once, sends both WhatsApp messages
 * and both SMS.
 * Call this alongside sendBookingConfirmedNotifications() after a payment succeeds.
 */
export async function sendBookingConfirmedWhatsApp(appointmentId) {
  try {
    const data = await getBookingWhatsAppPayload(appointmentId);
    if (!data) {
      console.warn(`[WhatsApp] No booking data found for appointment ${appointmentId}, skipping`);
      return;
    }

    // Customer and partner also get the same details by SMS. Every sender
    // here catches its own errors, so one failing never stops the others.
    await Promise.all([
      sendUserBookingWhatsApp(data),
      sendPartnerBookingWhatsApp(data),
      sendUserBookingSMS(data),
      sendPartnerBookingSMS(data),
    ]);
  } catch (error) {
    console.error("[WhatsApp] sendBookingConfirmedWhatsApp error:", error);
    // Swallow — never let WhatsApp failures break the booking flow
  }
}

/**
 * Sends the "booking cancelled" WhatsApp message to the customer.
 * Uses the same namespace as the other transactional templates (gloup_sms flow).
 */
async function sendUserCancelledWhatsApp(data) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";

  return sendWhatsAppTemplate({
    templateName: "gloup_booking_cancel",
    languageCode: "en",
    namespace: "7e6a90a7_e658_4047_acdf_4f945d9a45f4",
    to: data.user_phone,
    components: {
      body_customer_name: textComponent("customer_name", customerName),
      body_booking_id: textComponent("booking_id", data.id),
      body_salon_name: textComponent("salon_name", data.salon_name),
      body_booking_date: textComponent("booking_date", data.booking_date_fmt),
      body_booking_time: textComponent("booking_time", data.booking_time_fmt),
      body_service_details_name: textComponent("service_details_name", data.service_names),
      body_payment_status: textComponent("payment_status", formatPaymentStatus(data.payment_status)),
    },
  });
}

// The slot before a reschedule: { booking_date_fmt, booking_time_fmt }, in
// getBookingWhatsAppPayload()'s formats. "-" when unknown (e.g. no slot).
const oldSlot = (previous) => ({
  date: previous?.booking_date_fmt || "-",
  time: previous?.booking_time_fmt || "-",
});

/**
 * "Booking rescheduled" WhatsApp to the customer (gloup_rescheduling_customer):
 * the old and new slot. `data` is getBookingWhatsAppPayload() after the change.
 */
async function sendUserRescheduledWhatsApp(data, previous) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";
  const old = oldSlot(previous);

  return sendWhatsAppTemplate({
    templateName: "gloup_rescheduling_customer",
    languageCode: "en",
    namespace: "7e6a90a7_e658_4047_acdf_4f945d9a45f4",
    to: data.user_phone,
    components: {
      body_customer_name: textComponent("customer_name", customerName),
      body_booking_id: textComponent("booking_id", data.id),
      body_salon_name: textComponent("salon_name", data.salon_name),
      body_old_booking_date: textComponent("old_booking_date", old.date),
      body_old_booking_time: textComponent("old_booking_time", old.time),
      body_booking_date: textComponent("booking_date", data.booking_date_fmt),
      body_booking_time: textComponent("booking_time", data.booking_time_fmt),
      body_service_name: textComponent("service_name", data.service_names),
      body_salon_address: textComponent("salon_address", data.salon_address),
      body_salon_phoneno: textComponent("salon_phoneno", data.salon_phone),
    },
  });
}

/**
 * "Booking rescheduled" WhatsApp to the partner (gloup_rescheduling_partner).
 * Goes to the salon's WhatsApp number, falling back to its phone, like the
 * new-booking message.
 */
async function sendPartnerRescheduledWhatsApp(data, previous) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";
  const old = oldSlot(previous);

  return sendWhatsAppTemplate({
    templateName: "gloup_rescheduling_partner",
    languageCode: "en",
    namespace: "7e6a90a7_e658_4047_acdf_4f945d9a45f4",
    to: data.salon_whatsapp || data.salon_phone,
    components: {
      body_partner_name: textComponent("partner_name", data.salon_name),
      body_booking_id: textComponent("booking_id", data.id),
      body_customer_name: textComponent("customer_name", customerName),
      body_customer_mobileno: textComponent("customer_mobileno", data.user_phone),
      body_old_booking_date: textComponent("old_booking_date", old.date),
      body_old_booking_time: textComponent("old_booking_time", old.time),
      body_booking_date: textComponent("booking_date", data.booking_date_fmt),
      body_booking_time: textComponent("booking_time", data.booking_time_fmt),
      body_service_details_name: textComponent("service_details_name", data.service_names),
      body_payment_status: textComponent("payment_status", formatPaymentStatus(data.payment_status)),
    },
  });
}

/** Both "booking rescheduled" WhatsApp messages. Never throws. */
export async function sendBookingRescheduledWhatsApp(data, previous) {
  try {
    await Promise.all([
      sendUserRescheduledWhatsApp(data, previous),
      sendPartnerRescheduledWhatsApp(data, previous),
    ]);
  } catch (error) {
    console.error("[WhatsApp] sendBookingRescheduledWhatsApp error:", error);
  }
}

/**
 * Sends the "refund initiated" WhatsApp message to the customer.
 */
async function sendUserRefundWhatsApp(data, refundAmount) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";

  return sendWhatsAppTemplate({
    templateName: "gloup_booking_refund",
    languageCode: "en",
    namespace: "7e6a90a7_e658_4047_acdf_4f945d9a45f4",
    to: data.user_phone,
    components: {
      body_customer_name: textComponent("customer_name", customerName),
      body_booking_id: textComponent("booking_id", data.id),
      body_salon_name: textComponent("salon_name", data.salon_name),
      body_booking_date: textComponent("booking_date", data.booking_date_fmt),
      body_booking_time: textComponent("booking_time", data.booking_time_fmt),
      body_service_details_name: textComponent("service_details_name", data.service_names),
      body_refund_amount: textComponent("refund_amount", refundAmount),
    },
  });
}

/**
 * Sends the "refund credited" WhatsApp message (instant Razorpay refund) to the customer.
 * Same variables as gloup_booking_refund plus refund_reference (the bank reference).
 */
async function sendUserRefundCreditedWhatsApp(data, refundAmount, refundReference) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";

  return sendWhatsAppTemplate({
    templateName: "gloup_refund_credited",
    languageCode: "en",
    namespace: "7e6a90a7_e658_4047_acdf_4f945d9a45f4",
    to: data.user_phone,
    components: {
      body_customer_name: textComponent("customer_name", customerName),
      body_booking_id: textComponent("booking_id", data.id),
      body_salon_name: textComponent("salon_name", data.salon_name),
      body_booking_date: textComponent("booking_date", data.booking_date_fmt),
      body_booking_time: textComponent("booking_time", data.booking_time_fmt),
      body_service_details_name: textComponent("service_details_name", data.service_names),
      body_refund_amount: textComponent("refund_amount", refundAmount),
      body_refund_reference: textComponent("refund_reference", refundReference),
    },
  });
}

/**
 * Sends the "refund added to wallet" WhatsApp message to the customer.
 * Same variables as gloup_booking_refund plus wallet_balance (the balance after the refund).
 */
async function sendUserRefundWalletWhatsApp(data, refundAmount, walletBalance) {
  const customerName = [data.user_firstname, data.user_lastname].filter(Boolean).join(" ") || "Customer";

  return sendWhatsAppTemplate({
    templateName: "gloup_refund_wallet",
    languageCode: "en",
    namespace: "7e6a90a7_e658_4047_acdf_4f945d9a45f4",
    to: data.user_phone,
    components: {
      body_customer_name: textComponent("customer_name", customerName),
      body_booking_id: textComponent("booking_id", data.id),
      body_salon_name: textComponent("salon_name", data.salon_name),
      body_booking_date: textComponent("booking_date", data.booking_date_fmt),
      body_booking_time: textComponent("booking_time", data.booking_time_fmt),
      body_service_details_name: textComponent("service_details_name", data.service_names),
      body_refund_amount: textComponent("refund_amount", refundAmount),
      body_wallet_balance: textComponent("wallet_balance", walletBalance),
    },
  });
}

/**
 * Fetches booking data and sends the "booking cancelled" WhatsApp message (and SMS) to the customer.
 * Call after a booking is cancelled (admin, partner, store holiday) or a refund is rejected.
 * Returns true only when MSG91 accepted the message, so callers that retry
 * (CronHelper.scheduleCancelledBookingNotify) know whether to mark it sent.
 */
export async function sendBookingCancelledWhatsApp(appointmentId) {
  try {
    const data = await getBookingWhatsAppPayload(appointmentId);
    if (!data) {
      console.warn(`[WhatsApp] No booking data found for appointment ${appointmentId}, skipping`);
      return false;
    }
    // The SMS goes once per booking even when this is retried; the return
    // value is about the WhatsApp only, so the cron's retry is unchanged.
    const [result] = await Promise.all([sendUserCancelledWhatsApp(data), sendUserCancelledSMS(data)]);
    return result !== null && result !== undefined;
  } catch (error) {
    console.error("[WhatsApp] sendBookingCancelledWhatsApp error:", error);
    // Swallow — never let WhatsApp failures break the cancel/refund flow
    return false;
  }
}

/**
 * Fetches booking data and sends the "refund initiated" WhatsApp message to the customer
 * (gloup_booking_refund: "credited within 5-7 business days").
 * Call after an admin starts a normal refund, marks a booking refunded, or an instant
 * refund falls back to normal. Returns true only when MSG91 accepted the message.
 */
export async function sendBookingRefundWhatsApp(appointmentId, refundAmount) {
  try {
    const data = await getBookingWhatsAppPayload(appointmentId);
    if (!data) {
      console.warn(`[WhatsApp] No booking data found for appointment ${appointmentId}, skipping`);
      return false;
    }
    // The SMS goes beside it; the return value is about the WhatsApp only.
    const [result] = await Promise.all([
      sendUserRefundWhatsApp(data, refundAmount),
      sendUserRefundSMS(data, refundAmount),
    ]);
    return result !== null && result !== undefined;
  } catch (error) {
    console.error("[WhatsApp] sendBookingRefundWhatsApp error:", error);
    // Swallow — never let WhatsApp failures break the refund flow
    return false;
  }
}

/**
 * Fetches booking data and sends the "refund credited" WhatsApp message to the customer
 * (gloup_refund_credited). Call once Razorpay confirms an instant refund was processed.
 * Returns true only when MSG91 accepted the message.
 */
export async function sendBookingRefundCreditedWhatsApp(appointmentId, refundAmount, refundReference) {
  try {
    const data = await getBookingWhatsAppPayload(appointmentId);
    if (!data) {
      console.warn(`[WhatsApp] No booking data found for appointment ${appointmentId}, skipping`);
      return false;
    }
    // The SMS goes beside it; the return value is about the WhatsApp only.
    const [result] = await Promise.all([
      sendUserRefundCreditedWhatsApp(data, refundAmount, refundReference),
      sendUserRefundCreditedSMS(data, refundAmount, refundReference),
    ]);
    return result !== null && result !== undefined;
  } catch (error) {
    console.error("[WhatsApp] sendBookingRefundCreditedWhatsApp error:", error);
    // Swallow — never let WhatsApp failures break the refund flow
    return false;
  }
}

/**
 * Fetches booking data and sends the "refund added to wallet" WhatsApp message
 * (gloup_refund_wallet) once a booking's refund is credited to the customer's
 * Gloup wallet. Returns true only when MSG91 accepted the message.
 */
export async function sendBookingRefundWalletWhatsApp(appointmentId, refundAmount, walletBalance) {
  try {
    const data = await getBookingWhatsAppPayload(appointmentId);
    if (!data) {
      console.warn(`[WhatsApp] No booking data found for appointment ${appointmentId}, skipping`);
      return false;
    }
    // The SMS goes beside it; the return value is about the WhatsApp only.
    const [result] = await Promise.all([
      sendUserRefundWalletWhatsApp(data, refundAmount, walletBalance),
      sendUserRefundWalletSMS(data, refundAmount, walletBalance),
    ]);
    return result !== null && result !== undefined;
  } catch (error) {
    console.error("[WhatsApp] sendBookingRefundWalletWhatsApp error:", error);
    // Swallow — never let WhatsApp failures break the refund flow
    return false;
  }
}

/* =======================================================================
   MARKETING BROADCAST (gloup_marketing template)
   ---------------------------------------------------------------------
   Sends the same promo (image + service name + offer price) to a list of
   recipients pulled from the marketing team's Excel sheet, with an
   optional gender filter applied before sending.

   NOTE: the "gloup_marketing" template (as currently defined in MSG91)
   has no name/customer placeholder — only header_1 (image),
   body_service_name and body_offer_price. So this sends the identical
   message to everyone in the filtered list; the "name" column from the
   sheet is used only for filtering/logging, not for personalizing the
   message text. If you later add a body param for the customer's name
   in the MSG91 template, this function would need to send one
   to_and_components entry per recipient (with per-recipient components)
   instead of batching many numbers into a single entry — that's a
   meaningfully bigger number of API calls, so flag it before doing that.
   ======================================================================= */

/**
 * @param {Object} params
 * @param {{phone: string, name: string|null, gender: string}[]} params.recipients
 * @param {string} params.serviceName
 * @param {string|number} params.offerPrice
 * @param {string} params.imageUrl - publicly accessible image URL for header_1
 * @returns {Promise<object>} summary of the send
 */
export async function sendMarketingBroadcast({ recipients, serviceName, offerPrice, imageUrl }) {
  if (!process.env.AUTHKEY) {
    console.error("[WhatsApp] AUTHKEY not configured, skipping marketing send");
    return {
      skipped: true,
      reason: "AUTHKEY not configured",
      total_recipients_in_sheet: recipients.length,
      valid_numbers: 0,
      invalid_numbers: recipients.length,
      batches_sent: 0,
      batches_failed: 0,
    };
  }

  const validNumbers = [];
  const invalidNumbers = [];

  recipients.forEach((r) => {
    const formatted = formatIndianMobileNumber(r.phone);
    if (formatted) {
      validNumbers.push(formatted);
    } else {
      invalidNumbers.push(r.phone);
    }
  });

  // De-dupe in case the sheet has repeated numbers
  const uniqueNumbers = [...new Set(validNumbers)];

  const components = {
    header_1: {
      type: "image",
      value: imageUrl,
    },
    body_service_name: textComponent("service_name", serviceName),
    body_offer_price: textComponent("offer_price", offerPrice),
  };

  const batches = [];
  for (let i = 0; i < uniqueNumbers.length; i += MARKETING_BATCH_SIZE) {
    batches.push(uniqueNumbers.slice(i, i + MARKETING_BATCH_SIZE));
  }

  let batchesSent = 0;
  let batchesFailed = 0;
  const errors = [];

  for (const batch of batches) {
    const payload = {
      integrated_number: INTEGRATED_NUMBER,
      content_type: "template",
      payload: {
        messaging_product: "whatsapp",
        type: "template",
        template: {
          name: "gloup_marketing",
          language: {
            code: "en",
            policy: "deterministic",
          },
          namespace: null,
          to_and_components: [
            {
              to: batch,
              components,
            },
          ],
        },
      },
    };

    try {
      const response = await axios.post(MSG91_BASE_URL, payload, {
        headers: {
          "Content-Type": "application/json",
          authkey: process.env.AUTHKEY,
        },
      });
      batchesSent++;
      console.log(`[WhatsApp Marketing] Sent batch of ${batch.length} numbers`, response.data);
    } catch (error) {
      batchesFailed++;
      const errData = error?.response?.data || error.message;
      errors.push({ batch_size: batch.length, error: errData });
      console.error("[WhatsApp Marketing] Batch failed:", errData);
    }
  }

  return {
    total_recipients_in_sheet: recipients.length,
    valid_numbers: uniqueNumbers.length,
    invalid_numbers: invalidNumbers.length,
    invalid_numbers_sample: invalidNumbers.slice(0, 10),
    batches_sent: batchesSent,
    batches_failed: batchesFailed,
    errors,
  };
}

/* =======================================================================
   VIDEO MARKETING BROADCAST (gloup_video_marketing template)
   ---------------------------------------------------------------------
   Same recipient sheet + batching approach as sendMarketingBroadcast, but
   sends a video-only template (header_1 is a video attachment, no body
   text params at all) to a filtered recipient list.
   ======================================================================= */

/**
 * @param {Object} params
 * @param {{phone: string, name: string|null, gender: string}[]} params.recipients
 * @param {string} params.videoUrl - publicly accessible video URL for header_1
 * @returns {Promise<object>} summary of the send
 */
export async function sendVideoMarketingBroadcast({ recipients, videoUrl }) {
  if (!process.env.AUTHKEY) {
    console.error("[WhatsApp] AUTHKEY not configured, skipping video marketing send");
    return {
      skipped: true,
      reason: "AUTHKEY not configured",
      total_recipients_in_sheet: recipients.length,
      valid_numbers: 0,
      invalid_numbers: recipients.length,
      batches_sent: 0,
      batches_failed: 0,
    };
  }

  const validNumbers = [];
  const invalidNumbers = [];

  recipients.forEach((r) => {
    const formatted = formatIndianMobileNumber(r.phone);
    if (formatted) {
      validNumbers.push(formatted);
    } else {
      invalidNumbers.push(r.phone);
    }
  });

  // De-dupe in case the sheet has repeated numbers
  const uniqueNumbers = [...new Set(validNumbers)];

  const components = {
    header_1: {
      type: "video",
      value: videoUrl,
    },
  };

  const batches = [];
  for (let i = 0; i < uniqueNumbers.length; i += MARKETING_BATCH_SIZE) {
    batches.push(uniqueNumbers.slice(i, i + MARKETING_BATCH_SIZE));
  }

  let batchesSent = 0;
  let batchesFailed = 0;
  const errors = [];

  for (const batch of batches) {
    const payload = {
      integrated_number: INTEGRATED_NUMBER,
      content_type: "template",
      payload: {
        messaging_product: "whatsapp",
        type: "template",
        template: {
          name: "gloup_video_marketing",
          language: {
            code: "en",
            policy: "deterministic",
          },
          namespace: null,
          to_and_components: [
            {
              to: batch,
              components,
            },
          ],
        },
      },
    };

    try {
      const response = await axios.post(MSG91_BASE_URL, payload, {
        headers: {
          "Content-Type": "application/json",
          authkey: process.env.AUTHKEY,
        },
      });
      batchesSent++;
      console.log(`[WhatsApp Video Marketing] Sent batch of ${batch.length} numbers`, response.data);
    } catch (error) {
      batchesFailed++;
      const errData = error?.response?.data || error.message;
      errors.push({ batch_size: batch.length, error: errData });
      console.error("[WhatsApp Video Marketing] Batch failed:", errData);
    }
  }

  return {
    total_recipients_in_sheet: recipients.length,
    valid_numbers: uniqueNumbers.length,
    invalid_numbers: invalidNumbers.length,
    invalid_numbers_sample: invalidNumbers.slice(0, 10),
    batches_sent: batchesSent,
    batches_failed: batchesFailed,
    errors,
  };
}

export { sendWhatsAppTemplate, getBookingWhatsAppPayload, formatIndianMobileNumber, textComponent };