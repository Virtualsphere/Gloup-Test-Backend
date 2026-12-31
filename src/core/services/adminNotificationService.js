/**
 * Sending of the admin panel's notifications (Notification > Add Notification).
 *
 * sendAdminNotification() is the original "send now" code from
 * adminappmiddleware.addnotification, moved here unchanged so a scheduled
 * notification goes out exactly like an instant one.
 *
 * Scheduled notifications wait in ScheduledAdminNotifications;
 * processDueScheduledNotifications() runs every minute (CronHelper) and sends
 * the ones whose scheduled_at has arrived.
 */

import { Op } from "sequelize";
import * as Error from "../errors/ErrorConstant.js";
import * as Models from "../database/models/index.js";
import { adminDbController } from "../database/Controller/AdminDbController.js";
import { userDbController } from "../database/Controller/userDbController.js";
import { getLatestFcmToken, uniqueTokenOnly } from "../utils/fcmTokenService.js";
import { hashNotificationContent, sendPushNotification } from "../utils/pushNotificationService.js";
import {
    createPushTraceId,
    findDuplicateTokens,
    logPushDebug,
    summarizeRecipients,
} from "../utils/pushDebug.js";

export const SENT_MESSAGE = "Notification Sent Successfully";

/**
 * "Hi Rahul, <message>" - every admin notification greets the reader by name.
 * Users: their first name. Partners: the salon name.
 * Without a name: "Hi there, <message>".
 */
export function greetByName(name, message) {
    const clean = String(name ?? "").replace(/\s+/g, " ").trim();
    const who = clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : "there";
    return `Hi ${who}, ${message ?? ""}`;
}

const userName = (userItem) => userItem?.dataValues?.firstname ?? userItem?.firstname;
const partnerName = (partnerItem) => (partnerItem?.dataValues || partnerItem || {}).name;
const partnerId = (partnerItem) =>
    partnerItem?.dataValues?.partner_id ?? partnerItem?.dataValues?.store_id;

export async function sendAdminNotification({
    notification_type,
    sent_to,
    title,
    description,
    store_id,
    loyaltyStatuses = [],
    imageUrl = null,
}) {
    const body = { store_id };
    const loyaltyStatusStored =
        loyaltyStatuses.length > 0 ? loyaltyStatuses.join(",") : null;

    /* ------------------------------------------
       Helper: Send Firebase Notification
    -------------------------------------------*/
    const sendNotification = async (tokenObjects, notificationId, traceId) => {
        if (!tokenObjects.length) return null;
        return sendPushNotification({
            dedupeKey: `admin:${notificationId}`,
            rapidDedupeKey: `admin:rapid:broadcast:${hashNotificationContent(title, description)}:${sent_to || "all"}:${loyaltyStatusStored || "any"}`,
            recipients: tokenObjects,
            title,
            body: description,
            image: imageUrl || undefined,
            collapseKey: `admin_${notificationId}`,
            persistLogs: true,
            notificationOnly: true,
            debugTraceId: traceId,
            debugContext: `admin_broadcast:${sent_to}${loyaltyStatusStored ? `:loyalty:${loyaltyStatusStored}` : ""}`,
        });
    };
    /* ------------------------------------------
       Fetch Users & Partners Once
    -------------------------------------------*/
    const effectiveSentTo =
        loyaltyStatuses.length > 0 ? "user" : sent_to;

    const [users, partners] = await Promise.all([
        loyaltyStatuses.length > 0
            ? adminDbController.app.getUsersByLoyaltyStatus(loyaltyStatuses)
            : adminDbController.app.getallusersdeviceId(),
        loyaltyStatuses.length > 0
            ? Promise.resolve([])
            : adminDbController.app.getallpartnerdeviceId(),
    ]);

    if (loyaltyStatuses.length > 0 && (!users || users.length === 0)) {
        throw Error.NotFound(
            `No active users found for loyalty_status: ${loyaltyStatusStored}`
        );
    }

    let tokenArray = [];
    let userLogs = [];
    let partnerLogs = [];

    /* ======================================================
                      GENERAL NOTIFICATION
    =======================================================*/
    if (notification_type === "general") {

    /* ------------------------------------------
        STEP 1: Create Main Notification First
        -------------------------------------------*/
        const adminNotification = await adminDbController.app.addnotificationlogsadmin({
            store_id,
            notification_type,
            sent_to: effectiveSentTo,
            loyalty_status: loyaltyStatusStored,
            title,
            description,
            date: new Date()
        });

        const notificationId = adminNotification.id;
        const pushTraceId = createPushTraceId("broadcast");

        logPushDebug(pushTraceId, "broadcast_start", {
            notificationId,
            sent_to: effectiveSentTo,
            loyalty_status: loyaltyStatusStored,
            notification_type,
            title: title?.slice(0, 80),
            activeUsersQueried: users.length,
            activePartnersQueried: partners.length,
        });

        const userTokenEntries = [];
        const partnerTokenEntries = [];

        if (effectiveSentTo === "all" || effectiveSentTo === "user") {
            users.forEach(userItem => {
                const token = getLatestFcmToken(userItem.device_id);
                const personal = greetByName(userName(userItem), description);
                if (token) {
                    userTokenEntries.push({
                        token,
                        user_id: userItem?.dataValues?.user_id,
                        partner_id: null,
                        notification_id: notificationId,
                        description: personal,
                    });
                }

                userLogs.push({
                    notification_id: notificationId,
                    user_id: userItem?.dataValues?.user_id,
                    image: imageUrl,
                    title,
                    description: personal,
                    status: "active",
                    date: new Date(),
                });
            });
        }

        if (effectiveSentTo === "all" || effectiveSentTo === "store") {
            partners.forEach(partnerItem => {
                const token = getLatestFcmToken(partnerItem.deviceId);
                const personal = greetByName(partnerName(partnerItem), description);
                if (token) {
                    partnerTokenEntries.push({
                        token,
                        user_id: null,
                        partner_id: partnerId(partnerItem),
                        notification_id: notificationId,
                        description: personal,
                    });
                }

                partnerLogs.push({
                    notification_id: notificationId,
                    partner_id: partnerId(partnerItem),
                    image: imageUrl,
                    title,
                    description: personal,
                    status: "active",
                    date: new Date(),
                });
            });
        }

        tokenArray = [...userTokenEntries, ...partnerTokenEntries];

        const crossListDuplicates = findDuplicateTokens(
            userTokenEntries,
            partnerTokenEntries
        );

        //Remove Duplicate Tokens
        const uniqueTokensMap = new Map();

        tokenArray.forEach(item => {
            if (!uniqueTokensMap.has(item.token)) {
                uniqueTokensMap.set(item.token, item);
            }
        });

        const beforeUniqueCount = tokenArray.length;
        tokenArray = uniqueTokenOnly(Array.from(uniqueTokensMap.values()));

        logPushDebug(pushTraceId, "broadcast_tokens_built", {
            userTokensWithDevice: userTokenEntries.length,
            partnerTokensWithDevice: partnerTokenEntries.length,
            crossListDuplicateTokens: crossListDuplicates.length,
            crossListDuplicates: summarizeRecipients(crossListDuplicates),
            beforeUniqueCount,
            afterUniqueCount: tokenArray.length,
            finalRecipients: summarizeRecipients(tokenArray),
            inAppUserLogsToInsert: userLogs.length,
            inAppPartnerLogsToInsert: partnerLogs.length,
        });

        const pushResult = await sendNotification(
            tokenArray,
            notificationId,
            pushTraceId
        );

        logPushDebug(pushTraceId, "broadcast_push_finished", {
            pushResult: pushResult || { note: "no_tokens_sent" },
        });

         /* ------------------------------------------
        STEP 4: Save Logs
        -------------------------------------------*/
        if (userLogs.length)
            await userDbController.app.addnotificationlogs_1(userLogs);

        if (partnerLogs.length)
            await userDbController.app.addnotificationlogspartner_1(partnerLogs);

        return {
            message: "Notification Sent Successfully",
            notification_id: notificationId,
            loyalty_status: loyaltyStatusStored,
            recipients: {
                users: userLogs.length,
                partners: partnerLogs.length,
                push_tokens: tokenArray.length,
            },
        };
    }

    /* ======================================================
                    SUBSCRIPTION NOTIFICATION
    =======================================================*/
    if (notification_type === "subscription") {

        const subscription = await adminDbController.app.getactivesubs(body);

        if (!subscription)
            return "There are no active subscription plans";

        const start_date = new Date(subscription.start_date);
        const end_date = new Date(subscription.end_date);

        const count = await adminDbController.app
            .getactivesubscriptioncount(body, start_date, end_date);

        if (count >= subscription.quantity)
            return "Notification Limit For This Store Already Reached";

        const store = await adminDbController.app.getstorebyid(store_id);

        const adminNotification =
            await adminDbController.app.addnotificationlogsadmin({
                store_id,
                notification_type,
                sent_to: "store",
                title,
                description,
                date: new Date(),
            });
        const notificationId = adminNotification.id;
        const pushTraceId = createPushTraceId("subscription");

        users.forEach((userItem) => {
            const token = getLatestFcmToken(userItem.device_id);
            const personal = greetByName(userName(userItem), description);
            if (token) {
                tokenArray.push({
                    token,
                    user_id: userItem?.dataValues?.user_id,
                    partner_id: null,
                    notification_id: notificationId,
                    description: personal,
                });
            }

            userLogs.push({
                notification_id: notificationId,
                user_id: userItem?.dataValues?.user_id,
                image: store?.images ? JSON.parse(store.images) : null,
                title,
                description: personal,
                status: "active",
                date: new Date(),
            });
        });

        await sendNotification(tokenArray, notificationId, pushTraceId);

        await userDbController.app.addnotificationlogs_1(userLogs);

        return "Notification Sent Successfully";
    }

    return "Invalid Notification Type";
}

/** True when sendAdminNotification() actually sent (it returns an object or the sent message). */
const wasSent = (result) =>
    (result && typeof result === "object") || result === SENT_MESSAGE;

/**
 * Send every scheduled notification whose time has come. Each row is claimed
 * (scheduled -> sending) before it is sent, so two servers never send it twice.
 */
export async function processDueScheduledNotifications() {
    const due = await Models.ScheduledAdminNotifications.findAll({
        where: { status: "scheduled", scheduled_at: { [Op.lte]: new Date() } },
        order: [["scheduled_at", "ASC"], ["id", "ASC"]],
        limit: 20,
    });

    for (const row of due) {
        const [claimed] = await Models.ScheduledAdminNotifications.update(
            { status: "sending" },
            { where: { id: row.id, status: "scheduled" } }
        );
        if (!claimed) continue;

        try {
            const result = await sendAdminNotification({
                notification_type: row.notification_type,
                sent_to: row.sent_to,
                title: row.title,
                description: row.description,
                store_id: row.store_id,
                loyaltyStatuses: row.loyalty_status ? row.loyalty_status.split(",") : [],
                imageUrl: row.image,
            });
            const sent = wasSent(result);
            await Models.ScheduledAdminNotifications.update(
                {
                    status: sent ? "sent" : "failed",
                    notification_id: result?.notification_id ?? null,
                    result_message: typeof result === "string" ? result : SENT_MESSAGE,
                    sent_at: new Date(),
                },
                { where: { id: row.id } }
            );
            console.log(`[Cron] Scheduled notification ${row.id}: ${sent ? "sent" : "not sent"}`);
        } catch (error) {
            console.error(`[Cron] Scheduled notification ${row.id} failed:`, error);
            await Models.ScheduledAdminNotifications.update(
                {
                    status: "failed",
                    result_message: String(error?.message || error).slice(0, 1000),
                    sent_at: new Date(),
                },
                { where: { id: row.id } }
            );
        }
    }
}
