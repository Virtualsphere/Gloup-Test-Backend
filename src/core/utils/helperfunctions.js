import require from "requirejs";
import * as Error from "../../core/errors/ErrorConstant.js";
import { PayloadCompiler } from "../../core/inc/access/PayloadCompiler.js";
import { authentications } from "../../core/utils/jwt.js";
import { NodeMailerfunction } from "../../core/utils/nodemailer.js";
import { messagingFunction } from "../../core/utils/msg91.js";
import { userDbController } from "../../core/database/Controller/userDbController.js";
import {
    persistNormalizedUserToken,
} from "../../core/utils/fcmTokenService.js";
import { sendPushNotification } from "../../core/utils/pushNotificationService.js";
import { adminDbController } from "../../core/database/Controller/AdminDbController.js";
import { runMonthlyPartnerReports } from "../../core/utils/monthlyReportWhatsapp.js";
import { sendBookingCancelledWhatsApp } from "../../core/utils/whatsappNotification.js";
import { withLeaderLock } from "./leaderLock.js";
import { reconcilePayments } from "../services/paymentReconciliation.js";
import { queueMode, enqueuePartnerInvoice } from "../queue/jobs.js";
import { sendPartnerInvoice } from "../queue/handlers/partnerInvoice.js";
import { processDueScheduledNotifications } from "../services/adminNotificationService.js";
import cron from 'node-cron';



export class helperfunction { }

helperfunction.validations = {
    updtaesubscription: async (body) => {
        try {
            const date = new Date();

            const getactivetabs = await userDbController.app.getactiveplans(date);
            const activesubs = await userDbController.app.deactivatesubs(date);

            for (const sub of getactivetabs) {
                if (sub.type === "range") {
                    await userDbController.app.updateaddress(sub.store_id);
                }
            }

            const activatediscounts = await userDbController.app.activatediscounts(date);

            const deactivatediscounts = await userDbController.app.deactivatesdiscounts(date);

        } catch (error) {
            //////console.log("🚀 ~ updtaesubscription: ~ error:", error)
            throw Error.SomethingWentWrong("Failed to update subscription");
        }
    },
    updatecopletionpercentage: async (data) => {
        try {
            const res = await userDbController.app.getcompletionpercentage(data);

            let percentage = 0
            const pending = []
            for (const item of res) {
                if (item.count != 0 && item.count != undefined && item.count != null) {
                    percentage += 16.66;
                } else {
                    pending.push(item.type);
                }
            }

            if (percentage > 98) {
                const res = await userDbController.app.updatecompletion_1(data);
            } else if (percentage < 98) {
                const res = await userDbController.app.updatecompletion(data);
            }


            return {
                percentage: percentage <= 98 ? percentage : 100,
                pending: pending
            }

        } catch (error) {
            ////console.log("🚀 ~ updatecopletionpercentage: ~ error:", error)
            throw Error.SomethingWentWrong("Failed to update completion percentage");
        }

    }

}




export class CronHelper {
    /**
     * Every job is wrapped in a Redis leader lock (`cronOnce`), so running the API on several
     * instances no longer repeats the job (and re-sends customer messages) once per instance.
     * Set RUN_CRON=false on API instances to keep schedulers off them entirely and run a single
     * scheduler instance instead.
     */
    static initCronJobs() {
        if (process.env.RUN_CRON === "false") {
            console.log("[cron] RUN_CRON=false: scheduled jobs are disabled on this instance");
            return;
        }
        this.scheduleSubscriptionUpdates();
        this.schedulePendingAppointmentExpiry();
        this.scheduleDailyPartnerInvoices();
        this.schedulePaymentReconciliation();
        this.scheduleCancelledBookingNotify();
        this.scheduleMonthlyPartnerReports();
        this.scheduleAdminNotifications();

        // Add other cron jobs here
    }

    /**
     * Run `fn` only if this instance wins the lock for this tick. The lock is held for `ttlMs`
     * (not released early), so pick a value below the schedule interval and above the run time.
     */
    static cronOnce(name, ttlMs, fn) {
        return withLeaderLock(name, ttlMs, fn, { release: false }).catch((error) => {
            console.error(`[cron] ${name} failed:`, error);
        });
    }

    // Every minute: send the admin's scheduled notifications whose time has
    // come (Notification > Add Notification > Schedule). Rows are claimed one by
    // one, so an overlapping run on another server never sends one twice.
    static scheduleAdminNotifications() {
        cron.schedule('* * * * *', async () => {
            await CronHelper.cronOnce("scheduled-admin-notifications", 50 * 1000, async () => {
                try {
                    await processDueScheduledNotifications();
                } catch (error) {
                    console.error("Error in scheduled admin notification cron:", error);
                }
            });
        }, {
            timezone: 'Asia/Kolkata'
        });
    }

    // On the 1st of each month: last month's report PDF to every salon over
    // WhatsApp (gloup_montly_invoice), production server only. The first run
    // is at 10:00 IST; the later ones retry failures, and salons already sent
    // are skipped (see runMonthlyPartnerReports).
    static scheduleMonthlyPartnerReports() {
        cron.schedule('0 10,12,15,18 1 * *', async () => {
            await CronHelper.cronOnce("monthly-partner-reports", 50 * 60 * 1000, async () => {
                try {
                    await runMonthlyPartnerReports();
                } catch (error) {
                    console.error("Error in monthly partner report cron:", error);
                }
            });
        }, {
            timezone: 'Asia/Kolkata'
        });
    }

    // Every day at 8:30 PM IST: generate each partner's invoice PDF for
    // today's bookings, upload it, and send it over WhatsApp
    // (gloup_partner_invoice template, via sendInvoiceViaWhatsApp).
    static scheduleDailyPartnerInvoices() {
        cron.schedule('30 20 * * *', async () => {
            await CronHelper.cronOnce("daily-partner-invoices", 3 * 60 * 60 * 1000, async () => {
                try {
                    const { partners, date } = await adminDbController.app.getInvoicePartnersToday();

                    let sent = 0;
                    let failed = 0;
                    let queued = 0;

                    for (const partner of partners) {
                        try {
                            if (queueMode() === "queue") {
                                // Worker renders the PDF; the deterministic job id makes a
                                // repeated run for the same partner/date a no-op.
                                await enqueuePartnerInvoice({ partner_id: partner.partner_id, date });
                                queued++;
                                continue;
                            }
                            const result = await sendPartnerInvoice({ partner_id: partner.partner_id, date });
                            if (result.sent) sent++; else failed++;
                        } catch (partnerError) {
                            failed++;
                            console.error(
                                `[Cron] Failed to send invoice for partner ${partner.partner_id}:`,
                                partnerError
                            );
                        }
                    }

                    console.log(`[Cron] Daily partner invoices: ${sent} sent, ${queued} queued, ${failed} failed/skipped (${date})`);
                } catch (error) {
                    console.error("Error in daily partner invoice cron:", error);
                }
            });
        }, {
            timezone: 'Asia/Kolkata'
        });
    }

    // Every 15 minutes: finalise payments Razorpay captured but we never recorded (lost webhook,
    // app killed after paying). See services/paymentReconciliation.js.
    static schedulePaymentReconciliation() {
        cron.schedule('*/15 * * * *', async () => {
            await CronHelper.cronOnce("payment-reconciliation", 10 * 60 * 1000, async () => {
                try {
                    const stats = await reconcilePayments();
                    if (stats.finalized || stats.topups || stats.errors) {
                        console.log("[Cron] Payment reconciliation:", JSON.stringify(stats));
                    }
                } catch (error) {
                    console.error("Error in payment reconciliation cron:", error);
                }
            });
        }, {
            timezone: 'Asia/Kolkata'
        });
    }

    static schedulePendingAppointmentExpiry() {
        cron.schedule('*/2 * * * *', async () => {
            await CronHelper.cronOnce("pending-appointment-expiry", 90 * 1000, async () => {
                try {
                    const expiredCount = await userDbController.app.expirePendingAppointments();
                    if (expiredCount > 0) {
                        console.log(`[Cron] Released ${expiredCount} expired pending appointment(s)`);
                    }
                } catch (error) {
                    console.error("Error in pending appointment expiry cron:", error);
                }
            });
        }, {
            timezone: 'Asia/Kolkata'
        });
    }

    // A rejected refund request cancels the booking, but the customer-facing
    // "booking cancelled" WhatsApp (gloup_booking_cancel) is held back 10
    // minutes (refund_requests.cancel_notify_at, set in updaterequest()) so
    // an admin has time to correct a mis-click. Re-querying status = 'rejected'
    // here means anything that moves the row off 'rejected' in that window
    // silently cancels the pending send — no separate "undo" plumbing needed.
    static scheduleCancelledBookingNotify() {
        cron.schedule('*/2 * * * *', async () => {
            await CronHelper.cronOnce("cancelled-booking-notify", 90 * 1000, async () => {
                try {
                    const due = await adminDbController.app.getDueCancelBookingNotifications();
                    for (const row of due) {
                        try {
                            // Only mark sent when MSG91 accepted it; a failed send
                            // stays due and is retried on the next run (for up to
                            // a day — see getDueCancelBookingNotifications).
                            const sent = await sendBookingCancelledWhatsApp(row.appointment_id);
                            if (!sent) {
                                console.warn(`[Cron] Cancel-booking WhatsApp not sent for refund request ${row.id}, will retry`);
                                continue;
                            }
                            await adminDbController.app.markCancelNotificationSent(row.id);
                        } catch (rowError) {
                            console.error(
                                `[Cron] Failed to send cancel-booking WhatsApp for refund request ${row.id}:`,
                                rowError
                            );
                        }
                    }
                } catch (error) {
                    console.error("Error in cancelled-booking notify cron:", error);
                }
            });
        }, {
            timezone: 'Asia/Kolkata'
        });
    }

    static scheduleSubscriptionUpdates() {
        cron.schedule('0 0 * * *', async () => {
            await CronHelper.cronOnce("midnight-appointment-reminders", 30 * 60 * 1000, async () => {
                try {
                    const datelimit = new Date().toISOString().split('T')[0];
                    const todayorders = await userDbController.app.gettodayorders(datelimit);

                    if (todayorders.length === 0) return;

                    for (const order of todayorders) {
                        if (!order.device_id || !order.user_id) continue;

                        const token = await persistNormalizedUserToken(
                            order.user_id,
                            order.device_id
                        );
                        if (!token) continue;

                        const storeName = order.name || "your salon";

                        await sendPushNotification({
                            dedupeKey: `cron:appointment:${datelimit}:${order.user_id}`,
                            recipients: [{ token, user_id: order.user_id }],
                            title: "Hey You Have an Appointment Today",
                            body: `Your Booking with ${storeName} has been confirmed`,
                            collapseKey: `cron_${datelimit}_${order.user_id}`,
                            persistLogs: false,
                        });
                    }

                } catch (error) {
                    console.error("Error in cron job:", error);
                }
            });
        }, {
            timezone: 'Asia/Kolkata'
        });
    }
}


