import { userDbController } from "../database/Controller/userDbController.js";
import {
    persistNormalizedPartnerToken,
    persistNormalizedUserToken,
} from "./fcmTokenService.js";
import {
    acquirePushDedupeLock,
    sendPushNotification,
} from "./pushNotificationService.js";
import { getBookingWhatsAppPayload, sendBookingCancelledWhatsApp } from "./whatsappNotification.js";
import { sendUserRescheduledSMS } from "./smsNotification.js";

const BOOKING_LOG_TTL_SECONDS = 86400;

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

            const partnerNotify = {
                token: [token],
                eventTitle: "New Booking",
                eventDescription: `You have received a new booking from ${user?.firstname || "a customer"}`,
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
                title: partnerNotify.eventTitle,
                body: partnerNotify.eventDescription,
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
export async function sendBookingCancelledNotifications(appointment, reason, { by = "salon" } = {}) {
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
                by === "user"
                    ? `Your booking with ${store.name} has been cancelled.`
                    : `Your booking with ${store.name} was cancelled because the salon marked this day as a holiday.${reasonText}`,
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
 * After a customer reschedules: SMS with the new slot, plus a push. Never throws;
 * a messaging failure must not undo the reschedule.
 */
export async function sendBookingRescheduledNotifications(appointmentId) {
    try {
        const data = await getBookingWhatsAppPayload(appointmentId);
        if (!data) {
            console.warn(`[BookingNotify] No booking data for rescheduled appointment ${appointmentId}`);
            return;
        }
        await sendUserRescheduledSMS(data);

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
