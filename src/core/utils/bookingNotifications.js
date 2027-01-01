import { userDbController } from "../database/Controller/userDbController.js";
import {
    persistNormalizedPartnerToken,
    persistNormalizedUserToken,
} from "./fcmTokenService.js";
import {
    acquirePushDedupeLock,
    sendPushNotification,
} from "./pushNotificationService.js";
import {
    getBookingWhatsAppPayload,
    sendBookingCancelledWhatsApp,
    sendBookingRescheduledWhatsApp,
} from "./whatsappNotification.js";
import { sendPartnerRescheduledSMS, sendUserRescheduledSMS } from "./smsNotification.js";
import { buildAppointmentDateTime, toIstDatePart } from "../schema/formats.js";

const BOOKING_LOG_TTL_SECONDS = 86400;

const formatInr = (value) => `\u20B9${Number(value || 0).toLocaleString("en-IN")}`;

/**
 * Booking facts for partner-facing alerts: customer, services, "Today 11:30 AM"
 * style slot label and amount. Never throws; falls back to generic wording.
 */
async function getPartnerBookingFacts(appointment, user) {
    const conn = userDbController.connection;
    let services = [];
    let slotFrom = null;
    try {
        const rows = await conn.query(
            `SELECT ss.service_name AS name
             FROM appointment_items ai
             LEFT JOIN StoreServices ss ON ss.id = ai.service_id
             WHERE ai.appointment_id = :id`,
            { replacements: { id: appointment.id }, type: "SELECT" }
        );
        services = rows.map((r) => r.name).filter(Boolean);
        if (appointment.slot_id) {
            const slots = await conn.query(
                "SELECT `from` FROM Slots WHERE id = :id LIMIT 1",
                { replacements: { id: appointment.slot_id }, type: "SELECT" }
            );
            slotFrom = slots[0]?.from || null;
        }
    } catch (error) {
        console.warn("[BookingNotify] partner booking facts failed:", error?.message || error);
    }

    let whenLabel;
    try {
        const at = new Date(buildAppointmentDateTime(appointment.booking_date, slotFrom));
        const timeLabel = at.toLocaleTimeString("en-IN", {
            hour: "numeric",
            minute: "2-digit",
            hour12: true,
            timeZone: "Asia/Kolkata",
        }).toUpperCase();
        const todayIst = toIstDatePart(new Date());
        const dayIst = toIstDatePart(appointment.booking_date);
        const dayLabel =
            dayIst === todayIst
                ? "Today"
                : at.toLocaleDateString("en-IN", {
                      day: "numeric",
                      month: "short",
                      timeZone: "Asia/Kolkata",
                  });
        whenLabel = `${dayLabel} ${timeLabel}`;
    } catch {
        whenLabel = "";
    }

    return {
        customer:
            appointment.customer_name ||
            user?.firstname ||
            "A customer",
        serviceLabel: services.length ? services.join(" + ") : "Salon service",
        whenLabel,
        amount: Number(appointment.amount || 0),
        timeOnly: whenLabel.replace(/^Today /, ""),
    };
}

async function addUserBookingLogIfNew(appointmentId, notify, userId, store) {
    const logKey = `push:log:booking:${appointmentId}:user`;
    const acquired = await acquirePushDedupeLock(logKey, BOOKING_LOG_TTL_SECONDS);
    if (!acquired) {
        return false;
    }

    await userDbController.app.addnotificationlogs(notify, userId, store);
    return true;
}

async function addPartnerBookingLogIfNew(
    appointmentId,
    notify,
    partnerAppointmentId,
    user,
    store
) {
    const logKey = `push:log:booking:${appointmentId}:partner`;
    const acquired = await acquirePushDedupeLock(logKey, BOOKING_LOG_TTL_SECONDS);
    if (!acquired) {
        return false;
    }

    await userDbController.app.addnotificationlogspartner(
        notify,
        partnerAppointmentId,
        user,
        store
    );
    return true;
}

/**
 * Send booking-confirmed push + in-app logs once per appointment (user + partner).
 * Uses a Set so the same FCM token never receives more than one push per booking.
 */
export async function sendBookingConfirmedNotifications(appointment) {
    const store = await userDbController.app.getstore(appointment.store_id);
    if (!store) {
        console.warn(
            `[BookingNotify] Store ${appointment.store_id} not found, skipping`
        );
        return;
    }

    const appointmentId = appointment.id;
    const tokensSentThisBooking = new Set();

    const userDevice = await userDbController.app.getdeviceId(
        appointment.user_id
    );
    if (userDevice?.device_id) {
        const token = await persistNormalizedUserToken(
            appointment.user_id,
            userDevice.device_id
        );

        if (token && !tokensSentThisBooking.has(token)) {
            tokensSentThisBooking.add(token);

            const userNotify = {
                token: [token],
                eventTitle: "Order Confirmed",
                eventDescription: `Your Booking with ${store.name} has been confirmed`,
            };

            await addUserBookingLogIfNew(
                appointmentId,
                userNotify,
                appointment.user_id,
                store
            );

            await sendPushNotification({
                dedupeKey: `booking:${appointmentId}:user`,
                recipients: [{ token, user_id: appointment.user_id }],
                title: userNotify.eventTitle,
                body: userNotify.eventDescription,
                collapseKey: `booking_${appointmentId}_user`,
                persistLogs: false,
            });
        }
    }

    const partnerDevice = await userDbController.app.getdeviceIdbypartner(
        appointment.store_id
    );
    if (partnerDevice?.deviceId) {
        const token = await persistNormalizedPartnerToken(
            appointment.store_id,
            partnerDevice.deviceId
        );

        if (token && !tokensSentThisBooking.has(token)) {
            tokensSentThisBooking.add(token);

            const user = await userDbController.app.getuser(
                null,
                appointment.user_id
            );

            const facts = await getPartnerBookingFacts(appointment, user);
            // In-app feed wording (3.3 Notifications) and push wording (3.2 alert).
            // A booking only exists after payment, hence "paid".
            const partnerNotify = {
                token: [token],
                eventTitle: `New booking \u00B7 ${facts.customer}`,
                eventDescription: `${facts.serviceLabel} \u00B7 ${facts.whenLabel} \u00B7 ${formatInr(facts.amount)} paid`,
            };

            await addPartnerBookingLogIfNew(
                appointmentId,
                partnerNotify,
                appointment.id,
                user,
                store
            );

            await sendPushNotification({
                dedupeKey: `booking:${appointmentId}:partner`,
                recipients: [{ token, partner_id: appointment.store_id }],
                title: `\uD83D\uDD14 New booking \u00B7 ${formatInr(facts.amount)} paid`,
                body: `${facts.customer} \u00B7 ${facts.serviceLabel} \u00B7 ${facts.whenLabel}. Paid online \u2014 no cash needed.`,
                collapseKey: `booking_${appointmentId}_partner`,
                persistLogs: false,
            });
        }
    }
}

/**
 * Notify the customer that their booking was cancelled (e.g. store holiday).
 * WhatsApp goes out regardless of push; push skips quietly when device/store
 * data is missing.
 */
export async function sendBookingCancelledNotifications(appointment, reason, { by = "salon", message = null } = {}) {
    await sendBookingCancelledWhatsApp(appointment?.id);

    try {
        const store = await userDbController.app.getstore(appointment.store_id);
        if (!store) {
            console.warn(
                `[BookingNotify] Store ${appointment.store_id} not found, skipping cancel notify`
            );
            return;
        }

        const appointmentId = appointment.id;
        const userDevice = await userDbController.app.getdeviceId(
            appointment.user_id
        );
        if (!userDevice?.device_id) return;

        const token = await persistNormalizedUserToken(
            appointment.user_id,
            userDevice.device_id
        );
        if (!token) return;

        const reasonText = reason ? ` Reason: ${reason}` : "";
        const userNotify = {
            token: [token],
            eventTitle: "Booking Cancelled",
            eventDescription:
                // A salon cancelling one booking passes its own wording (05.3);
                // without it this stays the holiday / user-cancel text.
                message ||
                (by === "user"
                    ? `Your booking with ${store.name} has been cancelled.`
                    : `Your booking with ${store.name} was cancelled because the salon marked this day as a holiday.${reasonText}`),
        };

        await addUserBookingLogIfNew(
            appointmentId,
            userNotify,
            appointment.user_id,
            store
        );

        await sendPushNotification({
            dedupeKey: `booking:${appointmentId}:user:cancelled`,
            recipients: [{ token, user_id: appointment.user_id }],
            title: userNotify.eventTitle,
            body: userNotify.eventDescription,
            collapseKey: `booking_${appointmentId}_user_cancel`,
            persistLogs: false,
        });
    } catch (error) {
        console.warn(
            `[BookingNotify] Cancel notify failed for appointment ${appointment?.id}:`,
            error?.message || error
        );
    }
}


/**
 * Tell the salon a customer cancelled (3.2 alert + 3.3 feed). `refunded` follows
 * the cancellation rule: more than 2 hours before the slot refunds 100%,
 * later cancellations are not refunded. Never throws.
 */
export async function sendPartnerBookingCancelledAlert(appointment, { refunded = false } = {}) {
    try {
        const partnerDevice = await userDbController.app.getdeviceIdbypartner(
            appointment.store_id
        );
        const store = await userDbController.app.getstore(appointment.store_id);
        const user = await userDbController.app.getuser(null, appointment.user_id);
        if (!store) return;

        const facts = await getPartnerBookingFacts(appointment, user);
        const timeOnly = facts.timeOnly || facts.whenLabel;
        const refundText = refunded
            ? "Cancelled >2 hrs before \u2192 100% refunded to customer."
            : "Cancelled within 2 hrs of the slot \u2192 no refund.";

        const feedNotify = {
            eventTitle: `Cancelled by customer \u00B7 ${facts.customer}`,
            eventDescription: `${timeOnly} ${facts.serviceLabel} \u00B7 ${refunded ? "100% refunded (>2 hrs before)" : "no refund (<2 hrs before)"}`,
        };
        const logKey = `push:log:booking:${appointment.id}:partner:cancelled`;
        if (await acquirePushDedupeLock(logKey, BOOKING_LOG_TTL_SECONDS)) {
            await userDbController.app.addnotificationlogspartner(
                feedNotify,
                appointment.id,
                user || {},
                store
            );
        }

        if (!partnerDevice?.deviceId) return;
        const token = await persistNormalizedPartnerToken(
            appointment.store_id,
            partnerDevice.deviceId
        );
        if (!token) return;
        await sendPushNotification({
            dedupeKey: `booking:${appointment.id}:partner:cancelled`,
            recipients: [{ token, partner_id: appointment.store_id }],
            title: "Booking cancelled by customer",
            body: `${facts.customer} \u00B7 ${timeOnly} ${facts.serviceLabel}. ${refundText} Slot is free again.`,
            collapseKey: `booking_${appointment.id}_partner_cancel`,
            persistLogs: false,
        });
    } catch (error) {
        console.warn(
            `[BookingNotify] Partner cancel alert failed for appointment ${appointment?.id}:`,
            error?.message || error
        );
    }
}

/**
 * After a customer reschedules: SMS with the new slot, plus a push. Never throws;
 * a messaging failure must not undo the reschedule.
 */
// `previous` = the slot before the reschedule, { booking_date_fmt,
// booking_time_fmt } from getBookingWhatsAppPayload() read before the update.
export async function sendBookingRescheduledNotifications(appointmentId, previous = null) {
    try {
        const data = await getBookingWhatsAppPayload(appointmentId);
        if (!data) {
            console.warn(`[BookingNotify] No booking data for rescheduled appointment ${appointmentId}`);
            return;
        }
        // Customer + salon: WhatsApp and SMS. Each sender catches its own errors.
        await Promise.all([
            sendBookingRescheduledWhatsApp(data, previous),
            sendUserRescheduledSMS(data, previous),
            sendPartnerRescheduledSMS(data, previous),
        ]);

        const appointment = await userDbController.Models.appointments.findOne({
            where: { id: appointmentId },
            raw: true,
        });
        if (!appointment?.user_id) return;
        const userDevice = await userDbController.app.getdeviceId(appointment.user_id);
        if (!userDevice?.device_id) return;
        const token = await persistNormalizedUserToken(appointment.user_id, userDevice.device_id);
        if (!token) return;

        const when = [data.booking_date_fmt, data.booking_time_fmt].filter(Boolean).join(" at ");
        await sendPushNotification({
            dedupeKey: `booking:${appointmentId}:user:rescheduled:${when}`,
            recipients: [{ token, user_id: appointment.user_id }],
            title: "Booking rescheduled",
            body: `Your booking with ${data.salon_name} is now ${when}.`,
            collapseKey: `booking_${appointmentId}_user_reschedule`,
            persistLogs: false,
        });
    } catch (error) {
        console.warn(
            `[BookingNotify] Reschedule notify failed for appointment ${appointmentId}:`,
            error?.message || error
        );
    }
}
