import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";

/**
 * Ledger of processed webhook deliveries (table payment_webhook_events).
 *
 * claimWebhookEvent() decides what to do with a delivery:
 *   "new"         first time (or a retry of a failed / abandoned one): process it
 *   "processed"   already handled successfully: acknowledge without running again
 *   "in_progress" another delivery of the same event is being handled right now
 */

// A delivery that has been "processing" longer than this is presumed dead (process crashed).
export const STALE_PROCESSING_SECONDS = 60;

const q = (sql, replacements, transaction, type = Sequelize.QueryTypes.SELECT) =>
    connection.query(sql, { replacements, transaction, type });

export async function claimWebhookEvent({ eventId, event }) {
    try {
        await q(
            "INSERT INTO `payment_webhook_events` (`event_id`, `event`, `status`, `attempts`) VALUES (:eventId, :event, 'processing', 1)",
            { eventId, event },
            undefined,
            Sequelize.QueryTypes.INSERT
        );
        return { state: "new", attempts: 1 };
    } catch (error) {
        if (error?.original?.code !== "ER_DUP_ENTRY") throw error;
    }

    // Seen before. Serialise concurrent duplicates on the row.
    const t = await connection.transaction();
    try {
        const [row] = await q(
            "SELECT `status`, `attempts`, TIMESTAMPDIFF(SECOND, `updated_at`, NOW()) AS idle FROM `payment_webhook_events` WHERE `event_id` = :eventId FOR UPDATE",
            { eventId },
            t
        );
        if (row.status === "processed") {
            await t.commit();
            return { state: "processed", attempts: Number(row.attempts) };
        }
        if (row.status === "processing" && Number(row.idle) < STALE_PROCESSING_SECONDS) {
            await t.commit();
            return { state: "in_progress", attempts: Number(row.attempts) };
        }
        await q(
            "UPDATE `payment_webhook_events` SET `status` = 'processing', `attempts` = `attempts` + 1, `updated_at` = NOW() WHERE `event_id` = :eventId",
            { eventId },
            t,
            Sequelize.QueryTypes.UPDATE
        );
        await t.commit();
        return { state: "new", attempts: Number(row.attempts) + 1 };
    } catch (error) {
        await t.rollback().catch(() => {});
        throw error;
    }
}

export async function markWebhookProcessed(eventId) {
    await q(
        "UPDATE `payment_webhook_events` SET `status` = 'processed', `processed_at` = NOW(), `last_error` = NULL WHERE `event_id` = :eventId",
        { eventId },
        undefined,
        Sequelize.QueryTypes.UPDATE
    );
}

export async function markWebhookFailed(eventId, error) {
    await q(
        "UPDATE `payment_webhook_events` SET `status` = 'failed', `last_error` = :message WHERE `event_id` = :eventId",
        { eventId, message: String(error?.stack || error?.message || error).slice(0, 4000) },
        undefined,
        Sequelize.QueryTypes.UPDATE
    );
}

/** Housekeeping: drop old ledger rows (the ledger only needs to outlive Razorpay's retry window). */
export async function pruneWebhookEvents(days = 30, limit = 5000) {
    await q(
        "DELETE FROM `payment_webhook_events` WHERE `received_at` < NOW() - INTERVAL :days DAY AND `status` = 'processed' LIMIT :limit",
        { days, limit },
        undefined,
        Sequelize.QueryTypes.DELETE
    );
}
