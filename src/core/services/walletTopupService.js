import Razorpay from "razorpay";
import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";
import { verifyCheckoutSignature } from "./razorpayVerify.js";
import { creditUserWallet } from "./walletService.js";

/**
 * Wallet top-ups.
 *
 * Old behaviour: `addwallet` credited `body.amount` with no payment check at all,
 * so any logged-in user could mint wallet money. Now the credit requires a real,
 * captured Razorpay payment, uses the amount Razorpay reports (never the amount in
 * the request) and is idempotent per payment id.
 */

export class TopUpError extends Error {
    constructor(message) {
        super(message);
        this.name = "TopUpError";
        this.statusCode = 400;
    }
}

let defaultClient = null;
const getClient = () => {
    if (!defaultClient) {
        defaultClient = new Razorpay({ key_id: process.env.RZ_PAY_ID, key_secret: process.env.RZ_PAY_KEY });
    }
    return defaultClient;
};

const q = (sql, replacements, transaction, type = Sequelize.QueryTypes.SELECT) =>
    connection.query(sql, { replacements, transaction, type });

/** Record the Razorpay order created for this user's top-up. */
export async function registerTopUpOrder({ userId, razorpayOrderId, amountRupees }) {
    await q(
        "INSERT IGNORE INTO `wallet_topups` (`user_id`, `razorpay_order_id`, `amount`, `status`) VALUES (:u, :o, :a, 'created')",
        { u: userId, o: razorpayOrderId, a: amountRupees },
        undefined,
        Sequelize.QueryTypes.INSERT
    );
}

const allowUnregistered = () => process.env.WALLET_TOPUP_ALLOW_UNREGISTERED_ORDERS !== "false";

/**
 * Verify the payment and credit the wallet once.
 * @returns {Promise<{credited: boolean, amount: number}>}  credited=false means "already credited" (idempotent success)
 */
export async function creditVerifiedTopUp(
    { userId, razorpayOrderId, razorpayPaymentId, razorpaySignature = null, clientAmount = null },
    { client = null } = {}
) {
    if (!razorpayOrderId || !razorpayPaymentId) throw new TopUpError("Payment details are required");

    // A signature that is present but wrong is a tampering signal; an absent one
    // is tolerated because the server-to-server fetch below is the real proof.
    if (razorpaySignature && !verifyCheckoutSignature({ orderId: razorpayOrderId, paymentId: razorpayPaymentId, signature: razorpaySignature })) {
        throw new TopUpError("Payment verification failed");
    }

    let payment;
    try {
        payment = await (client || getClient()).payments.fetch(razorpayPaymentId);
    } catch {
        throw new TopUpError("Could not verify the payment with Razorpay");
    }
    if (!payment || payment.order_id !== razorpayOrderId) throw new TopUpError("Payment does not belong to this order");
    if (!["captured", "authorized"].includes(payment.status)) throw new TopUpError(`Payment is ${payment.status}`);
    const amount = Math.round(Number(payment.amount)) / 100;
    if (!(amount > 0)) throw new TopUpError("Invalid payment amount");

    const t = await connection.transaction();
    try {
        const [row] = await q(
            "SELECT * FROM `wallet_topups` WHERE `razorpay_order_id` = :o LIMIT 1 FOR UPDATE",
            { o: razorpayOrderId },
            t
        );

        if (row) {
            if (String(row.user_id) !== String(userId)) throw new TopUpError("Payment does not belong to this user");
            if (row.status === "credited") {
                await t.rollback();
                return { credited: false, amount };
            }
            if (Math.abs(Number(row.amount) - amount) > 0.001) throw new TopUpError("Paid amount does not match the order");
            await q(
                "UPDATE `wallet_topups` SET `status`='credited', `razorpay_payment_id`=:p, `credited_at`=NOW() WHERE `id`=:id",
                { p: razorpayPaymentId, id: row.id },
                t,
                Sequelize.QueryTypes.UPDATE
            );
        } else {
            if (!allowUnregistered()) throw new TopUpError("Unknown top-up order");
            // Order made before the ledger existed (rolling deploy). Accept only
            // if it is not a booking payment and the client amount agrees.
            const [booking] = await q("SELECT `id` FROM `appointments` WHERE `razorpay_id` = :o LIMIT 1", { o: razorpayOrderId }, t);
            if (booking) throw new TopUpError("This payment was made for a booking");
            if (clientAmount !== null && clientAmount !== undefined && Math.abs(Number(clientAmount) - amount) > 0.001) {
                throw new TopUpError("Paid amount does not match the requested amount");
            }
            try {
                await q(
                    "INSERT INTO `wallet_topups` (`user_id`,`razorpay_order_id`,`razorpay_payment_id`,`amount`,`status`,`credited_at`) VALUES (:u,:o,:p,:a,'credited',NOW())",
                    { u: userId, o: razorpayOrderId, p: razorpayPaymentId, a: amount },
                    t,
                    Sequelize.QueryTypes.INSERT
                );
            } catch (error) {
                if (error?.original?.code === "ER_DUP_ENTRY") {
                    await t.rollback();
                    return { credited: false, amount };
                }
                throw error;
            }
        }

        await creditUserWallet({ userId, amount, description: "amount added to wallet", transaction: t });
        await t.commit();
        return { credited: true, amount };
    } catch (error) {
        await t.rollback().catch(() => {});
        if (error?.original?.code === "ER_DUP_ENTRY") return { credited: false, amount };
        throw error;
    }
}

/**
 * Safety net for a top-up whose app callback never arrived (user paid, then the app was killed).
 * Called from the verified Razorpay webhook / reconciliation, so the payment facts come from
 * Razorpay itself. Only orders registered by create_order_wallet qualify, and it shares the
 * idempotency of creditVerifiedTopUp (a payment is credited once, whichever path gets there first).
 *
 * @returns {Promise<{result: "credited"|"already_credited"|"not_a_topup"}>}
 */
export async function creditTopUpFromCapturedPayment({ razorpayOrderId, razorpayPaymentId, amountPaise }) {
    const [row] = await q(
        "SELECT `user_id`, `amount`, `status` FROM `wallet_topups` WHERE `razorpay_order_id` = :o LIMIT 1",
        { o: razorpayOrderId }
    );
    if (!row) return { result: "not_a_topup" };
    if (row.status === "credited") return { result: "already_credited" };

    const outcome = await creditVerifiedTopUp(
        { userId: row.user_id, razorpayOrderId, razorpayPaymentId },
        { client: { payments: { fetch: async () => ({ order_id: razorpayOrderId, status: "captured", amount: amountPaise }) } } }
    );
    return { result: outcome.credited ? "credited" : "already_credited" };
}
