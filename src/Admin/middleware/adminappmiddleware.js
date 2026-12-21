import require from "requirejs";
import * as Error from "../../core/errors/ErrorConstant.js";
import { ApplicationError } from "../../core/errors/ApplicationError.js";
import { PayloadCompiler } from "../../core/inc/access/PayloadCompiler.js";
import { authentications } from "../../core/utils/jwt.js";
import { NodeMailerfunction } from "../../core/utils/nodemailer.js";
import { messagingFunction } from "../../core/utils/msg91.js";
var CryptoJS = require("crypto-js");
import dotenv from "dotenv";
import { adminDbController } from "../../core/database/Controller/AdminDbController.js";
import { connection } from "../../core/database/connection.js";
import { debitStoreWallet, InsufficientFundsError } from "../../core/services/walletService.js";
import { userDbController } from "../../core/database/Controller/userDbController.js";
import { addbanner, addcategory, deletecategory, getallcategory, getallcoupons, getallsubscription, getBookings, getBookingsDetails, getrefundrequests, updateuser, getBookingsDetailsById, downloadBookingPDF, getallpartner } from "../controller/adminappcontroller.js";
import { partnerDbController } from "../../core/database/Controller/partnerDbController.js";
import {
    buildUsersExcelBuffer,
    parseUsersFromExcel,
    parseServicesFromExcel
} from "../../core/utils/excelParser.js";
import {
    getLatestFcmToken,
    uniqueTokenOnly,
} from "../../core/utils/fcmTokenService.js";
import {
    hashNotificationContent,
    sendPushNotification,
} from "../../core/utils/pushNotificationService.js";
import {
    sendMarketingBroadcast,
    sendVideoMarketingBroadcast,
    sendBookingRefundWhatsApp,
    sendBookingCancelledWhatsApp,
} from "../../core/utils/whatsappNotification.js"
import {
    createPushTraceId,
    findDuplicateTokens,
    logPushDebug,
    summarizeRecipients,
} from "../../core/utils/pushDebug.js";
import { admin } from "../../core/database/models/Admin.js";
import Razorpay from "razorpay";
import { uploadToS3, S3upload } from "../../core/utils/s3/s3Upload.js";
import { deriveStoreTypeFromServiceNames } from "../../core/utils/storeGenderFilter.js";
import redisClient from "../../core/database/redisClient.js";
import { isWalletPaid } from "../../core/utils/refunds.js";
import { RefundError, checkRazorpayRefund, refundToWallet, startRazorpayRefund } from "../../core/services/bookingRefundService.js";

dotenv.config();


// sendBulkUserPushV2: most users one send may target.
const BULK_PUSH_MAX_USERS = 5000;

const BANNER_PLACES = ["user", "partner", "web"];
const BANNER_TYPES = ["main", "sub", "sub2"];

/**
 * The Banner V2 fields of an add / update request (multipart, so every value
 * arrives as a string). Only keys present in `body` are returned, so an
 * update leaves the rest alone. "" clears a date or the colour.
 * Throws BadRequest on a bad date, colour or an end before the start.
 */
function bannerFields(body = {}) {
    const fields = {};
    const has = (key) => body[key] !== undefined;
    const text = (value, max) => String(value ?? "").trim().slice(0, max) || null;
    const date = (key) => {
        const value = String(body[key] ?? "").trim();
        if (!value) return null;
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) throw Error.BadRequest(`Invalid ${key.replace("_", " ")}`);
        return parsed;
    };

    if (has("name")) fields.name = text(body.name, 120);
    if (has("description")) fields.description = text(body.description, 255);
    if (has("start_date")) fields.start_date = date("start_date");
    if (has("end_date")) fields.end_date = date("end_date");
    if (fields.start_date && fields.end_date && fields.end_date < fields.start_date) {
        throw Error.BadRequest("The end date is before the start date");
    }
    if (has("sort_order")) {
        const order = Number.parseInt(body.sort_order, 10);
        fields.sort_order = Number.isFinite(order) ? order : 0;
    }
    if (has("color")) {
        const color = String(body.color ?? "").trim();
        if (color && !/^#[0-9a-f]{6}$/i.test(color)) throw Error.BadRequest("Colour must look like #1A2B3C");
        fields.color = color || null;
    }
    return fields;
}

const SALON_CLASSIFICATIONS = ["A", "B"];
const GLOUP_OFFER_STATUSES = ["gloup_offer", "non_gloup_offer"];
const OWNERSHIP_TYPES = ["owner_operated", "employee_operated", "franchise", "multi_branch"];
const WEEK_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/**
 * The Edit Salon V2 profile fields of an /editpartner request (multipart, so
 * every value is a string; "" clears a field). Only keys present in `body`
 * are returned, so the classic Edit Salon modal, which doesn't send them,
 * leaves them alone. Working hours / days are display-only (admin form).
 *
 * Returns { storeProfile, amenityIds }; amenityIds is undefined unless the
 * request sent `amenities` (a JSON array of Aminities ids; anything that
 * isn't an id, such as "other", is ignored).
 * Throws BadRequest on a value the form can't send.
 */
function storeProfileFields(body = {}) {
    const storeProfile = {};
    const has = (key) => body[key] !== undefined;
    const raw = (key) => String(body[key] ?? "").trim();
    const bad = (label) => { throw Error.BadRequest(`Invalid ${label}`); };
    const text = (key, max) => raw(key).slice(0, max) || null;
    const oneOf = (key, allowed, label, value = raw(key)) => {
        if (!value) return null;
        return allowed.includes(value) ? value : bad(label);
    };
    const bool = (key, label) => {
        const value = raw(key).toLowerCase();
        if (!value) return null;
        if (["true", "1", "yes"].includes(value)) return true;
        if (["false", "0", "no"].includes(value)) return false;
        return bad(label);
    };
    const count = (key, label) => {
        const value = raw(key);
        if (!value) return null;
        return /^\d{1,6}$/.test(value) ? Number(value) : bad(label);
    };
    const time = (key, label) => {
        const value = raw(key);
        if (!value) return null;
        return /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value) ? value.slice(0, 5) : bad(label);
    };
    const list = (key, label) => {
        const value = raw(key);
        if (!value) return [];
        try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed : bad(label);
        } catch {
            return bad(label);
        }
    };

    if (has("owner_name")) storeProfile.owner_name = text("owner_name", 120);
    if (has("salon_classification")) {
        storeProfile.salon_classification = oneOf(
            "salon_classification", SALON_CLASSIFICATIONS, "salon classification", raw("salon_classification").toUpperCase()
        );
    }
    if (has("gloup_offer_status")) storeProfile.gloup_offer_status = oneOf("gloup_offer_status", GLOUP_OFFER_STATUSES, "GloUp offer status");
    if (has("ownership_type")) storeProfile.ownership_type = oneOf("ownership_type", OWNERSHIP_TYPES, "ownership type");
    if (has("uses_computer")) storeProfile.uses_computer = bool("uses_computer", "uses computer value");
    if (has("uses_billing_software")) storeProfile.uses_billing_software = bool("uses_billing_software", "uses billing software value");
    if (has("billing_software_name")) storeProfile.billing_software_name = text("billing_software_name", 100);
    if (has("opening_date")) {
        const value = raw("opening_date");
        if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime()))) {
            bad("opening date");
        }
        storeProfile.opening_date = value || null;
    }
    if (has("chair_count")) storeProfile.chair_count = count("chair_count", "chair count");
    if (has("employee_count")) storeProfile.employee_count = count("employee_count", "employee count");
    if (has("opening_time")) storeProfile.opening_time = time("opening_time", "opening time");
    if (has("closing_time")) storeProfile.closing_time = time("closing_time", "closing time");
    if (storeProfile.opening_time && storeProfile.closing_time && storeProfile.closing_time <= storeProfile.opening_time) {
        throw Error.BadRequest("The closing time must be after the opening time");
    }
    if (has("working_days")) {
        const days = list("working_days", "working days").map((d) => String(d).slice(0, 3).toLowerCase());
        storeProfile.working_days = WEEK_DAYS.filter((d) => days.includes(d));
    }
    if (has("amenities_other")) storeProfile.amenities_other = text("amenities_other", 255);
    if (has("notes")) storeProfile.notes = text("notes", 5000);

    const amenityIds = has("amenities")
        ? [...new Set(list("amenities", "amenities").map(Number).filter((n) => Number.isInteger(n) && n > 0))]
        : undefined;

    return { storeProfile, amenityIds };
}

const razorpay = new Razorpay({
    key_id: process.env.RZ_PAY_ID,
    key_secret: process.env.RZ_PAY_KEY
});

/** Resolve Store.store_type from ServicesProvidedFor IDs (admin gender UI). */
async function resolveStoreTypeFromServicesProvidedFor(ids = []) {
    if (!Array.isArray(ids) || ids.length === 0) return null;
    const rows = await partnerDbController.Models.ServicesProvidedFor.findAll({
        where: { id: ids },
        attributes: ["id", "name"],
        raw: true,
    });
    return deriveStoreTypeFromServiceNames(rows.map((r) => r.name));
}

/** Bust nearby/salon list caches so gender changes show immediately. */
async function invalidateSalonListCaches() {
    try {
        if (!redisClient?.isOpen && !redisClient?.isReady) return;
        const patterns = ["nearby_v6_*", "salons_v8_*"];
        for (const pattern of patterns) {
            for await (const key of redisClient.scanIterator({
                MATCH: pattern,
                COUNT: 100,
            })) {
                await redisClient.del(key);
            }
        }
    } catch (err) {
        console.log("invalidateSalonListCaches:", err?.message || err);
    }
}

export class Adminappmiddleware { }

Adminappmiddleware.app = {
    getallusers: async ({ body, user }) => {
        try {
            const users = await adminDbController.app.getallusers(body);
            if (users != null && users != undefined && Object.keys(users).length != 0) {
                return users;
            } else {
                throw Error.NotFound("No Users Found");
            }
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to fetch users");
        }
    },
    getallnotification: async ({ body, user }) => {
        try {
            const user = await adminDbController.app.getadminnotification(body);
            if (user != null && user != undefined && Object.keys(user).length != 0) {
                return user;
            } else {
                throw Error.NotFound("No Notifications Found");
            }
        } catch (error) {
            //////console.log("🚀 ~ getallnotification:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch notifications");
        }
    },
    getLoyaltyStatusCounts: async () => {
        try {
            return await adminDbController.app.getLoyaltyStatusCounts();
        } catch (error) {
            if (error?.code) throw error;
            throw Error.SomethingWentWrong("Failed to fetch loyalty status counts");
        }
    },
    updatecoupons: async ({ body, user }) => {
        try {



        } catch (error) {
            throw Error.SomethingWentWrong("Failed to update coupons");
        }
    },
    getallsubscription: async ({ body, user }) => {
        try {
            const subscriptions = await adminDbController.app.getallsubscription(body);
            if (subscriptions != null && subscriptions != undefined && Object.keys(subscriptions).length != 0) {
                return subscriptions;
            }
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to fetch subscriptions");
        }
    },
    getdashboard: async ({ body, user }) => {
        try {
            const year = new Date().getFullYear();

            // Client's "go live" cutoff — revenue/sales-count/bookings/etc.
            // only count activity on/after this date (null = all-time).
            // NOT applied to gettotalusers/gettotalpartner/getfirstbookingusers/
            // getCustomerFunnel, which reflect lifetime
            // user status and have no signup date to filter on.
            const dashboardSettings = await adminDbController.app.getDashboardSettings();
            const dataStartDate = dashboardSettings?.dashboard_data_start_date || null;

            const gettotalusers = await adminDbController.app.gettotalusers(body);
            const getfirstbookingusers = await adminDbController.app.getfirstbookingusers(body);
            const gettotalpartner = await adminDbController.app.gettotalpartner();

            const gettotalsales = await adminDbController.app.getotalsales({ ...body, dataStartDate });

            const totalsalescount = await adminDbController.app.getotalsalescount({ ...body, dataStartDate });

            const avearageordervalue = await adminDbController.app.getaverageordervalue({ ...body, dataStartDate });

            const topsalloons = await adminDbController.app.gettopsaloons({ ...body, dataStartDate });

            const getsalesbycategory = await adminDbController.app.getsalesbycategory({ ...body, dataStartDate });

            const getgendersales = await adminDbController.app.getgendersales({ ...body, dataStartDate });
            const salesbycategory = getsalesbycategory.map((item) => {
                return {
                    category: item.category_name,
                    total_sales: item.total_sales,
                }
            })

            const activebookingstoday = await adminDbController.app.getactivebookingstoday(body);

            const cancelledrefundedorders = await adminDbController.app.getcancelledrefundedorders({ ...body, dataStartDate });

            const customerFunnel = await adminDbController.app.getCustomerFunnel(body);
            const avgDaysBetweenVisits = await adminDbController.app.getAvgDaysBetweenVisits({ ...body, dataStartDate });
            const avgClv = await adminDbController.app.getCustomerLifetimeValue({ ...body, dataStartDate });
            const repeatBookingRateByMonth = await adminDbController.app.getRepeatBookingRateByMonth({ ...body, dataStartDate });
            const dashboardTrends = await adminDbController.app.getDashboardTrends({ ...body, dataStartDate });

            const monthlyRevenueResult = await adminDbController.app.getmonthlysales({ year, dataStartDate });
            //console.log("🚀 ~ getdashboard:async ~ monthlyRevenueResult:", monthlyRevenueResult)

            const revenueMap = new Map(
                monthlyRevenueResult.map(item => [item.month, parseFloat(item.total_sales)])
            );
            const categories = [];
            const seriesData = [];

            for (let month = 1; month <= 12; month++) {
                const monthString = String(month).padStart(2, '0');
                const yearMonthKey = `${year}-${monthString}`;
                categories.push(yearMonthKey);
                seriesData.push(revenueMap.get(yearMonthKey) || 0);
            }

            const processedMonthlyRevenue = {
                categories: categories,
                series: [{
                    name: "Revenue",
                    data: seriesData
                }]
            };

            const result = {
                total_users: gettotalusers,
                first_booking_users: getfirstbookingusers,
                total_partners: gettotalpartner,
                total_sales: gettotalsales,
                average_order_value: avearageordervalue,
                top_saloons: topsalloons,
                sales_by_category: salesbycategory,
                monthly_revenue: processedMonthlyRevenue,
                total_sales_count: totalsalescount,
                totalgendersales: getgendersales,
                active_bookings_today: activebookingstoday,
                // Paid-and-cancelled + refunded bookings; failed checkouts are not counted.
                cancelled_refunded_orders: cancelledrefundedorders.total,
                cancelled_orders: cancelledrefundedorders.cancelled,
                refunded_orders: cancelledrefundedorders.refunded,
                top_salon: topsalloons?.[0] || null,
                customer_funnel: {
                    stages: customerFunnel.stages,
                    avg_bookings_per_user: customerFunnel.avg_bookings_per_user,
                    avg_days_between_visits: avgDaysBetweenVisits,
                    avg_order_value: avearageordervalue,
                    avg_clv: avgClv,
                },
                repeat_booking_rate_by_month: repeatBookingRateByMonth,
                dashboard_trends: dashboardTrends,
                dashboard_data_start_date: dataStartDate,
            }

            return result;
        } catch (error) {
            //console.log("🚀 ~ getdashboard:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch dashboard data");
        }
    },

    updateDashboardDataStartDate: async ({ body }) => {
        try {
            return await adminDbController.app.updateDashboardDataStartDate(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to update dashboard data start date");
        }
    },

    getUsersListV2: async ({ body }) => {
        try {
            return await adminDbController.app.getUsersListV2(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch users");
        }
    },

    getUsersSummaryV2: async ({ body }) => {
        try {
            return await adminDbController.app.getUsersSummaryV2(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch users summary");
        }
    },

    getUserProfileV2: async ({ body }) => {
        try {
            return await adminDbController.app.getUserProfileV2(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch user profile");
        }
    },

    getUserActivityV2: async ({ body }) => {
        try {
            return await adminDbController.app.getUserActivityV2(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch user activity");
        }
    },

    getUserOffersV2: async ({ body }) => {
        try {
            return await adminDbController.app.getUserOffersV2(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch user offers");
        }
    },

    getBookingsListV2: async ({ body }) => {
        try {
            return await adminDbController.app.getBookingsListV2(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch bookings");
        }
    },

    getBookingsSummaryV2: async ({ body }) => {
        try {
            return await adminDbController.app.getBookingsSummaryV2(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch bookings summary");
        }
    },

    getTopSalonsByDateRange: async ({ body }) => {
        try {
            return await adminDbController.app.getTopSalonsByDateRange(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch top salons");
        }
    },

    getFreeBookingLimit: async () => {
        try {
            return await adminDbController.app.getFreeBookingLimit();
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch free booking limit");
        }
    },

    updateFreeBookingLimit: async ({ body }) => {
        try {
            return await adminDbController.app.updateFreeBookingLimit(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to update free booking limit");
        }
    },

    getDashboardV2Metrics: async ({ body }) => {
        try {
            return await adminDbController.app.getDashboardV2Metrics(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch dashboard metrics");
        }
    },

    getDashboardV2Alerts: async ({ body }) => {
        try {
            return await adminDbController.app.getDashboardV2Alerts(body || {});
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch dashboard alerts");
        }
    },

    getLiveStats: async () => {
        try {
            const presence = await import("../../core/utils/presenceService.js");
            const [redisUsers, redisPartners, newSignups] = await Promise.all([
                presence.countActiveUsers(),
                presence.countActivePartners(),
                adminDbController.app.getNewSignupsToday(),
            ]);

            // Prefer Redis presence; fall back to MySQL session window (~90s).
            const [mysqlUsers, mysqlPartners] = await Promise.all([
                redisUsers == null
                    ? adminDbController.app.getActiveUsersNow(1.5)
                    : Promise.resolve(null),
                redisPartners == null
                    ? adminDbController.app.getActivePartnersNow(1.5)
                    : Promise.resolve(null),
            ]);

            return {
                active_users_now: redisUsers ?? mysqlUsers ?? 0,
                active_partners_now: redisPartners ?? mysqlPartners ?? 0,
                new_users_today: newSignups.new_users,
                new_partners_today: newSignups.new_partners,
                presence_source:
                    redisUsers != null && redisPartners != null
                        ? "redis"
                        : "mysql",
            };
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to fetch live stats");
        }
    },

    addcoupons: async ({ body, user }) => {
        try {
            if (body.id === undefined || body.id === null || body.id === "") {
                const addcoupons = await adminDbController.app.addcoupons(body);
                if (addcoupons != null && addcoupons != undefined && Object.keys(addcoupons).length != 0) {
                    return "Coupons Added Successfully";
                } else {
                    throw Error.NotFound("No Coupons Found");
                }
            } else {
                const updatecoupons = await adminDbController.app.updatecoupons(body);
                if (updatecoupons != null && updatecoupons != undefined && Object.keys(updatecoupons).length != 0) {
                    return "Coupons Updated Successfully";
                } else {
                    throw Error.NotFound("No Coupons Found");
                }
            }
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to add coupons");
        }
    },
    getallcoupons: async ({ body, user }) => {
        try {
            const coupons = await adminDbController.app.getallcoupons(body);
            if (coupons != null && coupons != undefined) {
                return coupons;
            } else {
                throw Error.NotFound("No Coupons Found");
            }
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch coupons");
        }
    },
    addnotification: async ({ body, user, file }) => {
        try {

            const { notification_type, sent_to, title, description, store_id } = body;
            const LOYALTY_TIERS = [
                "new_user",
                "first_booking",
                "repeat",
                "loyal",
                "vip",
            ];

            const parseLoyaltyStatuses = (raw) => {
                if (raw == null || raw === "") return [];
                let values = raw;
                if (typeof raw === "string") {
                    try {
                        const parsed = JSON.parse(raw);
                        values = Array.isArray(parsed) ? parsed : raw.split(",");
                    } catch {
                        values = raw.split(",");
                    }
                }
                if (!Array.isArray(values)) values = [values];
                const normalized = [
                    ...new Set(
                        values
                            .map((v) => String(v).trim().toLowerCase())
                            .filter(Boolean)
                    ),
                ];
                const invalid = normalized.filter((v) => !LOYALTY_TIERS.includes(v));
                if (invalid.length) {
                    throw Error.BadRequest(
                        `Invalid loyalty_status: ${invalid.join(", ")}. Allowed: ${LOYALTY_TIERS.join(", ")}`
                    );
                }
                return normalized;
            };

            const loyaltyStatuses = parseLoyaltyStatuses(
                body.loyalty_status ?? body.loyalty_statuses
            );
            const loyaltyStatusStored =
                loyaltyStatuses.length > 0 ? loyaltyStatuses.join(",") : null;

            if (loyaltyStatuses.length > 0) {
                if (notification_type !== "general") {
                    throw Error.BadRequest(
                        "loyalty_status filter is only supported for general notifications"
                    );
                }
                if (sent_to && sent_to !== "user" && sent_to !== "all") {
                    throw Error.BadRequest(
                        "loyalty_status filter can only target users (sent_to: user)"
                    );
                }
            }

            // Prefer uploaded file; fall back to image URL from body
            let imageUrl =
                typeof body.image === "string" && body.image.trim()
                    ? body.image.trim()
                    : null;
            if (file) {
                const uploaded = await uploadToS3(file, "notifications");
                if (!uploaded?.url) {
                    throw Error.SomethingWentWrong("Notification image upload failed");
                }
                imageUrl = uploaded.url;
            }

            /* ------------------------------------------
               Helper: Extract valid tokens safely
            -------------------------------------------*/
            const extractTokens = (deviceField) => {
                if (!deviceField) return [];

                try {
                    const tokens = Array.isArray(deviceField)
                        ? deviceField
                        : JSON.parse(deviceField);

                    return tokens.filter(t => t);
                } catch (err) {
                    return [];
                }
            };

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
                        if (token) {
                            userTokenEntries.push({
                                token,
                                user_id: userItem?.dataValues?.user_id,
                                partner_id: null,
                                notification_id: notificationId
                            });
                        }

                        userLogs.push({
                            notification_id: notificationId,
                            user_id: userItem?.dataValues?.user_id,
                            image: imageUrl,
                            title,
                            description,
                            status: "active",
                            date: new Date(),
                        });
                    });
                }

                if (effectiveSentTo === "all" || effectiveSentTo === "store") {
                    partners.forEach(partnerItem => {
                        const token = getLatestFcmToken(partnerItem.deviceId);
                        if (token) {
                            partnerTokenEntries.push({
                                token,
                                user_id: null,
                                partner_id: partnerItem?.dataValues?.store_id,
                                notification_id: notificationId
                            });
                        }

                        partnerLogs.push({
                            notification_id: notificationId,
                            partner_id: partnerItem?.dataValues?.store_id,
                            image: imageUrl,
                            title,
                            description,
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
                    if (token) {
                        tokenArray.push({
                            token,
                            user_id: userItem?.dataValues?.user_id,
                            partner_id: null,
                            notification_id: notificationId,
                        });
                    }

                    userLogs.push({
                        notification_id: notificationId,
                        user_id: userItem?.dataValues?.user_id,
                        image: store?.images ? JSON.parse(store.images) : null,
                        title,
                        description,
                        status: "active",
                        date: new Date(),
                    });
                });

                await sendNotification(tokenArray, notificationId, pushTraceId);

                await userDbController.app.addnotificationlogs_1(userLogs);

                return "Notification Sent Successfully";
            }

            return "Invalid Notification Type";

        } catch (error) {
            // Re-throw typed ApplicationErrors (BadRequest, NotFound, etc.)
            if (error?.code) {
                throw error;
            }
            console.error("addnotification error:", error);
            throw Error.SomethingWentWrong(error?.message || "Wrong Notification Type");
        }
    },

    /**
     * Send push notification to a single user or partner (store).
     * Body: recipient_type ("user"|"partner"|"store"), recipient_id (or user_id / partner_id / store_id), title, description
     */
    sendTargetedNotification: async ({ body }) => {
        try {
            const { title, description, image } = body;
            const rawRecipientType = (body.recipient_type || body.sent_to || "")
                .toLowerCase()
                .trim();
            const recipientTypeByAlias = {
                user: "user",
                partner: "partner",
                store: "partner",
            };
            const recipientType = recipientTypeByAlias[rawRecipientType];
            const recipientId = parseInt(
                body.recipient_id ?? body.user_id ?? body.partner_id ?? body.store_id,
                10
            );

            if (!title?.trim() || !description?.trim()) {
                throw Error.BadRequest("title and description are required");
            }
            if (!recipientType) {
                throw Error.BadRequest(
                    "recipient_type must be 'user', 'partner', or 'store'"
                );
            }
            if (!recipientId || isNaN(recipientId)) {
                throw Error.BadRequest(
                    "recipient_id is required (or user_id / partner_id / store_id)"
                );
            }

            const imageUrl =
                typeof image === "string" && image.trim() ? image.trim() : null;

            let userId = null;
            let partnerId = null;
            let tokens = [];
            let recipientName = "";

            if (recipientType === "user") {
                const userRecord =
                    await adminDbController.app.getUserByIdForNotification(
                        recipientId
                    );
                if (!userRecord) {
                    throw Error.NotFound("User not found");
                }
                userId = userRecord.id;
                recipientName = [userRecord.firstname, userRecord.lastname]
                    .filter(Boolean)
                    .join(" ")
                    .trim();
                const latest = getLatestFcmToken(userRecord.device_id);
                tokens = latest ? [latest] : [];
            } else {
                const storeRecord =
                    await adminDbController.app.getStoreByIdForNotification(
                        recipientId
                    );
                if (!storeRecord) {
                    throw Error.NotFound("Partner / store not found");
                }
                partnerId = storeRecord.id;
                recipientName = storeRecord.name || "";
                const latest = getLatestFcmToken(storeRecord.deviceId);
                tokens = latest ? [latest] : [];
            }

            const trimmedTitle = title.trim();
            const trimmedDescription = description.trim();

            const adminNotification =
                await adminDbController.app.addnotificationlogsadmin({
                    store_id: partnerId,
                    notification_type: "general",
                    sent_to: recipientType === "user" ? "user" : "store",
                    title: trimmedTitle,
                    description: trimmedDescription,
                    date: new Date(),
                });

            const notificationId = adminNotification.id;
            const pushTraceId = createPushTraceId("targeted");

            logPushDebug(pushTraceId, "targeted_start", {
                notificationId,
                recipientType,
                recipientId,
                recipientName,
                tokenCount: tokens.length,
                tokens,
                image: imageUrl,
            });

            if (recipientType === "user") {
                await userDbController.app.addnotificationlogs_1([
                    {
                        notification_id: notificationId,
                        user_id: userId,
                        image: imageUrl,
                        title: trimmedTitle,
                        description: trimmedDescription,
                        status: "active",
                        date: new Date(),
                    },
                ]);
            } else {
                await userDbController.app.addnotificationlogspartner_1([
                    {
                        notification_id: notificationId,
                        partner_id: partnerId,
                        image: imageUrl,
                        title: trimmedTitle,
                        description: trimmedDescription,
                        status: "active",
                        date: new Date(),
                    },
                ]);
            }

            const tokenObjects = tokens.map((token) => ({
                token,
                user_id: userId,
                partner_id: partnerId,
                notification_id: notificationId,
            }));

            const pushResult =
                tokenObjects.length > 0
                    ? await sendPushNotification({
                          dedupeKey: `admin:${notificationId}`,
                          rapidDedupeKey: `admin:rapid:${recipientType}:${recipientId}:${hashNotificationContent(trimmedTitle, trimmedDescription)}`,
                          recipients: tokenObjects,
                          title: trimmedTitle,
                          body: trimmedDescription,
                          image: imageUrl || undefined,
                          // Stable tag so retests replace the previous tray item
                          // instead of stacking duplicates for the same user.
                          collapseKey: `admin_targeted_${recipientType}_${recipientId}`,
                          persistLogs: true,
                          notificationOnly: true,
                          debugTraceId: pushTraceId,
                          debugContext: `admin_targeted:${recipientType}`,
                      })
                    : {
                          skipped: false,
                          attempted: 0,
                          successCount: 0,
                          failureCount: 0,
                          prunedInvalidTokens: 0,
                          failureReasons: [],
                      };

            logPushDebug(pushTraceId, "targeted_push_finished", {
                pushResult,
            });

            let message = "In-app notification saved.";
            if (pushResult.attempted === 0) {
                message +=
                    " Push skipped — no FCM tokens registered. Ask them to open the app and allow notifications.";
            } else if (
                pushResult.successCount > 0 &&
                pushResult.failureCount === 0
            ) {
                message += " Push delivered successfully.";
            } else if (pushResult.prunedInvalidTokens > 0) {
                message +=
                    " Push failed for invalid token(s); removed from database. User should reopen the app.";
            } else if (pushResult.failureCount > 0) {
                message += " Push delivery had failures.";
            }

            return {
                in_app_notification: true,
                push: {
                    attempted: pushResult.attempted,
                    success: pushResult.successCount,
                    failed: pushResult.failureCount,
                    pruned_invalid_tokens: pushResult.prunedInvalidTokens,
                    failure_reasons: pushResult.failureReasons,
                },
                message,
                recipient_type: recipientType,
                recipient_id: recipientId,
                recipient_name: recipientName || null,
                notification_id: notificationId,
            };
        } catch (error) {
            if (error.status) throw error;
            console.error("sendTargetedNotification error:", error);
            throw Error.SomethingWentWrong(
                error.message || "Failed to send notification"
            );
        }
    },

    downloadUsersExcel: async () => {
        try {
            const users = await adminDbController.app.getUsersForExcelExport();

            const rows = users
                .map((user) => {
                    const phone = String(user.phone ?? "")
                        .trim()
                        .replace(/\.0$/, "");
                    if (!phone) return null;

                    const name =
                        [user.firstname, user.lastname]
                            .filter(Boolean)
                            .join(" ")
                            .trim() || null;

                    const gender = user.gender?.trim() || null;

                    return { phone, name, gender };
                })
                .filter(Boolean);

            if (!rows.length) {
                throw Error.NotFound("No users with a phone number found");
            }

            return buildUsersExcelBuffer(rows);
        } catch (error) {
            if (error.status) throw error;
            console.error("downloadUsersExcel error:", error);
            throw Error.SomethingWentWrong("Failed to export users");
        }
    },

    sendMarketingWhatsapp: async ({ body, files }) => {
        try {
            const excelFile = files?.excel?.[0];
            const imageFile = files?.image?.[0];
 
            if (!excelFile) {
                throw Error.BadRequest("Excel file (field name 'excel') is required");
            }
            if (!body.service_name?.trim()) {
                throw Error.BadRequest("service_name is required");
            }
            if (body.offer_price === undefined || body.offer_price === null || body.offer_price === "") {
                throw Error.BadRequest("offer_price is required");
            }
 
            // Image can come as an uploaded file, or as an already-hosted URL
            let imageUrl = body.image_url || null;
            if (imageFile) {
                const uploaded = await uploadToS3(imageFile, "marketing");
                if (!uploaded || !uploaded.url) {
                    throw new Error("Image upload failed");
                }
                imageUrl = uploaded.url;
            }
            if (!imageUrl) {
                throw Error.BadRequest("Either an 'image' file or an 'image_url' is required");
            }
 
            const recipients = parseUsersFromExcel(excelFile.buffer);
 
            if (!recipients.length) {
                throw Error.BadRequest("No valid rows (with a phone number) found in the excel sheet");
            }
 
            // Optional gender filter — defaults to sending to everyone in the sheet
            const genderFilter = (body.gender || "all").toString().trim().toLowerCase();
 
            const filteredRecipients =
                genderFilter === "all"
                    ? recipients
                    : recipients.filter((r) => (r.gender || "").toLowerCase() === genderFilter);
 
            if (!filteredRecipients.length) {
                throw Error.NotFound(
                    `No recipients in the sheet matched gender filter "${body.gender}"`
                );
            }
 
            const result = await sendMarketingBroadcast({
                recipients: filteredRecipients,
                serviceName: body.service_name.trim(),
                offerPrice: body.offer_price,
                imageUrl,
            });
 
            return {
                message: "Marketing broadcast processed",
                gender_filter: genderFilter,
                ...result,
            };
        } catch (error) {
            if (error.status) throw error;
            console.error("sendMarketingWhatsapp error:", error);
            throw Error.SomethingWentWrong(error.message || "Failed to send marketing broadcast");
        }
    },

    sendVideoMarketingWhatsapp: async ({ body, files }) => {
        try {
            const excelFile = files?.excel?.[0];
            const videoFile = files?.video?.[0];

            if (!excelFile) {
                throw Error.BadRequest("Excel file (field name 'excel') is required");
            }
            if (!videoFile) {
                throw Error.BadRequest("Video file (field name 'video') is required");
            }

            const uploaded = await uploadToS3(videoFile, "marketing-videos");
            if (!uploaded || !uploaded.url) {
                throw new Error("Video upload failed");
            }
            const videoUrl = uploaded.url;

            const recipients = parseUsersFromExcel(excelFile.buffer);

            if (!recipients.length) {
                throw Error.BadRequest("No valid rows (with a phone number) found in the excel sheet");
            }

            const result = await sendVideoMarketingBroadcast({
                recipients,
                videoUrl,
            });

            return {
                message: "Video marketing broadcast processed",
                ...result,
            };
        } catch (error) {
            if (error.status) throw error;
            console.error("sendVideoMarketingWhatsapp error:", error);
            throw Error.SomethingWentWrong(error.message || "Failed to send video marketing broadcast");
        }
    },

    // Two fixed, DLT-approved SMS templates — content is registered with
    // MSG91/DLT and must never be edited here, only the recipient sheet
    // and which of the two templates (partner vs user) changes.
    sendMarketingSMS: async ({ body, files }) => {
        try {
            const PARTNER_SMS_TEMPLATE_ID = "6ad32beca323f527a50501f4";
            const USER_SMS_TEMPLATE_ID = "6ad3176fc90604d384027d94";

            const excelFile = files?.excel?.[0];
            if (!excelFile) {
                throw Error.BadRequest("Excel file (field name 'excel') is required");
            }

            const recipientType = (body.recipient_type || "").toString().trim().toLowerCase();
            if (!["partner", "user"].includes(recipientType)) {
                throw Error.BadRequest("recipient_type must be 'partner' or 'user'");
            }
            const templateId = recipientType === "partner" ? PARTNER_SMS_TEMPLATE_ID : USER_SMS_TEMPLATE_ID;

            const recipients = parseUsersFromExcel(excelFile.buffer);
            if (!recipients.length) {
                throw Error.BadRequest("No valid rows (with a phone number) found in the excel sheet");
            }

            const result = await messagingFunction.sendMarketingSMS({ recipients, templateId });

            return {
                message: "Marketing SMS broadcast processed",
                recipient_type: recipientType,
                ...result,
            };
        } catch (error) {
            if (error.status) throw error;
            console.error("sendMarketingSMS error:", error);
            throw Error.SomethingWentWrong(error.message || "Failed to send marketing SMS");
        }
    },

    getnotificationbyid: async ({ body, user }) => {
        try {
            const notification = await adminDbController.app.getnotificationbyid(body);
            if (notification != null && notification != undefined && Object.keys(notification).length != 0) {
                return notification;
            } else {
                throw Error.NotFound("No Notification Found");
            }
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to fetch notification");
        }
    },
    updaterefundrequests: async ({ body, user }) => {
        try {
            const getrequest = await adminDbController.app.getrefundrequestbyid(body);
            //console.log("🚀 ~ updaterefundrequests:async ~ getrequest:", getrequest)
            if (getrequest == null || getrequest == undefined) {
                throw Error.NotFound("No Refund Request Found");
            }


            const getappoinment = await adminDbController.app.getappointmentbyid(getrequest.appointment_id);
            if (!getappoinment) {
                throw Error.NotFound("Booking");
            }

            if (body.status === "approved") {
                // One refund path for the whole panel: the request is closed by the refund itself.
                if (isWalletPaid(getappoinment)) {
                    // Paid from the Gloup wallet: credited back, marked refunded, customer messaged.
                    return await Adminappmiddleware.app.walletRefundBooking({
                        body: { id: getappoinment.id },
                        user,
                    });
                }
                // Paid through Razorpay: an instant refund, as approving did before, but now
                // recorded on the booking and confirmed by Razorpay's webhook.
                return await Adminappmiddleware.app.razorpayRefundBooking({
                    body: { id: getappoinment.id, speed: "instant" },
                    user,
                });
            } else {

                // updaterequest() sets cancel_notify_at 10 minutes out; the
                // "booking cancelled" WhatsApp is sent later by
                // CronHelper.scheduleCancelledBookingNotify, not here — see
                // that function for why (admin undo window).
                const updaterequest = await adminDbController.app.updaterequest(body);

                return "Refund Request Updated Successfully";

            }

        } catch (error) {
            //console.log("🚀 ~ updaterefundrequests:async ~ error:", error)
            // keep the refund's own message (e.g. Razorpay's reason for refusing it)
            if (error && error.type && error.code) {
                throw error;
            }
            throw Error.SomethingWentWrong("Failed to update refund request");
        }
    },
    deletereviewrequest: async ({ body, user }) => {
        try {
            const getrequest = await adminDbController.app.getrefundrequest(body);
            if (getrequest == null || getrequest == undefined) {
                throw Error.NotFound("No Review Request Found");
            }

            if (getrequest.status === "approved") {

                const deleterequest = await adminDbController.app.approve(body, user.id);

                const response = await razorpay.payments.refund(paymentId, {
                    speed: 'optimum',
                    notes: { reason: 'refund on items' }
                })


            } else {
                const updaterequest = await adminDbController.app.updaterefundrequest(body);
            }


            return getrequest;
        } catch (error) {
            //console.log("🚀 ~ deletereviewrequest:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to delete review request");
        }
    },
    getreviewrequest: async ({ body, user }) => {
        try {
            const getrequest = await adminDbController.app.getreviewrequest(body);
            if (getrequest == null || getrequest == undefined) {
                return [];
            }

            return getrequest;
        } catch (error) {
            //console.log("🚀 ~ getreviewrequest:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch review request");
        }
    },
    getallreviews: async ({ body, user }) => {
        try {
            const data = await adminDbController.app.getallreviews(body);
            return data;
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to fetch salon reviews");
        }
    },
    updatereviewrequest: async ({ body, user }) => {
        try {
            if (body.status === "approved") {
                await adminDbController.app.deletereview(body, user.id);
                await adminDbController.app.updatereviewdeleterequest(body);
                return "Review Request Deleted Successfully";
            } else if (body.status === "rejected") {
                await adminDbController.app.updatereviewdeleterequest(body);
                return "Review Request Updated Successfully";
            }
            throw Error.BadRequest("Invalid review request status");
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to update review request");
        }
    },

    getMonthlyReportSummaryV2: async ({ body }) => {
        try {
            return await adminDbController.app.getMonthlyReportSummaryV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch monthly report summary");
        }
    },

    getMonthlyReportSalonsV2: async ({ body }) => {
        try {
            return await adminDbController.app.getMonthlyReportSalonsV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch monthly report");
        }
    },

    getAnalyticsProfitabilityV2: async ({ body }) => {
        try {
            return await adminDbController.app.getAnalyticsProfitabilityV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch profitability analytics");
        }
    },

    getAnalyticsSwitchingV2: async ({ body }) => {
        try {
            return await adminDbController.app.getAnalyticsSwitchingV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch switching analytics");
        }
    },

    getAnalyticsGravityV2: async ({ body }) => {
        try {
            return await adminDbController.app.getAnalyticsGravityV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch gravity analytics");
        }
    },

    getAnalyticsUninstalledV2: async ({ body }) => {
        try {
            return await adminDbController.app.getAnalyticsUninstalledV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch uninstalled users");
        }
    },

    getUserAnalyticsOverviewV2: async ({ body }) => {
        try {
            return await adminDbController.app.getUserAnalyticsOverviewV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch user analytics");
        }
    },

    getUserRetentionV2: async ({ body }) => {
        try {
            return await adminDbController.app.getUserRetentionV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch user retention");
        }
    },

    getDeepUserInsightsV2: async ({ body }) => {
        try {
            return await adminDbController.app.getDeepUserInsightsV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch deep user insights");
        }
    },

    getServiceIntelligenceV2: async ({ body }) => {
        try {
            return await adminDbController.app.getServiceIntelligenceV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch service intelligence");
        }
    },
    getBookingIntelligenceV2: async ({ body }) => {
        try {
            return await adminDbController.app.getBookingIntelligenceV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch booking intelligence");
        }
    },
    getSalonHeatmapV2: async ({ body }) => {
        try {
            return await adminDbController.app.getSalonHeatmapV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch salon heatmap");
        }
    },
    getSalonCategoryV2: async ({ body }) => {
        try {
            return await adminDbController.app.getSalonCategoryV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch salon category intelligence");
        }
    },
    getPartnerPickerV2: async ({ body }) => {
        try {
            return await adminDbController.app.getPartnerPickerV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch salons");
        }
    },
    getPartnerOverviewV2: async ({ body }) => {
        try {
            return await adminDbController.app.getPartnerOverviewV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch partner overview");
        }
    },
    getUserSegmentsV2: async ({ body }) => {
        try {
            return await adminDbController.app.getUserSegmentsV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch user segments");
        }
    },
    getUserLiveFeedV2: async ({ body }) => {
        try {
            return await adminDbController.app.getUserLiveFeedV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch live activity");
        }
    },
    getBehaviorAnalyticsV2: async ({ body }) => {
        try {
            return await adminDbController.app.getBehaviorAnalyticsV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch behavior analytics");
        }
    },
    getClickInteractionV2: async ({ body }) => {
        try {
            return await adminDbController.app.getClickInteractionV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch click & interaction analytics");
        }
    },
    getGrowthDashboardV2: async ({ body }) => {
        try {
            return await adminDbController.app.getGrowthDashboardV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch growth dashboard");
        }
    },

    // Same push as /send-targeted-notification, to a list of users at once
    // (Growth Dashboard "Send Push"): one admin log, an in-app notification
    // per user, one push to each user's latest FCM token.
    sendBulkUserPushV2: async ({ body }) => {
        try {
            const title = String(body?.title || "").trim();
            const description = String(body?.description || "").trim();
            const imageUrl = typeof body?.image === "string" && body.image.trim() ? body.image.trim() : null;
            const userIds = [...new Set((Array.isArray(body?.user_ids) ? body.user_ids : [])
                .map((id) => parseInt(id, 10))
                .filter((id) => Number.isInteger(id) && id > 0))];

            if (!title || !description) {
                throw Error.BadRequest("title and description are required");
            }
            if (!userIds.length) {
                throw Error.BadRequest("user_ids must list at least one user");
            }
            if (userIds.length > BULK_PUSH_MAX_USERS) {
                throw Error.BadRequest(`At most ${BULK_PUSH_MAX_USERS} users per send`);
            }

            const users = await adminDbController.app.getUsersForBulkPush(userIds);
            if (!users.length) {
                throw Error.NotFound("None of these users exist");
            }

            const adminNotification = await adminDbController.app.addnotificationlogsadmin({
                store_id: null,
                notification_type: "general",
                sent_to: "user",
                title,
                description,
                date: new Date(),
            });
            const notificationId = adminNotification.id;

            await userDbController.app.addnotificationlogs_1(
                users.map((user) => ({
                    notification_id: notificationId,
                    user_id: user.id,
                    image: imageUrl,
                    title,
                    description,
                    status: "active",
                    date: new Date(),
                }))
            );

            const recipients = users
                .map((user) => ({ user, token: getLatestFcmToken(user.device_id) }))
                .filter((row) => row.token)
                .map((row) => ({
                    token: row.token,
                    user_id: row.user.id,
                    partner_id: null,
                    notification_id: notificationId,
                }));

            const pushTraceId = createPushTraceId("bulk");
            const pushResult = recipients.length
                ? await sendPushNotification({
                      dedupeKey: `admin:${notificationId}`,
                      rapidDedupeKey: `admin:rapid:bulk:${hashNotificationContent(title, description)}:${userIds.length}`,
                      recipients,
                      title,
                      body: description,
                      image: imageUrl || undefined,
                      collapseKey: `admin_bulk_${notificationId}`,
                      persistLogs: true,
                      notificationOnly: true,
                      debugTraceId: pushTraceId,
                      debugContext: "admin_bulk:user",
                  })
                : { attempted: 0, successCount: 0, failureCount: 0, prunedInvalidTokens: 0 };

            return {
                requested: userIds.length,
                in_app_notifications: users.length,
                push: {
                    attempted: pushResult.attempted || 0,
                    success: pushResult.successCount || 0,
                    failed: pushResult.failureCount || 0,
                    no_token: users.length - recipients.length,
                    pruned_invalid_tokens: pushResult.prunedInvalidTokens || 0,
                },
            };
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            console.log("🚀 ~ sendBulkUserPushV2 error:", error);
            throw Error.SomethingWentWrong("Failed to send push notifications");
        }
    },

    getInvoicePayoutsSummaryV2: async ({ body }) => {
        try {
            return await adminDbController.app.getInvoicePayoutsSummaryV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch invoices summary");
        }
    },

    getInvoicePayoutPartnersV2: async ({ body }) => {
        try {
            return await adminDbController.app.getInvoicePayoutPartnersV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch payout partners");
        }
    },

    getPartnerInvoiceDaysV2: async ({ body }) => {
        try {
            return await adminDbController.app.getPartnerInvoiceDaysV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch partner invoices");
        }
    },

    setPartnerPayoutFrequencyV2: async ({ body }) => {
        try {
            return await adminDbController.app.setPartnerPayoutFrequencyV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to update payout frequency");
        }
    },

    payPartnerInvoicesV2: async ({ body, user }) => {
        try {
            return await adminDbController.app.payPartnerInvoicesV2(body || {}, user?.id ?? null);
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to pay partner invoices");
        }
    },

    getManualSubscriptionsListV2: async ({ body }) => {
        try {
            return await adminDbController.app.getManualSubscriptionsListV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch partner subscriptions");
        }
    },

    getManualSubscriptionsSummaryV2: async ({ body }) => {
        try {
            return await adminDbController.app.getManualSubscriptionsSummaryV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch partner subscriptions summary");
        }
    },

    getManualSubscriptionHistoryV2: async ({ body }) => {
        try {
            return await adminDbController.app.getManualSubscriptionHistoryV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch subscription history");
        }
    },

    getReviewsListV2: async ({ body }) => {
        try {
            return await adminDbController.app.getReviewsListV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch reviews");
        }
    },

    getReviewsSummaryV2: async ({ body }) => {
        try {
            return await adminDbController.app.getReviewsSummaryV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to fetch reviews summary");
        }
    },

    updateReviewStatusV2: async ({ body }) => {
        try {
            return await adminDbController.app.updateReviewStatusV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to update reviews");
        }
    },

    replyReviewV2: async ({ body, user }) => {
        try {
            return await adminDbController.app.replyReviewV2(body || {}, user?.id ?? null);
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to save reply");
        }
    },

    deleteReviewReplyV2: async ({ body }) => {
        try {
            return await adminDbController.app.deleteReviewReplyV2(body || {});
        } catch (error) {
            if (error instanceof ApplicationError) throw error;
            throw Error.SomethingWentWrong("Failed to delete reply");
        }
    },
    getpayoutlogs: async ({ body, user }) => {
        try {
            const payoutlogs = await adminDbController.app.getpayoutlogs(body);
            if (payoutlogs != null && payoutlogs != undefined) {
                return payoutlogs;
            } else {
                []
            }
        } catch (error) {
            console.log("🚀 ~ getpayoutlogs:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch payout logs");
        }
    },
    deletebanner: async ({ body, user }) => {
        try {
            const deletebanner = await adminDbController.app.deletebanner(body);
            if (deletebanner != null && deletebanner != undefined) {


                return "Banner Deleted Successfully";
            } else {
                throw Error.NotFound("No Banner Found");
            }
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to delete banner");
        }
    },
    getallcategory: async ({ body, user }) => {
        try {

            const categories = await adminDbController.app.getallcategory(body);
            if (categories != null && categories != undefined && categories.length != 0) {
                return categories;
            } else {
                throw Error.NotFound("No Categories Found");
            }

        } catch (error) {
            throw Error.SomethingWentWrong("Failed to fetch categories");
        }
    },
    deletecategory: async ({ body, user }) => {
        try {
            const deletecategory = await adminDbController.app.deletecategory(body);
            if (deletecategory != null && deletecategory != undefined && Object.keys(deletecategory).length != 0) {
                return "Category Deleted Successfully";
            } else {
                throw Error.NotFound("No Category Found");
            }
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to delete category");
        }
    },
    addcategory: async ({ body, user, file }) => {
        try {

            if (body.id === undefined || body.id === null || body.id === "") {
                  // ✅ Upload to S3
                const uploaded = await uploadToS3(file, "category");

                if (!uploaded || !uploaded.url || !uploaded.key) {
                    throw new Error("Upload failed");
                }

                const addcategory = await adminDbController.app.addcategory(body, "/" + uploaded.key);

                if (addcategory != null && addcategory != undefined && Object.keys(addcategory).length != 0) {
                    return "Category Added Successfully";
                } else {
                    throw Error.NotFound("No Category Found");
                }

            } else {
                if (!file || !file.originalname ) {
                    throw Error.NotFound("No file found");
                }
                console.log(file);
                const filePath = file?.filename;

                 // ✅ Upload to S3
                const uploaded = await uploadToS3(file, "category");

                if (!uploaded || !uploaded.url || !uploaded.key) {
                    throw new Error("Upload failed");
                }

                const addcategory = await adminDbController.app.updatecategory(body, "/" + uploaded.key);

                if (addcategory != null && addcategory != undefined) {
                    return "Category Added Successfully";
                } else {
                    throw Error.NotFound("No Category Found");
                }
            }

        } catch (error) {
            //console.log("🚀 ~ addcategory:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to add category");
        }
    },
    getbanners: async ({ body, user }) => {
        try {
            const banners = await adminDbController.app.getbanners(body);
            if (banners != null && banners != undefined && Object.keys(banners).length != 0) {
                return banners;
            } else {
                return [];
            }
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch banners");
        }
    },
    getBookings: async ({ body, user }) => {
        try {
            const bookings = await adminDbController.app.getBookings(body);
            if (bookings !== null && bookings !== undefined) {
                return bookings;
            } else {
                return [];
            }
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch bookings")
        }
    },
    getBookingsDetails: async ({ body, user }) => {
        try {
            const result = await adminDbController.app.getBookingsDetails(body);
            return {
            data: result.rows || [],
            total: result.totalCount || 0,
            };
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch booking details");
        }
    },
    getBookingsDetailsByOrderDate: async ({ body, user }) => {
        try {
            const result = await adminDbController.app.getBookingsDetailsByOrderDate(body);
            return {
            data: result.rows || [],
            total: result.totalCount || 0,
            };
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch booking details by order date");
        }
    },
        getBookingsDetailsById: async ({ body, user }) => {
        try {
            const result = await adminDbController.app.getBookingsDetailsById(body);
            if (result) {
                return result;
            } else {
                throw Error.NotFound("Booking Details Not Found");
            }
        } catch (error) {
            console.log("error:", error)
            throw Error.SomethingWentWrong("Failed to fetch booking details by ID");
        }
    },
    updatebookingstatus: async ({ body, user }) => {
  try {
    const updateStatus =
      await adminDbController.app.updateBookingStatus({ body });


    if (updateStatus) {
      if (body.status === "cancelled") {
        await sendBookingCancelledWhatsApp(body.id);
      }
      return "Booking Status Updated Successfully";
    } else {
      throw Error.NotFound("No Booking Found");
    }
  } catch (error) {
    console.log("🚀 ~ error:", error)
    throw Error.SomethingWentWrong("Failed to update booking status");
  }
},
    getCancelledOrders: async ({ body }) => {
        try {
            const canclledOrders = await adminDbController.app.getCancelledOrders(body);
            if (canclledOrders !== null && canclledOrders !== undefined) {
                return canclledOrders;
            } else {
                return [];
            }
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch cancelled orders");
        }
    },
    getTopPerformingSalon: async ({ user }) => {
        try {
            const topSalon = await adminDbController.app.getTopPerformingSalon();
            if (topSalon !== null && topSalon !== undefined) {
                return topSalon;
            } else {
                return [];
            }
        } catch (error) {
            console.log("🚀 ~ getTopPerformingSalon error:", error);
            throw Error.SomethingWentWrong("Failed to fetch top performing salon");
        }
    },
    getFilterReport: async ({ body, user }) => {
        try {
            const revenue = await adminDbController.app.getFilterReport(body);
            if (revenue !== null && revenue !== undefined) {
                return revenue;
            } else {
                return { totalRevenue: 0 };
            }
        } catch (error) {
            console.log("🚀 ~ getRevenueReport error:", error);
            throw Error.SomethingWentWrong("Failed to fetch revenue report");
        }
    },
    // getRevenueCount: async ({ body }) => {
    //     try {
    //         const revenue = await adminDbController.app.getRevenueCount(body);
    //         if (revenue !== null && revenue !== undefined) {
    //             return revenue;
    //         } else {
    //             return [];
    //         }
    //     } catch (error) {
    //         console.log("🚀 ~ error:", error)
    //         throw Error.SomethingWentWrong("Failed to get revenue count");
    //     }
    // },
    getMonthlyReport: async ({ body }) => {
        const report = await adminDbController.app.getMonthlyReport(body);
        if (report && Object.keys(report).length > 0) {
            return report;
        } else {
            return { totalRevenue: 0, totalAppointments: 0 };
        }
    },
    getMonthlyBookingsReport: async ({ body }) => {
        try {
            const report = await adminDbController.app.getMonthlyBookingsReport(body || {});
            return report || [];
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getMonthlyBookingsReport error:", error);
            throw Error.SomethingWentWrong("Failed to fetch monthly bookings report");
        }
    },
    getBookingsByDateRange: async ({ body }) => {
        try {
            if (!body?.fromDate || !body?.toDate) {
                throw Error.BadRequest("fromDate and toDate are required");
            }
            const result = await adminDbController.app.getBookingsByDateRange(body);
            return {
                data: result.rows || [],
                total: result.totalCount || 0,
            };
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getBookingsByDateRange error:", error);
            throw Error.SomethingWentWrong("Failed to fetch bookings by date range");
        }
    },
    getCurrentMonthBookingsCount: async ({ body }) => {
        try {
            const result = await adminDbController.app.getCurrentMonthBookingsCount(body || {});
            return result;
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getCurrentMonthBookingsCount error:", error);
            throw Error.SomethingWentWrong("Failed to fetch current month bookings count");
        }
    },
    getFilteredStores: async ({ body }) => {
        const stores = await adminDbController.app.getFilteredStores(body);
        if (stores && stores.length > 0) {
            return stores;
        } else {
            return [];
        }
    },
    getCategoryRevenue: async ({ body }) => {
        const revenue = await adminDbController.app.getCategoryRevenue(body);
        if (revenue && revenue.length > 0) {
            return revenue;
        } else {
            return [];
        }
    },
    getStoreBySearch: async ({ body }) => {
        const stores = await adminDbController.app.searchStores(body);
        if (stores && stores.length > 0) {
            return stores;
        } else {
            return [];
        }
    },
    getStoresByStatus: async ({ body }) => {
        const stores = await adminDbController.app.getStoresByStatus(body);
        if (stores && stores.length > 0) {
            return stores;
        } else {
            return [];
        }
    },
    getSalons: async ({ params }) => {
        const salons = await adminDbController.app.getSalons(params);
        if (salons && salons.length > 0) {
            return salons;
        } else {
            return [];
        }
    },
    getRevenueCategory: async ({ body }) => {
        const salons = await adminDbController.app.getRevenueCategory(body);
        if (salons && salons.length > 0) {
            return salons;
        } else {
            return [];
        }
    },
    getRevenueCategoryGrowth: async ({ body }) => {
        const salons = await adminDbController.app.getRevenueCategoryGrowth(body);
        if (salons && salons.length > 0) {
            return salons;
        } else {
            return [];
        }
    },
    updateMultipleStore: async ({ body }) => {
        const { store_ids, status } = body;
        if (!store_ids || !Array.isArray(store_ids) || store_ids.length === 0) {
            throw Error.SomethingWentWrong("All fields are required.");
        }
        if (!status || !['active', 'inactive'].includes(status)) {
            throw Error.SomethingWentWrong("All fields are required.");
        }
        try {
            const updateResult = await adminDbController.app.updateMultipleStoreStatuses(store_ids, status);
            const affectedCount = Array.isArray(updateResult) ? updateResult[0] : updateResult;
            return {
                message: `${affectedCount} stores successfully set to '${status}'.`,
                affected_rows: affectedCount
            };
        } catch (error) {
            console.error("🚀 ~ updateMultipleStoreStatuses error:", error);
            throw Error.SomethingWentWrong("Failed to update store statuses.");
        }
    },
    getAdvancedSearch: async ({ body }) => {
        try {
            const results = await adminDbController.app.getAdvancedSearch(body);
            if (results && results.length > 0) {
                return results;
            } else {
                return [];
            }
        } catch (error) {
            console.error("🚀 ~ getAdvancedSearch error:", error);
            throw Error.SomethingWentWrong("Failed to perform advanced search");
        }
    },
    updateSalon: async ({ body, files }) => {
        try {
            const imageFiles = files?.images ? files.images.map(f => f.filename) : null;
            const docFiles = files?.documents ? files.documents.map(f => f.filename) : null;

            const updatesalon = await adminDbController.app.updateSalon(body, imageFiles, docFiles);
            if (!updatesalon) {
                throw Error.SomethingWentWrong("No Salon Found");
            }
            return "Salon Updated Successfully";
        } catch (error) {
            console.error("🚀 ~ updateSalon error:", error);
            throw Error.SomethingWentWrong("Failed to update salon");
        }
    },
    getCustomers: async ({ body }) => {
        const customers = await adminDbController.app.getCustomers(body);
        if (customers && customers.length > 0) {
            return customers;
        } else {
            return [];
        }
    },
    getRegisteredStore: async ({ body }) => {
        const stores = await adminDbController.app.getStore(body);
        if (stores && stores.length > 0) {
            return stores;
        } else {
            return [];
        }
    },
    updatepartner: async ({ body, user }) => {
        try {
            const updatepartner = await adminDbController.app.updatepartner(body);
            if (!updatepartner) {
                throw Error.SomethingWentWrong("No Partner Found");
            }

            return "Partner Updated Successfully";
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to update partner");
        }
    },
    updateMultiplePartner: async ({ body }) => {

        const { partnerIds, status } = body;
        if (!partnerIds || !Array.isArray(partnerIds) || partnerIds.length === 0) {
            throw Error.SomethingWentWrong("All fields are required");
        }
        if (!status || !['completed', 'terminated'.includes(status)]) {
            throw Error.SomethingWentWrong("All fields are required");
        }
        try {
            const result = await adminDbController.app.updateMultiplePartner(partnerIds, status);
            const updated = Array.isArray(result) ? result[0] : result;
            return {
                message: `${updated} partner successfully set to ${status}`,
                rows: updated
            }
        } catch (error) {
            console.error("🚀 ~ update Multiple Partner Statuses error:", error);
            throw Error.SomethingWentWrong("Failed to update partner statuses.");
        }
    },
    deletePartner: async ({ body, user }) => {
        try {
            const deletePartner = await adminDbController.app.deletePartner(body);
            if (!deletePartner) {
                throw Error.SomethingWentWrong("No Partner Found");
            }

            return "Partner Deleted Successfully";
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to delete partner");
        }
    },
    createPartner: async ({ body, user, files }) => {
        console.log("🚀 ~ files:", files)
        console.log("🚀 ~ body:", body)
        try {
            const images = files?.images;
            const docs = files?.documents;
            const logo = files?.logo?.[0]?.filename || null;

              const servicesProvidedFor = body.servicesProvidedFor
                ? JSON.parse(body.servicesProvidedFor)
                : [];

                const languages = body.languages
                ? JSON.parse(body.languages)
                : [];

                const isPremium =
                body.isPremium === "true" || body.isPremium === true;

            let store_type = body.store_type || undefined;
            if (servicesProvidedFor.length > 0) {
                const derived = await resolveStoreTypeFromServicesProvidedFor(
                    servicesProvidedFor
                );
                // Prefer derived from Services Provided For so create stays consistent with edit.
                if (derived) store_type = derived;
            }

            const createpartner = await adminDbController.app.createpartner({
                ...body,
                logo,
                servicesProvidedFor,
                languages,
                isPremium,
                store_type,
            }, images, docs);
            if (!createpartner) {
                throw Error.NotFound("Creation Failed");
            }

            return "Partner Created Successfully";
        } catch (error) {
            console.log("🚀 ~ createpartner:async ~ error:", error);
             if (error.message === "Partner already exists with matching data") {
                throw error;
                }
            else{
                    throw Error.SomethingWentWrong("Failed to create partner");
                }
        }
    },
      editPartner: async ({ body, user, files }) => {
        console.log("🚀 ~ files:", files)
        console.log("🚀 ~ body:", body)
        try {
            const getpartner = await adminDbController.app.getstorebyid(body.id);
            if (!getpartner) {
                throw Error.NotFound("No Partner Found");
            }

            const images = files?.images || [];
            const docs = files?.documents || [];
            const logo = files?.logo?.[0] || null;

              const servicesProvidedFor = body.servicesProvidedFor
                ? JSON.parse(body.servicesProvidedFor)
                : [];

                const languages = body.languages
                ? JSON.parse(body.languages)
                : [];

                const isPremium =
                body.isPremium === "true" || body.isPremium === true;

            // User app gender filter/display uses Store.store_type, not services_provided_for.
            // Admin edit only sends Services Provided For — keep store_type in sync.
            let store_type = body.store_type || undefined;
            if (servicesProvidedFor.length > 0) {
                const derived = await resolveStoreTypeFromServicesProvidedFor(
                    servicesProvidedFor
                );
                if (derived) store_type = derived;
            }

            // Edit Salon V2 profile fields + amenity links (only what was sent).
            const { storeProfile, amenityIds } = storeProfileFields(body);

            const updatepartner = await adminDbController.app.editpartner({
                ...body,
                logo,
                servicesProvidedFor,
                languages,
                isPremium,
                store_type,
                storeProfile,
                amenityIds,
            }, images, docs);

            if (!updatepartner) {
                throw Error.NotFound("No Partner Found");
            }

            await invalidateSalonListCaches();

            return "Partner Updated Successfully";
        } catch (error) {
            console.log("🚀 ~ updatepartner:async ~ error:", error);
            if (error?.code === "bad-request") throw error;
            throw Error.SomethingWentWrong("Failed to update partner");
        }
    },
    createService: async ({ body }) => {
        console.log('Create Service Middleware: ', body);

        try {

            const createService =
                await adminDbController.app.createService(body);

            if (!createService) {
                throw Error.NotFound("Creation Failed");
            }

            return "Service Created Successfully";

        } catch (error) {

            console.log(
            "🚀 ~ createservice:async ~ error:",
            error
            );

            // Preserve existing application errors
            if (
                error?.name === "ApplicationError" ||
                error?.type ||
                error?.code
            ) {
                throw error;
            }

            // Unknown errors only
            throw Error.SomethingWentWrong(
                error?.message || "Failed to create service"
            );
        }
    },
    bulkCreateServices: async ({ body, files }) => {
        try {
            const excelFile = files?.excel?.[0];
            if (!excelFile) {
            throw Error.BadRequest("Excel file (field name 'excel') is required");
            }
            if (!body.store_id) {
            throw Error.BadRequest("store_id is required");
            }

            const rows = parseServicesFromExcel(excelFile.buffer);
            if (!rows.length) {
            throw Error.BadRequest("No valid rows found in the excel sheet");
            }

            const result = await adminDbController.app.bulkCreateServices(rows, body.store_id);

            return {
            message: `${result.created.length} service(s) created, ${result.skipped.length} skipped`,
            created_count: result.created.length,
            skipped_count: result.skipped.length,
            skipped_details: result.skipped,
            };
        } catch (error) {
            if (error.status) throw error;
            console.error("bulkCreateServices error:", error);
            throw Error.SomethingWentWrong(error.message || "Failed to bulk create services");
        }
    },
    editService: async({body}) => {
        console.log('Edit Service Middleware: ', body);
        try {
            const createService = await adminDbController.app.editService(body);
            if (!createService) {
                throw Error.NotFound("Edit Failed");
            }

            return "Service Edited Successfully";
        } catch (error) {
            console.log("🚀 ~ editservice:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to edit service");
        }
    },
    updateServiceImportant: async ({ body }) => {
        try {
            const result = await adminDbController.app.updateServiceImportant(body);
            return result;
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ updateServiceImportant:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to update service importance");
        }
    },
    updateServiceAmount: async ({ body }) => {
        try {
            const result = await adminDbController.app.updateServiceAmount(body);
            return result;
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ updateServiceAmount:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to update service amount");
        }
    },
    getservicecategorylist: async ({ body }) => {
        try {
            const categoryList = await adminDbController.app.getServiceCategoryList(body);
            if (!categoryList) {
                throw Error.NotFound("No Categories Found");
            }
            return categoryList;
        }
        catch (error) {
            console.log("🚀 ~ getservicecategorylist:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to get service category list");
        }
    },
    getPartnerPaymentStatus: async ({ body }) => {
        try {
            const result = await adminDbController.app.getPartnerPaymentStatus(body);
            return {
                data: result.rows || [],
                total: result.totalCount || 0,
                summary: result.summary || { total: 0, paid: 0, unpaid: 0 },
            };
        } catch (error) {
            console.log("🚀 ~ getPartnerPaymentStatus:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to fetch partner payment status");
        }
    },
  
    deleteservice: async ({ body, user }) => {
        try {
            // Validate that service_id is provided
            if (!body.service_id) {
                throw Error.ValidationFailed("Service ID is required");
            }
    
            const deletedService = await adminDbController.app.deleteservice(body);
    
            return { 
                success: true, 
                deletedService: deletedService,
                message: "Service deleted successfully" 
            };
    
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to delete service");
        }
    },

    getservices: async ({ body, user }) => {
        try {
            const services = await adminDbController.app.getservices(body);

            const combos = await adminDbController.app.getallcombos(body);


            return { services: services, combos: combos };

        } catch (error) {
            throw Error.SomethingWentWrong("Failed to fetch services");
        }
    },
    addsubscription: async ({ body, user }) => {
        try {
            const userId = user.id;
            const subscription = await adminDbController.app.addsubscription(body, userId);
            if (subscription != null && subscription != undefined && Object.keys(subscription).length != 0) {
                return "Subscription Added Successfully";
            } else {
                throw Error.NotFound("No Subscription Found");
            }
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to add subscription");
        }
    },
    updateuser: async ({ body, user }) => {
        try {

            const updatedUser = await adminDbController.app.upadteuser(body);

            return "User updated successfully";

        } catch (error) {
            throw Error.SomethingWentWrong("Failed to update user");
        }
    },
    getGenderProbabilityUsers: async () => {
        try {
            return await adminDbController.app.getUsersGenderProbability();
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getGenderProbabilityUsers:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to compute gender probability");
        }
    },
    updateUserGender: async ({ body }) => {
        try {
            return await adminDbController.app.updateUserGender(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ updateUserGender:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to update user gender");
        }
    },
    getCategoryDiscountOverview: async () => {
        try {
            return await adminDbController.app.getCategoryDiscountOverview();
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getCategoryDiscountOverview:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to fetch category discount overview");
        }
    },
    getCategoryDiscountHistory: async ({ body }) => {
        try {
            return await adminDbController.app.getCategoryDiscountHistory(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getCategoryDiscountHistory:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to fetch category discount history");
        }
    },
    addCategoryDiscount: async ({ body, user }) => {
        try {
            return await adminDbController.app.addCategoryDiscount({
                ...(body || {}),
                created_by: user?.id ?? null,
            });
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ addCategoryDiscount:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to add category discount");
        }
    },
    endCategoryDiscountNow: async ({ body }) => {
        try {
            return await adminDbController.app.endCategoryDiscountNow(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ endCategoryDiscountNow:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to end category discount");
        }
    },
    cancelScheduledCategoryDiscount: async ({ body }) => {
        try {
            return await adminDbController.app.cancelScheduledCategoryDiscount(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ cancelScheduledCategoryDiscount:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to cancel scheduled category discount");
        }
    },
    getalluserbooking: async ({ body, user }) => {
        try {
            let data = []

            // Any status - getuserdetails is active-only (refund flow relies on that).
            const getuserdeatils = await adminDbController.app.getAdminUserById(body.id);

            const appoinments = await userDbController.app.getallapoinments(body, body.id);

            appoinments.forEach((item) => {
                item.images = JSON.parse(item.images);
            })

            const upcomming = []
            const past = []

           const today = new Date();
today.setHours(0, 0, 0, 0);

for (const item of appoinments) {

  const bookingDate = new Date(item.booking_date);
  bookingDate.setHours(0, 0, 0, 0);

  // 🟢 UPCOMING
  if (
    (item.appointment_status === 'confirmed' || item.appointment_status === 'booked') &&
    bookingDate >= today
  ) {
    item.status = 'upcomming';
  }

  // 🔵 PAST - COMPLETED
  else if (item.appointment_status === 'completed') {
    item.status = 'past';
  }

  // 🔴 PAST - NOT COMPLETED
  else if (bookingDate < today) {
    item.status = 'not_completed';
  }

  // 🟡 FALLBACK
  else {
    item.status = 'past';
  }
}




await Promise.all(
  appoinments.map(async (item) => {

    const services = await userDbController.app.getservicebyappoinment(item.id);

    const new_data = {
      common_data: item,
      items: services
    };

    if (item.status === 'upcomming') {
      upcomming.push(new_data);
    } 
    else if (item.status === 'not_completed') {
      past.push(new_data);
    } 
    else {
      past.push(new_data);
    }
  })
);


            const totalspent = await adminDbController.app.gettotalspent(body.id);



            return { upcoming: upcomming, past: past, totalspent: totalspent, userdetails: getuserdeatils };

        } catch (error) {
            throw Error.SomethingWentWrong();
        }
    },
    getallpartner: async ({ body }) => {
        console.log("🚀 ~ body:", body)
        try {
            const partners = await adminDbController.app.getallpartner(body);
            console.log("🚀 ~ partners:", partners)
            if (partners != null && partners != undefined) {

               partners.forEach((item) => {
                    if (item.images) {
                        try {
                        item.images = JSON.parse(item.images);
                        } catch {
                        item.images = [];
                        }
                    } else {
                        item.images = [];
                    }
                });
                return partners;
            } else {
                throw Error.NotFound("No Partners Found");
            }
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch partners");
        }
    },
    getverifyPartnerlist: async ({ body }) => {
        try {
            const partners = await adminDbController.app.getverifypartnerlist(body);
            if (partners != null && partners != undefined) {
                return partners;
            }
            else {
                throw Error.NotFound("No Partners Found");
            }
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch partners");
        }
    },
    getparnerdetails: async ({ body, user }) => {
        try {
            console.log(body);
            const getstordetails = await partnerDbController.app.getstoredeatilsadmin(body.id);
            console.log('get sore details: ', getstordetails)
            if (!getstordetails) {
                throw Error.SomethingWentWrong("Store details not found");
            }

            getstordetails.images = getstordetails.images ? JSON.parse(getstordetails.images) : [];

            getstordetails.docs = getstordetails.docs ? JSON.parse(getstordetails.docs) : [];

            getstordetails.is_premium = Boolean(getstordetails.is_premium);

            // Edit Salon V2: yes / no fields as booleans, working days as an
            // array, and the salon's amenities as Aminities ids (StoreAminities).
            for (const key of ["uses_computer", "uses_billing_software"]) {
                if (getstordetails[key] !== null && getstordetails[key] !== undefined) {
                    getstordetails[key] = Boolean(Number(getstordetails[key]));
                }
            }
            if (typeof getstordetails.working_days === "string") {
                try {
                    getstordetails.working_days = JSON.parse(getstordetails.working_days);
                } catch {
                    getstordetails.working_days = [];
                }
            }
            getstordetails.amenities = await adminDbController.app.getstoreamenityids(body.id);

            const getprofessionals = await adminDbController.app.getproffesionalbyid(body.id);

            const getlanguages = await adminDbController.app.getlanguages(body.id);

            const getservicesprovidedfor = await adminDbController.app.getserviceprovidedfor(body.id);


            const get_totalsales = await partnerDbController.app.getotalsales(body, user.id);


            let data = []

            const appoinments = await partnerDbController.app.getallapoinments(body, user.id);


            const upcomming = []
            const past = []

            for (const item of appoinments) {
                if (new Date(item.booking_date).setHours(0, 0, 0, 0) > new Date().setHours(0, 0, 0, 0)) {
                    item.status = "upcomming";

                } else {
                    item.status = "past";

                }
            }


            for (const item of appoinments) {
                const getservices = await partnerDbController.app.getservicebyappoinment(item.id);
                const new_data = {
                    common_data: item,
                    items: getservices
                }
                if (new_data.common_data.status === "upcomming") {
                    upcomming.push(new_data)
                } else {
                    past.push(new_data)
                }
            }

            const get_logs = await adminDbController.app.getlogs(body.id);



            const appointments = { upcomming: upcomming, past: past }

            const timeslots = await partnerDbController.app.getPartnerSlots(body.id);


            return { get_totalsales: get_totalsales, store_details: getstordetails, professionals: getprofessionals, appointments: appointments, timeslots: timeslots, logs: get_logs[0], languages: getlanguages, servicesProvidedFor: getservicesprovidedfor };


        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong();
        }
    },
    getrefundrequests: async ({ body, user }) => {
        try {
            const refundrequests = await adminDbController.app.getrefundrequests(body);
            if (refundrequests != null && refundrequests != undefined && Object.keys(refundrequests).length != 0) {
                return refundrequests;
            } else {
                return [];
            }
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to fetch refund requests");
        }
    },
    updatesubscription: async ({ body, user }) => {
        try {
            const subscription = await adminDbController.app.updatesubscription(body);
            if (subscription != null && subscription != undefined && Object.keys(subscription).length != 0) {
                return "Subscription Updated Successfully";
            } else {
                throw Error.NotFound("No Subscription Found");
            }
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to update subscription");
        }
    },
    addpayouts: async ({ body, user }) => {
        // Guarded debit + ledger row in ONE transaction. Before, the new balance
        // was written first and only then checked, so an oversized payout left a
        // negative wallet behind (and two payouts could both pass the check).
        const transaction = await connection.transaction();
        try {
            const { before, after } = await debitStoreWallet({
                storeId: body.store_id,
                amount: body.amount,
                transaction,
            });

            const adddata = await adminDbController.app.addpayouts(body, after, before, transaction);
            if (!adddata) {
                throw Error.NotFound("Failed to add payouts");
            }

            await transaction.commit();
            return "Payouts added successfully";

        } catch (error) {
            await transaction.rollback();
            if (error instanceof InsufficientFundsError) {
                throw Error.BadRequest("Amount exceeds wallet balance");
            }
            throw Error.SomethingWentWrong("Failed to add payouts");
        }

    },
    addbanner: async ({ body, user, files }) => {
        try {
            if (!files || files.length === 0) {
                throw Error.NotFound("No files found");
            }
            // Name, description, schedule, order, colour (Banner V2 page;
            // the V1 page sends none of these, so they stay NULL / 0).
            const extra = { ...bannerFields(body), created_by: user?.id || null };
            const results = [];
            for (let file of files) {
                const filePath = file.filename;

                let count = 1;
                const getactivesubscription = await adminDbController.app.getactivesubscription(body, user);

                if (body.issub === true && getactivesubscription) {
                    const maxCount = getactivesubscription.quantity;
                    const start_date = getactivesubscription.start_date;
                    const end_date = getactivesubscription.end_date;

                    const quantity = await adminDbController.app.checkbannerquantity(body, start_date, end_date);

                    if (quantity >= maxCount) {
                        return "You Have Already Added Maximum Number Of Banners";
                    }
                }

                 // ✅ Upload to S3
                const uploaded = await uploadToS3(file, "banner");

                if (!uploaded || !uploaded.url || !uploaded.key) {
                    throw new Error("Upload failed");
                }

                const addbanner = await adminDbController.app.addbanner(body, "/" + uploaded.key, extra);
                results.push(addbanner);
            }

            return "Banners Added Successfully";
        } catch (error) {
            console.log("🚀 ~ addbanner:async ~ error:", error)
            if (error && error.type && error.code) throw error;
            throw Error.SomethingWentWrong("Failed to add banner");
        }
    },
    getBannersV2: async () => {
        try {
            return (await adminDbController.app.getBannersV2()) || [];
        } catch (error) {
            throw Error.SomethingWentWrong("Failed to fetch banners");
        }
    },
    // Edit a banner (Banner V1 Edit, Banner V2 edit dialog / quick actions).
    // Multipart; every field is optional and only the ones sent change. A new
    // `image` file replaces the picture. `status` is active | inactive.
    updateBanner: async ({ body, user, file }) => {
        try {
            const id = Number(body.id);
            const banner = id ? await adminDbController.app.getBannerById(id) : null;
            if (!banner) throw Error.NotFound("Banner not found");

            const fields = bannerFields(body);
            const start = fields.start_date !== undefined ? fields.start_date : banner.start_date;
            const end = fields.end_date !== undefined ? fields.end_date : banner.end_date;
            if (start && end && new Date(end) < new Date(start)) {
                throw Error.BadRequest("The end date is before the start date");
            }

            if (body.place !== undefined) {
                if (!BANNER_PLACES.includes(body.place)) throw Error.BadRequest("Pick where the banner shows");
                fields.place = body.place;
            }
            if (body.type !== undefined) {
                if (!BANNER_TYPES.includes(body.type)) throw Error.BadRequest("Pick a placement");
                fields.type = body.type;
            }
            if (body.store_id !== undefined) fields.store_id = Number(body.store_id) || null;
            if (body.issub !== undefined) fields.issub = body.issub === true || body.issub === "true";
            if (body.status !== undefined) {
                if (!["active", "inactive"].includes(body.status)) throw Error.BadRequest("Invalid status");
                fields.status = body.status;
            }
            if (file) {
                const uploaded = await uploadToS3(file, "banner");
                if (!uploaded || !uploaded.key) throw new Error("Upload failed");
                fields.image = "/" + uploaded.key;
            }

            if ((fields.place ?? banner.place) !== "web" && (fields.type ?? banner.type) === "sub2") {
                throw Error.BadRequest("Section Two is only for website banners");
            }

            await adminDbController.app.updateBanner(id, fields);
            return "Banner Updated Successfully";
        } catch (error) {
            console.log("🚀 ~ updateBanner error:", error);
            if (error && error.type && error.code) throw error;
            throw Error.SomethingWentWrong("Failed to update banner");
        }
    },
    // Copy of a banner (same picture and settings), paused so it doesn't go
    // live until the admin turns it on.
    duplicateBanner: async ({ body, user }) => {
        try {
            const banner = await adminDbController.app.getBannerById(Number(body.id));
            if (!banner) throw Error.NotFound("Banner not found");
            const { id, ...copy } = banner;
            await adminDbController.Models.Banner.create({
                ...copy,
                name: `${banner.name || `Banner #${banner.id}`} (copy)`.slice(0, 120),
                status: "inactive",
                date: new Date(),
                created_by: user?.id || null,
                updated_at: null,
            });
            return "Banner Duplicated";
        } catch (error) {
            console.log("🚀 ~ duplicateBanner error:", error);
            if (error && error.type && error.code) throw error;
            throw Error.SomethingWentWrong("Failed to duplicate banner");
        }
    },
    downloadBookingPDF: async (req) => {
    try {
        const bookingId = req.params.id;
        const pdfBuffer = await adminDbController.app.generateBookingPDF(bookingId);
        return pdfBuffer;
    } catch (error) {
        throw error;
    }
    },
    getInvoicePartnersToday: async ({ body } = {}) => {
        try {
            return await adminDbController.app.getInvoicePartnersToday(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getInvoicePartnersToday:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to fetch today's invoice partners");
        }
    },
    getInvoiceDetailsForPartner: async ({ body }) => {
        try {
            return await adminDbController.app.getInvoiceDetailsForPartner(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getInvoiceDetailsForPartner:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to fetch invoice details");
        }
    },
    markInvoicePayout: async ({ body, user }) => {
        try {
            return await adminDbController.app.markInvoicePayout({
                ...(body || {}),
                marked_by: user?.id ?? null,
            });
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ markInvoicePayout:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to mark invoice as paid");
        }
    },
    undoInvoicePayout: async ({ body }) => {
        try {
            return await adminDbController.app.undoInvoicePayout(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ undoInvoicePayout:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to undo invoice payout");
        }
    },
    getPartnersNeedingManualSubscription: async () => {
        try {
            return await adminDbController.app.getPartnersNeedingManualSubscription();
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getPartnersNeedingManualSubscription:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to fetch partners needing subscription");
        }
    },
    getAllManualPartnerSubscriptions: async () => {
        try {
            return await adminDbController.app.getAllManualPartnerSubscriptions();
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getAllManualPartnerSubscriptions:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to fetch partner subscriptions");
        }
    },
    assignManualPartnerSubscription: async ({ body }) => {
        try {
            return await adminDbController.app.assignManualPartnerSubscription(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ assignManualPartnerSubscription:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to assign partner subscription");
        }
    },
    updateManualPartnerSubscription: async ({ body }) => {
        try {
            return await adminDbController.app.updateManualPartnerSubscription(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ updateManualPartnerSubscription:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to update partner subscription");
        }
    },
    deactivateManualPartnerSubscription: async ({ body }) => {
        try {
            return await adminDbController.app.deactivateManualPartnerSubscription(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ deactivateManualPartnerSubscription:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to deactivate partner subscription");
        }
    },
    resetAllUserPaidBookingCounts: async () => {
        try {
            return await adminDbController.app.resetAllUserPaidBookingCounts();
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ resetAllUserPaidBookingCounts:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to reset user booking counts");
        }
    },
    downloadInvoicePDF: async (req) => {
        try {
            const partnerId = req.params.partnerId;
            const date = req.body?.date || req.query?.date || null;
            return await adminDbController.app.generateInvoicePDFForPartner({
                partner_id: partnerId,
                date,
            });
        } catch (error) {
            throw error;
        }
    },
    getInvoicePartnersMonthly: async ({ body } = {}) => {
        try {
            return await adminDbController.app.getInvoicePartnersMonthly(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getInvoicePartnersMonthly:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to fetch monthly invoice partners");
        }
    },
    getMonthlyInvoiceDetailsForPartner: async ({ body }) => {
        try {
            return await adminDbController.app.getInvoiceDetailsForPartnerMonthly(body || {});
        } catch (error) {
            if (error.status) throw error;
            console.log("🚀 ~ getMonthlyInvoiceDetailsForPartner:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to fetch monthly invoice details");
        }
    },
    downloadMonthlyInvoicePDF: async (req) => {
        try {
            const partnerId = req.params.partnerId;
            const month = req.body?.month || req.query?.month || null;
            return await adminDbController.app.generateMonthlyInvoicePDFForPartner({
                partner_id: partnerId,
                month,
            });
        } catch (error) {
            throw error;
        }
    },
    updaterefundBookingStatus: async ({ body, user }) => {
        try {
            const getappoinment = await adminDbController.app.getappointmentbyid(body.id);

            const updateStatus = await adminDbController.app.updateRefundBookingStatus({ body, user });
            if (updateStatus) {
                // Skip it if a Razorpay refund that failed already sent "refund initiated".
                if (getappoinment && !getappoinment.refund_notice) {
                    await sendBookingRefundWhatsApp(getappoinment.id, updateStatus.refund_amount);
                }
                return updateStatus.refund_method === "wallet"
                    ? `₹${updateStatus.refund_amount} credited to the customer's wallet`
                    : "Booking refund status updated successfully";
            } else {
                throw Error.NotFound("No Booking Found");
            }
        } catch (error) {
            console.log("🚀 ~ error:", error)
            // keep the rule's own message ("Only cancelled or completed bookings…")
            if (error && error.type && error.code) {
                throw error;
            }
            throw Error.SomethingWentWrong("Failed to update booking refund status");
        }
    },
    // Refund to the customer's Gloup wallet (credited at once); see bookingRefundService.js.
    walletRefundBooking: async ({ body, user }) => {
        try {
            const { amount, walletBalance } = await refundToWallet({ bookingId: body?.id, adminId: user?.id || null });
            return `₹${amount} added to the customer's wallet (balance ₹${walletBalance})`;
        } catch (error) {
            if (error instanceof RefundError) throw Error.BadRequest(error.message);
            console.error("walletRefundBooking error:", error);
            if (error && error.type && error.code) throw error;
            throw Error.SomethingWentWrong("Failed to refund to the wallet");
        }
    },
    // Ask Razorpay about a refund that is still "Refunding"; see bookingRefundService.js.
    checkRefundStatus: async ({ body }) => {
        try {
            const { status, reason } = await checkRazorpayRefund({ bookingId: body?.id });
            const message = {
                processed: "Razorpay confirmed the refund - the booking is now Refunded",
                pending: "Razorpay is still processing this refund",
                failed: "Razorpay couldn't complete this refund - you can refund the booking again",
                not_started: `${reason} - you can refund the booking again`,
            }[status];
            return { status, message };
        } catch (error) {
            if (error instanceof RefundError) throw Error.BadRequest(error.message);
            console.error("checkRefundStatus error:", error);
            if (error && error.type && error.code) throw error;
            throw Error.SomethingWentWrong("Failed to check the refund");
        }
    },
    // Instant or normal (5-7 days) refund through Razorpay; see bookingRefundService.js.
    razorpayRefundBooking: async ({ body, user }) => {
        const speed = String(body?.speed || "").toLowerCase();
        try {
            const result = await startRazorpayRefund({ bookingId: body?.id, speed, adminId: user?.id || null });
            const amount = `₹${result.amount}`;
            if (result.status === "processed") {
                return result.speed === "instant"
                    ? `${amount} refunded instantly to the customer`
                    : `${amount} refund sent to the bank - the customer gets it in 5-7 business days`;
            }
            return speed === "instant"
                ? `Instant refund of ${amount} started - waiting for Razorpay to confirm it`
                : `Refund of ${amount} started - the customer gets it in 5-7 business days`;
        } catch (error) {
            if (error instanceof RefundError) throw Error.BadRequest(error.message);
            console.error("razorpayRefundBooking error:", error);
            if (error && error.type && error.code) throw error;
            throw Error.SomethingWentWrong("Failed to start the refund");
        }
    },
    createDefaultTimeSlot: async ({ body, user }) => {
        try {
            const createTimeSlot = await adminDbController.app.createDefaultTimeSlot(body.storeId);
            if (createTimeSlot) {
                return "Default Time Slot Created Successfully";
            } else {
                throw Error.NotFound("Failed to create default time slot");
            }
        } catch (error) {
            console.log("🚀 ~ createDefaultTimeSlot:async ~ error:", error);
            throw Error.SomethingWentWrong("Failed to create default time slot");
        }
    },
    blockAndUnblockSlot: async ({ body, user }) => {
        try {
            const result = await adminDbController.app.blockAndUnblockSlot(body.storeId, body.slotId, body.status, body.date);
            if (result) {
                return "Time Slot Updated Successfully";
            } else {
                throw Error.NotFound("Failed to update time slot");
            }
        } catch (error) {
            console.log("🚀 ~ blockAndUnblockSlot:async ~ error:", error);
            if (error && error.type && error.code) {
                throw error;
            }
            throw Error.SomethingWentWrong("Failed to update time slot");
        }
    },
    getBlockedSlots: async ({ body, user }) => {
        try {
            const blockedSlots = await adminDbController.app.getBlockedSlots(body.storeId, body.date);
            if (blockedSlots) {
                return blockedSlots;
            } else {
                return [];
            }
        } catch (error) {
            console.log("🚀 ~ getBlockedSlots:async ~ error:", error)
                throw Error.SomethingWentWrong("Failed to fetch blocked slots")
        }
    },
    getamenitylist: async () => {
        try {
            return (await adminDbController.app.getamenitylist()) || [];
        } catch (error) {
            console.log("🚀 ~ getamenitylist:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch amenities")
        }
    },
    getlanguage: async ({ body, user }) => {
        try {
            const languages = await adminDbController.app.getlanguagelist();
            if (languages) {
                return languages;
            } else {
                return [];
            }
        } catch (error) {
            console.log("🚀 ~ getlanguage:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch languages")
        }
    },
    getserviceprovidedfor: async ({ body, user }) => {
        try {
            const options = await adminDbController.app.getserviceprovidedforlist();
            if (options) {
                return options;
            } else {                
                return [];
            }
        } catch (error) {
            console.log("🚀 ~ getserviceprovidedfor:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch service options")
        }
    },
    getallpartnersubscription: async ({ body, user }) => {
        try {
            const subscriptions = await adminDbController.app.getallpartnersubscription(body);
            if (subscriptions) {
                return subscriptions;
            } else {
                return [];
            }
        } catch (error) {
            console.log("🚀 ~ getallpartnersubscription:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch partner subscriptions")
        }
    },
    getpartnersubscriptionbyid: async ({ body, user }) => {
        try {
            const subscription = await adminDbController.app.getpartnersubscriptionbyid(body);
            if (subscription) {
                return subscription;
            }
                else {
                throw Error.NotFound("No Subscription Found");
            }
        } catch (error) {
            console.log("🚀 ~ getpartnersubscriptionbyid:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch partner subscription by ID")
        }
    },
    updatepartnersubscription: async ({ body, user }) => {
        try {
            const updateStatus = await adminDbController.app.updatepartnersubscription(body);
            if (updateStatus) {
                return "Partner Subscription Updated Successfully";
            }
            else {
                throw Error.NotFound("No Subscription Found");
            }
        } catch (error) {
            console.log("🚀 ~ updatepartnersubscription:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to update partner subscription")
        }
    },
    deletepartnersubscription: async ({ body, user }) => {
        try {
            const deleteStatus = await adminDbController.app.deletepartnersubscription(body);
            if (deleteStatus) {
                return "Partner Subscription Deleted Successfully";
            }
            else {
                throw Error.NotFound("No Subscription Found");
            }
        } catch (error) {
            console.log("🚀 ~ deletepartnersubscription:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to delete partner subscription")
        }
    },
    getallpartnersubscriptionfeatures: async ({ body, user }) => {
        try {
            const subscriptions = await adminDbController.app.getallpartnersubscriptionfeatures(body);
            if (subscriptions) {
                return subscriptions;
            } else {
                return [];
            }
        } catch (error) {
            console.log("🚀 ~ getallpartnersubscriptionfeatures:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to fetch partner subscriptions")
        }
    },
    addpartnersubscription: async ({ body, user }) => {
        try {
            const addStatus = await adminDbController.app.addpartnersubscription(body);
            if (addStatus) {
                return "Partner Subscription Added Successfully";
            }
            else {
                throw Error.NotFound("Failed to add subscription");
            }
        } catch (error) {
            console.log("🚀 ~ addpartnersubscription:async ~ error:", error)
            throw Error.SomethingWentWrong("Failed to add partner subscription")
        }
    },
    updateservicecategoryimage: async ({ body, user, file }) => {
        try {
            if (!body.category_id) {
                throw Error.BadRequest("category_id is required");
            }
            if (!file || !file.originalname) {
                throw Error.NotFound("No file found");
            }
            
            // Upload to S3 (GCS actually)
            const uploaded = await uploadToS3(file, "uploads/common/service-category/" + body.category_id);
            
            if (!uploaded || !uploaded.url || !uploaded.key) {
                throw new Error("Upload failed");
            }
            
            const updated = await adminDbController.app.updateservicecategoryimage(body.category_id, uploaded.key);
            
            if (updated) {
                return {
                    message: "Category Image Updated Successfully",
                    image: "https://storage.googleapis.com/gloup-images/" + uploaded.key
                };
            } else {
                throw Error.NotFound("No Category Found");
            }
        } catch (error) {
            console.log("🚀 ~ updateservicecategoryimage:async ~ error:", error);
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to update category image");
        }
    },

    /**
     * Store holidays (one-off + weekly) — admin manages any salon via store_id.
     */
    _resolveStoreId: (body = {}) => {
        const storeId = Number(body.store_id ?? body.storeId);
        if (!Number.isInteger(storeId) || storeId <= 0) {
            throw Error.BadRequest("store_id is required");
        }
        return storeId;
    },

    listStoreHolidays: async ({ body }) => {
        try {
            const storeId = Adminappmiddleware.app._resolveStoreId(body);
            const from = body?.from || null;
            const to = body?.to || null;
            return await partnerDbController.app.listPartnerHolidaysBundle(
                storeId,
                from,
                to
            );
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to list store holidays");
        }
    },

    addStoreHoliday: async ({ body }) => {
        try {
            const storeId = Adminappmiddleware.app._resolveStoreId(body);
            const date = body?.date;
            const reason = body?.reason ?? null;
            if (!date) throw Error.BadRequest("date is required (YYYY-MM-DD)");

            const result = await partnerDbController.app.addStoreHoliday(
                storeId,
                date,
                reason
            );

            try {
                const { sendBookingCancelledNotifications } = await import(
                    "../../core/utils/bookingNotifications.js"
                );
                for (const booking of result.cancelled_bookings || []) {
                    await sendBookingCancelledNotifications(booking, reason);
                }
            } catch (notifyErr) {
                console.warn(
                    "[Admin Holiday] Cancel notifications failed:",
                    notifyErr?.message || notifyErr
                );
            }

            return {
                holiday: result.holiday,
                cancelled_count: result.cancelled_count,
            };
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong(
                error.message || "Failed to add store holiday"
            );
        }
    },

    removeStoreHoliday: async ({ body }) => {
        try {
            const storeId = Adminappmiddleware.app._resolveStoreId(body);
            const date = body?.date;
            if (!date) throw Error.BadRequest("date is required (YYYY-MM-DD)");
            return await partnerDbController.app.removeStoreHoliday(storeId, date);
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong(
                error.message || "Failed to remove store holiday"
            );
        }
    },

    addWeeklyHoliday: async ({ body }) => {
        try {
            const storeId = Adminappmiddleware.app._resolveStoreId(body);
            const weekday = body?.weekday ?? body?.day;
            const reason = body?.reason ?? null;
            if (weekday === undefined || weekday === null || weekday === "") {
                throw Error.BadRequest(
                    "weekday is required (0-6 or Sunday…Saturday)"
                );
            }

            const result = await partnerDbController.app.addWeeklyHoliday(
                storeId,
                weekday,
                reason
            );

            try {
                const { sendBookingCancelledNotifications } = await import(
                    "../../core/utils/bookingNotifications.js"
                );
                for (const booking of result.cancelled_bookings || []) {
                    await sendBookingCancelledNotifications(
                        booking,
                        reason ||
                            `Weekly holiday (${result.weekly?.weekday_name || ""})`
                    );
                }
            } catch (notifyErr) {
                console.warn(
                    "[Admin Holiday] Weekly cancel notifications failed:",
                    notifyErr?.message || notifyErr
                );
            }

            return {
                weekly: result.weekly,
                cancelled_count: result.cancelled_count,
            };
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong(
                error.message || "Failed to add weekly holiday"
            );
        }
    },

    removeWeeklyHoliday: async ({ body }) => {
        try {
            const storeId = Adminappmiddleware.app._resolveStoreId(body);
            const weekday = body?.weekday ?? body?.day;
            if (weekday === undefined || weekday === null || weekday === "") {
                throw Error.BadRequest(
                    "weekday is required (0-6 or Sunday…Saturday)"
                );
            }
            return await partnerDbController.app.removeWeeklyHoliday(
                storeId,
                weekday
            );
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong(
                error.message || "Failed to remove weekly holiday"
            );
        }
    },
}
