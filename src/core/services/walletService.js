import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";
import * as Models from "../database/models/index.js";
import { invalidateUserCacheAfter } from "../utils/userCache.js";

/**
 * Atomic wallet operations.
 *
 * Why this exists: the old code read the balance, did the maths in JavaScript
 * and wrote the result back (`wallet: parseInt(x)`). Two concurrent requests
 * overwrote each other (lost money) and `parseInt` dropped the paise. Every
 * change here is a single guarded UPDATE, so the database serialises it.
 *
 * All functions take an optional Sequelize `transaction` so the money movement
 * commits or rolls back together with the booking / refund it belongs to.
 */

/**
 * Short wallet history line, "Paid · Kutz & Kurls · GLU-5622": the app shows the
 * first two parts as the title and the booking number under it.
 */
export async function walletBookingLabel(kind, storeId, bookingId, transaction) {
    let name = "";
    try {
        const rows = await connection.query("SELECT `name` FROM `Store` WHERE `id` = :id", {
            replacements: { id: storeId },
            type: Sequelize.QueryTypes.SELECT,
            transaction,
        });
        name = String(rows?.[0]?.name || "").trim();
    } catch (_) {
        // The history line is cosmetic; never fail a payment over it.
    }
    return [kind, name, `GLU-${bookingId}`].filter(Boolean).join(" · ");
}

export class InsufficientFundsError extends Error {
    constructor(message = "Insufficient wallet balance") {
        super(message);
        this.name = "InsufficientFundsError";
        this.statusCode = 400;
    }
}

/** Rupees to a 2-decimal number; throws on anything that is not a positive finite amount. */
export function toMoney(amount) {
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
        throw new RangeError(`Invalid money amount: ${amount}`);
    }
    return Math.round(n * 100) / 100;
}

const affectedRows = (result) => {
    // Sequelize raw UPDATE: [undefined, affectedRows] on mysql.
    if (Array.isArray(result)) return Number(result[1] ?? result[0] ?? 0);
    return Number(result ?? 0);
};

const run = (sql, replacements, transaction) =>
    connection.query(sql, { replacements, transaction, type: Sequelize.QueryTypes.UPDATE });

async function writeUserLedger({ userId, amount, type, description }, transaction) {
    if (!description) return;
    await Models.user_transaction_logs.create(
        { user_id: userId, transaction_amount: amount, type, description, date: new Date() },
        { transaction }
    );
}

/** Add money to a user's wallet. Always succeeds for an existing user. */
export async function creditUserWallet({ userId, amount, description, transaction }) {
    const value = toMoney(amount);
    const result = await run(
        "UPDATE `User` SET `wallet` = IFNULL(`wallet`, 0) + :amt WHERE `id` = :id",
        { amt: value, id: userId },
        transaction
    );
    if (affectedRows(result) !== 1) throw new Error(`creditUserWallet: user ${userId} not found`);
    await writeUserLedger({ userId, amount: value, type: "credit", description }, transaction);
    await invalidateUserCacheAfter(transaction, userId);
    return value;
}

/** Remove money. Throws InsufficientFundsError (and changes nothing) if the balance is too low. */
export async function debitUserWallet({ userId, amount, description, transaction }) {
    const value = toMoney(amount);
    const result = await run(
        "UPDATE `User` SET `wallet` = `wallet` - :amt WHERE `id` = :id AND IFNULL(`wallet`, 0) >= :amt",
        { amt: value, id: userId },
        transaction
    );
    if (affectedRows(result) !== 1) throw new InsufficientFundsError();
    await writeUserLedger({ userId, amount: value, type: "debit", description }, transaction);
    await invalidateUserCacheAfter(transaction, userId);
    return value;
}

/**
 * Debit up to `maxAmount` (or the whole balance when omitted) and return what
 * was actually taken. Used when a booking is paid partly from the wallet.
 * Runs under a row lock, in its own transaction unless one is supplied.
 */
export async function debitUpToUserWallet({ userId, maxAmount = Infinity, description, transaction }) {
    const own = !transaction;
    const t = transaction || (await connection.transaction());
    try {
        const [rows] = await connection.query("SELECT `wallet` FROM `User` WHERE `id` = :id FOR UPDATE", {
            replacements: { id: userId },
            transaction: t,
        });
        if (!rows.length) throw new Error(`debitUpToUserWallet: user ${userId} not found`);
        const balance = Math.max(0, Number(rows[0].wallet) || 0);
        const taken = Math.round(Math.min(balance, maxAmount) * 100) / 100;
        if (taken > 0) {
            await run("UPDATE `User` SET `wallet` = `wallet` - :amt WHERE `id` = :id", { amt: taken, id: userId }, t);
            await writeUserLedger({ userId, amount: taken, type: "debit", description }, t);
        }
        await invalidateUserCacheAfter(t, userId);
        if (own) await t.commit();
        return taken;
    } catch (error) {
        if (own) await t.rollback();
        throw error;
    }
}

/** Credit a salon's payout wallet (Store.wallet_remaining). */
export async function creditStoreWallet({ storeId, amount, transaction }) {
    const value = toMoney(amount);
    const result = await run(
        "UPDATE `Store` SET `wallet_remaining` = IFNULL(`wallet_remaining`, 0) + :amt WHERE `id` = :id",
        { amt: value, id: storeId },
        transaction
    );
    if (affectedRows(result) !== 1) throw new Error(`creditStoreWallet: store ${storeId} not found`);
    return value;
}

/**
 * Debit a salon's payout wallet (admin payout). Guarded, so the balance can
 * never go negative. Returns the balance before and after.
 */
export async function debitStoreWallet({ storeId, amount, transaction }) {
    const value = toMoney(amount);
    const own = !transaction;
    const t = transaction || (await connection.transaction());
    try {
        const [rows] = await connection.query(
            "SELECT `wallet_remaining` FROM `Store` WHERE `id` = :id FOR UPDATE",
            { replacements: { id: storeId }, transaction: t }
        );
        if (!rows.length) throw new Error(`debitStoreWallet: store ${storeId} not found`);
        const before = Number(rows[0].wallet_remaining) || 0;
        if (before < value) throw new InsufficientFundsError("Amount exceeds wallet balance");
        await run(
            "UPDATE `Store` SET `wallet_remaining` = `wallet_remaining` - :amt WHERE `id` = :id",
            { amt: value, id: storeId },
            t
        );
        if (own) await t.commit();
        return { before, after: Math.round((before - value) * 100) / 100 };
    } catch (error) {
        if (own) await t.rollback();
        throw error;
    }
}
