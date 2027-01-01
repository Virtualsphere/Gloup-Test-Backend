import require from "requirejs";
import crypto from 'crypto';
import * as Error from "../../core/errors/ErrorConstant.js";
import { PayloadCompiler } from "../../core/inc/access/PayloadCompiler.js";
import { authentications } from "../../core/utils/jwt.js";
import { NodeMailerfunction } from "../../core/utils/nodemailer.js";
import { messagingFunction } from "../../core/utils/msg91.js";
import { userDbController } from "../../core/database/Controller/userDbController.js";
import Razorpay from "razorpay";
var CryptoJS = require("crypto-js");
import dotenv from "dotenv";
import { addfavourites, deletereview, getwalletamount, initiaterefund, topsaloons } from "../controller/userappcontroller.js";
import { connection } from "../../core/database/connection.js";
import { Sequelize } from "sequelize";
import {
    sendBookingCancelledNotifications,
    sendPartnerBookingCancelledAlert,
    sendBookingConfirmedNotifications,
    sendBookingRescheduledNotifications,
} from "../../core/utils/bookingNotifications.js";
import { creditUserWallet, debitUserWallet, debitUpToUserWallet, InsufficientFundsError } from "../../core/services/walletService.js";
import { creditVerifiedTopUp, registerTopUpOrder, TopUpError } from "../../core/services/walletTopupService.js";
import { verifyPayment } from "../../core/services/razorpayVerify.js";
import { finalizeBookingPayment } from "../../core/services/bookingPaymentService.js";
import { deriveBillLines } from "../../core/services/billLines.js";
import { withBookingReservation, SlotFullError, SlotNotFoundError, CouponLimitError } from "../../core/services/bookingGuards.js";
import axios from "axios";
import { formatNearbyStores, formatSalonList, formatTopSalons, formatSalonResponse, formatCouponResponse, formatWelcomeOffer, formatReviewListV2 } from "../../core/services/ResponseFormatter.js";
import { broadcastNewBooking } from "../../core/utils/sseManager.js";
import { sendBookingConfirmedWhatsApp, getBookingWhatsAppPayload } from "../../core/utils/whatsappNotification.js";
import { resolveDiscountedAmount, getActiveCategoryDiscountsMap } from "../../core/utils/servicePricing.js";
import { attachOfferPrices, countOfferView } from "../../core/utils/storeOffers.js";
import { rankBoostedFirst, countBoostImpressions } from "../../core/utils/storeBoosts.js";
import { countProfileView } from "../../Partner/insights/analyticsService.js";
import {
    isCouponValidForContext,
    deduplicateCategoriesByName,
    applyServicePricing,
} from "../../core/utils/sqlAndCouponHelpers.js";
import {
    recordAppEvents,
    recordAppHeartbeat,
    claimUserSessionTouch,
    recordAttribution,
    recordFeedback,
    recordUserEvent,
} from "../../core/utils/appUsageTracker.js";
import { parseLocation, recordUserLocation } from "../../core/utils/userLocation.js";
import { buildAppointmentDateTime } from "../../core/schema/formats.js";
import { isPaidBooking } from "../../core/utils/refunds.js";
import { BANNER_ORDER, liveBannerWhere } from "../../core/utils/banners.js";
import { normalizeWeekday, weekdayName } from "../../core/utils/storeHolidays.js";
import { refundToWallet } from "../../core/services/bookingRefundService.js";



// "service_ids" arrives as an array (body) or "1,2,3" (query string).
const parseServiceIds = (raw) =>
    (Array.isArray(raw) ? raw : String(raw ?? "").split(","))
        .map((v) => Number(v))
        .filter((n) => Number.isFinite(n) && n > 0);

const admin = require('firebase-admin');


dotenv.config();


const razorpay = new Razorpay({
    key_id: process.env.RZ_PAY_ID,
    key_secret: process.env.RZ_PAY_KEY
});

const CUSTOMER_NAME_MAX_LENGTH = 100;
const PHONE_REGEX = /^[6-9]\d{9}$/; // Indian mobile numbers
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const normalizeGender = (value) => {
    if (value == null) return null;
    const g = String(value).trim().toLowerCase();
    if (g === 'male' || g === 'm' || g === 'men') return 'male';
    if (g === 'female' || g === 'f' || g === 'women') return 'female';
    return null;
};

const normalizeIndianMobileNumber = (value) => {
    if (value == null) return null;
    let digits = String(value).trim().replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('0')) {
        digits = digits.slice(1);
    } else if (digits.length === 12 && digits.startsWith('91')) {
        digits = digits.slice(2);
    }
    if (digits.length === 10 && PHONE_REGEX.test(digits)) {
        return digits;
    }
    return null;
};



const badRequest = (message) => {
    const error = Error.BadRequest(message);
    error.status = 400;
    return error;
};

/**
 * Validates and normalizes the customer contact block sent with an order.
 * Falls back to the authenticated user's profile so that older app builds
 * (which do not send these fields) keep working.
 */
function validateCustomerContact({ customer_name, customer_phone, customer_email }) {
    const name = (customer_name ?? '').toString().trim();
    const rawPhone = (customer_phone ?? '').toString().trim();
    const email = (customer_email ?? '').toString().trim().toLowerCase();

    if (!name) {
        throw badRequest("Customer name is required");
    }
    if (name.length > CUSTOMER_NAME_MAX_LENGTH) {
        throw badRequest(`Customer name must be at most ${CUSTOMER_NAME_MAX_LENGTH} characters`);
    }
    if (!rawPhone) {
        throw badRequest("Customer phone number is required");
    }
    const phone = normalizeIndianMobileNumber(rawPhone);
    if (!phone) {
        throw badRequest("Customer phone number must be a valid 10-digit Indian mobile number");
    }
    if (!email) {
        throw badRequest("Customer email is required");
    }
    if (!EMAIL_REGEX.test(email)) {
        throw badRequest("Customer email is not a valid email address");
    }

    return { name, phone, email };
}

// Helper functions for map clustering
function performClustering(markers, zoom, bounds) {
    const GRID_SIZE = getGridSize(zoom);
    const clusterMap = new Map();
    const outliers = [];
    const MIN_CLUSTER_SIZE = 3;

    markers.forEach(marker => {
        const lat = parseFloat(marker.lat);
        const lng = parseFloat(marker.lng);

        const gridX = Math.floor(lng / GRID_SIZE);
        const gridY = Math.floor(lat / GRID_SIZE);
        const gridKey = `${gridX},${gridY}`;

        if (!clusterMap.has(gridKey)) {
            clusterMap.set(gridKey, []);
        }
        clusterMap.get(gridKey).push(marker);
    });

    const clusters = [];
    let clusterIdCounter = 1;

    clusterMap.forEach((markersInCell) => {
        if (markersInCell.length >= MIN_CLUSTER_SIZE) {
            const avgLat = markersInCell.reduce((sum, m) => sum + parseFloat(m.lat), 0) / markersInCell.length;
            const avgLng = markersInCell.reduce((sum, m) => sum + parseFloat(m.lng), 0) / markersInCell.length;
            const avgRating = markersInCell.reduce((sum, m) => sum + parseFloat(m.rating), 0) / markersInCell.length;
            const hasPremium = markersInCell.some(m => m.isPremium);

            const lats = markersInCell.map(m => parseFloat(m.lat));
            const lngs = markersInCell.map(m => parseFloat(m.lng));

            clusters.push({
                id: `cluster_${clusterIdCounter++}`,
                type: "cluster",
                lat: avgLat,
                lng: avgLng,
                count: markersInCell.length,
                avgRating: Math.round(avgRating * 10) / 10,
                hasPremium,
                bounds: {
                    northEast: { lat: Math.max(...lats), lng: Math.max(...lngs) },
                    southWest: { lat: Math.min(...lats), lng: Math.min(...lngs) }
                }
            });
        } else {
            markersInCell.forEach(m => {
                outliers.push({
                    id: m.id,
                    type: "marker",
                    name: m.name,
                    lat: parseFloat(m.lat),
                    lng: parseFloat(m.lng),
                    rating: parseFloat(m.rating),
                    isPremium: Boolean(m.isPremium),
                    isFavorite: Boolean(m.isFavorite)
                });
            });
        }
    });

    return { clusters, outliers };
}

function getGridSize(zoom) {
    const gridSizes = {
        1: 10.0, 2: 5.0, 3: 2.5, 4: 1.25, 5: 0.625,
        6: 0.3125, 7: 0.15625, 8: 0.078125, 9: 0.0390625,
        10: 0.01953125, 11: 0.009765625, 12: 0.0048828125, 13: 0.00244140625
    };
    return gridSizes[zoom] || 0.001;
}

export class userappmiddleware { }

userappmiddleware.user = {
    getprofile: async (user) => {
        try {
            const res = await userDbController.app.getprofile(user.id);

            return res
        } catch (error) {
            throw Error.SomethingWentWrong()
        }
    },
    getallstores: async ({ body, user }) => {
        try {
            if (user !== null && user !== undefined) {
                const { latitude, longitude } = body;
                if (!latitude || !longitude) {
                    throw Error.SomethingWentWrong("Latitude and Longitude are required");
                }

                // const max_radius = await userDbController.app.getmaxradius(body);

                const max_radius_m = 500000;

                const dLat = max_radius_m / 111045;
                const dLng = max_radius_m / (111045 * Math.cos(latitude * Math.PI / 180));
                const minLat = latitude - dLat, maxLat = latitude + dLat;
                const minLng = longitude - dLng, maxLng = longitude + dLng;

                const nearbyStores = await userDbController.app.getnearbystores(latitude, longitude, minLat, maxLat, minLng, maxLng);


                const fetchallstores = user ? await userDbController.app.getallfavourites(user.id) : [];




                const new_array = Array.isArray(fetchallstores) ? fetchallstores.map((item) => item.store_id) : [];

                const storePromises = nearbyStores.map(store => {
                    // Parse images if it's a string
                    if (typeof store.images === "string") {
                        try {
                            store.images = JSON.parse(store.images);
                        } catch (parseError) {
                        }
                    }


                    // Return a promise for each store
                    return userDbController.app.getstorereviews(store)
                        .then(reviews => {
                            // Calculate average rating 
                            store.is_favourite = new_array.includes(store.store_id) ? true : false;
                            const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                            const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                            store.averagerating = averageRating;
                            return store;
                        })
                        .catch(error => {
                            store.averagerating = 0;
                            return store;
                        });
                });

                // Wait for all store promises to resolve
                const stores = await Promise.all(storePromises);

                return stores;
            } else {
                const { latitude, longitude } = body;
                if (!latitude || !longitude) {
                    throw Error.SomethingWentWrong("Latitude and Longitude are required");
                }

                const max_radius = await userDbController.app.getmaxradius(body);

                const max_radius_m = max_radius

                const dLat = max_radius_m / 111045;
                const dLng = max_radius_m / (111045 * Math.cos(latitude * Math.PI / 180));
                const minLat = latitude - dLat, maxLat = latitude + dLat;
                const minLng = longitude - dLng, maxLng = longitude + dLng;

                const nearbyStores = await userDbController.app.getnearbystores(latitude, longitude, minLat, maxLat, minLng, maxLng);

                const storePromises = nearbyStores.map(store => {
                    if (typeof store.images === "string") {
                        try {
                            store.images = JSON.parse(store.images);
                        } catch (parseError) {
                        }
                    }

                    return userDbController.app.getstorereviews(store)
                        .then(reviews => {
                            store.is_favourite = false;
                            const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                            const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                            store.averagerating = averageRating;
                            return store;
                        })
                        .catch(error => {
                            store.averagerating = 0;
                            return store;
                        });
                });


                const stores = await Promise.all(storePromises);

                return stores;
            }

        } catch (error) {
            throw Error.SomethingWentWrong("could not get nearby stores")
        }
    },
    addfavourites: async ({ store_id }, user) => {
        try {

            if (!store_id) {
                throw Error.SomethingWentWrong("not enough data")
            }

            const getfavourites = await userDbController.app.getfavourites(store_id, user.id);

            const ids = Array.isArray(getfavourites) ? getfavourites.map((item) => item.store_id) : [];

            if (ids.includes(store_id)) {
                const deletefavourites = await userDbController.app.deletefavourites_1(store_id, user.id);

                if (!deletefavourites) {
                    throw Error.SomethingWentWrong("could not delete favourites")
                }

                return "Store Removed From Favourites Successfully";
            }

            const res = await userDbController.app.addfavourites(store_id, user.id);


            return "favourites added sucssesfully"


        } catch (error) {
            throw Error.SomethingWentWrong()
        }
    },
    getfavourites: async ({ id }) => {
        try {
            const getfavourites = await userDbController.app.getfavourites_1(id);


            const ids = Array.isArray(getfavourites) ? getfavourites.map((item) => item.store_id) : [];

            let data = []

            for (const id of ids) {
                const res = await userDbController.app.getstores(id);

                // Check if res is an array and has at least one item
                if (Array.isArray(res) && res.length > 0 && res[0]) {
                    // Parse images if it's a string
                    if (res[0].images && typeof res[0].images === "string") {
                        try {
                            res[0].images = JSON.parse(res[0].images);
                        } catch (error) {
                        }
                    }

                    data.push(res[0]);
                } else if (res && !Array.isArray(res)) {
                    // If res is not an array but exists (maybe a single object)
                    if (res.images && typeof res.images === "string") {
                        try {
                            res.images = JSON.parse(res.images);
                        } catch (error) {
                        }
                    }

                    data.push(res);
                }
            }


            for (const item of data) {
                const reviews = await userDbController.app.getstorereviews(item);
                const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                item.averagerating = averageRating;
            }


            return data

        } catch (error) {
            throw Error.SomethingWentWrong()
        }
    },
    deletefavourites: async ({ body, user }) => {
        try {
            const res = await userDbController.app.deletefavourites(body, user.id);


            return "favourites deleted sucssessfully "

        } catch (error) {
            throw Error.SomethingWentWrong()
        }
    },
    addreview: async ({ body, user }) => {
        //////console.log("🚀 ~ addreview: ~ body:", body)
        try {
            const getreview = await userDbController.app.getreview(body, user.id);

            if (getreview && getreview !== null && getreview !== undefined) {
                throw Error.SomethingWentWrong("You have already added a review for this store")
            }

            const res = await userDbController.app.addreview(body, user.id);

            return "Review Added Successfully"
        } catch (error) {
            const message = error?.message || "";
            if (message.includes("already added a review")) {
                throw error;
            }
            throw Error.SomethingWentWrong()
        }
    },
    getallreview: async ({ body, user }) => {
        try {
            const res = await userDbController.app.getallreview(body, user.id);

            res.forEach((item) => {
                item.store_images = JSON.parse(item.store_images);
            })

            return res
        } catch (error) {
            throw Error.SomethingWentWrong()
        }
    },

    updaterating: async ({ body, user }) => {
        //////console.log("🚀 ~ updaterating: ~ body:", body)
        try {
            const res = await userDbController.app.updaterating(body, user.id);

            return "Rating Updated Successfully"
        } catch (error) {
            throw Error.SomethingWentWrong()
        }
    },

    deletereview: async ({ body, user }) => {
        try {
            const res = await userDbController.app.deletereview(body, user.id);

            return "Review Deleted Successfully"
        } catch (error) {
            throw Error.SomethingWentWrong()
        }
    },
    getinvitecode: async ({ body, user }) => {
        try {
            const res = await userDbController.app.getinvitecode(body, user.id);

            if (!res) {
                throw Error.SomethingWentWrong("No Invite Code Found")
            }

            return res
        } catch (error) {
            throw Error.SomethingWentWrong()
        }
    },

    verifyinvitecode: async ({ body, user }) => {
        try {
            const founduser = await userDbController.app.verifyinvitecode(body, user.id);

            if (!founduser || founduser === undefined || founduser === null || founduser.id == null) {
                throw Error.SomethingWentWrong("Invalid Invite Code")
            } else {

                if (founduser.id == user.id) {
                    throw Error.SomethingWentWrong("You cannot use your own invite code")
                }
                const add_amount = 10;

                await creditUserWallet({ userId: founduser.id, amount: add_amount });


                const description = `${founduser.firstname} Joined`;


                const type = 'credit'

                const updatelogs = await userDbController.app.addlogs(add_amount, founduser.id, type, description);
                if (!updatelogs) {
                    throw Error.SomethingWentWrong("could not update logs")
                }
                return "Invite Code Verified Successfully, Wallet Updated"
            }

        } catch (error) {
            throw Error.SomethingWentWrong("Invalid Invite Code")
        }
    },
    initiaterefund: async ({ body, user }) => {
        try {
            const get_ordrer = await userDbController.app.getorder(body, user.id);

            if (!get_ordrer || get_ordrer === null) {
                throw Error.SomethingWentWrong("No Order Found")
            }

            if (get_ordrer.status === "cancelled") {
                throw Error.SomethingWentWrong("Order already cancelled")
            }

            // booking_date is date-only (05:30 IST); the appointment time is
            // the slot's start, so measure the 2 hours from day + Slots.from.
            const slot = get_ordrer.slot_id
                ? await userDbController.Models.Slots.findOne({ where: { id: get_ordrer.slot_id }, raw: true })
                : null;
            const appointmentAt = new Date(buildAppointmentDateTime(get_ordrer.booking_date, slot?.from));

            // Paid and cancelled more than 2 hours before the appointment →
            // refund. An unpaid or within-2-hours cancellation cancels without refund.
            if (isPaidBooking(get_ordrer) && appointmentAt - new Date() > 2 * 60 * 60 * 1000) {

                const cancel_ortder = await userDbController.app.cancelorder(body, user.id);
                if (!cancel_ortder) {
                    throw Error.SomethingWentWrong("could not cancel order")
                }

                const refund = await userDbController.app.initiaterefund(get_ordrer, body, user.id);
                if (!refund) {
                    throw Error.SomethingWentWrong();
                }

                // "Booking cancelled" WhatsApp + SMS + push (fire and forget).
                void sendBookingCancelledNotifications(get_ordrer, body?.reason, { by: "user" });
                void sendPartnerBookingCancelledAlert(get_ordrer, { refunded: true });

                // A wallet refund is instant (Help & support says so): credit it now
                // instead of waiting for an admin. If it fails, the request stays
                // open for the admin panel, as before.
                if (refund.is_wallet) {
                    try {
                        await refundToWallet({ bookingId: get_ordrer.id });
                        return "Your booking is cancelled and the refund is in your GloUp wallet.";
                    } catch (walletError) {
                        console.error(`[Refund] instant wallet refund failed for booking ${get_ordrer.id}:`, walletError?.message || walletError);
                    }
                }

                return "Your order has been cancelled and a refund will be processed within 3 to 5 business days.";

            } else {

                const cancel_ortder = await userDbController.app.cancelorder(body, user.id);
                if (!cancel_ortder) {
                    throw Error.SomethingWentWrong("could not cancel order")
                }

                // A paid booking cancelled without a refund still gets the cancelled message.
                if (isPaidBooking(get_ordrer)) {
                    void sendBookingCancelledNotifications(get_ordrer, body?.reason, { by: "user" });
                    void sendPartnerBookingCancelledAlert(get_ordrer, { refunded: false });
                }

                return "Order cancelled successfully";
            }

        } catch (error) {
            //console.log("🚀 ~ initiaterefund: ~ error:", error)
            throw Error.SomethingWentWrong("could not initiate refund")
        }
    },
    updatebooking: async ({ body, user }) => {
        try {

            const getbooking = await userDbController.app.getbooking(body, user.id);

            if (!getbooking || getbooking === null || getbooking === undefined) {
                throw Error.SomethingWentWrong("No Booking Found")
            }

            // if(new Date(getbooking.booking_date) - new Date() < 8 * 60 * 60 * 1000){
            //     throw Error.SomethingWentWrong("You cannot update booking within 8 hours of the appointment")
            // }

            if (getbooking.status === "cancelled" || getbooking.status === "completed") {
                throw Error.SomethingWentWrong("Cannot reschedule a cancelled or completed booking");
            }

            // Rescheduling closes 2 hours before the appointment, and the new
            // slot must not already be in the past.
            const [currentSlot, newSlot] = await Promise.all([
                getbooking.slot_id
                    ? userDbController.Models.Slots.findOne({ where: { id: getbooking.slot_id }, raw: true })
                    : null,
                body.slot_id
                    ? userDbController.Models.Slots.findOne({ where: { id: body.slot_id }, raw: true })
                    : null,
            ]);
            const currentAt = new Date(buildAppointmentDateTime(getbooking.booking_date, currentSlot?.from));
            if (currentSlot && !Number.isNaN(currentAt.getTime()) && currentAt - new Date() < 2 * 60 * 60 * 1000) {
                throw Error.BadRequest("Bookings can only be rescheduled up to 2 hours before the appointment");
            }
            const newAt = new Date(buildAppointmentDateTime(body.booking_date, newSlot?.from));
            if (newSlot && !Number.isNaN(newAt.getTime()) && newAt <= new Date()) {
                throw Error.BadRequest("Please pick a time slot that has not already passed");
            }

            // The slot before the change, for the "rescheduled from ... to ..." messages.
            const before = await getBookingWhatsAppPayload(getbooking.id).catch(() => null);

            const response = await userDbController.app.updatebookingdate(body, user.id);

            if (!response) {
                throw Error.SomethingWentWrong("could not update booking")
            }

            // WhatsApp + SMS to customer and salon, and a push (fire and forget).
            void sendBookingRescheduledNotifications(getbooking.id, before && {
                booking_date_fmt: before.booking_date_fmt,
                booking_time_fmt: before.booking_time_fmt,
            });

            return {
                message: "Booking Updated Successfully",
                id: getbooking.id,
                booking_date: body.booking_date,
                slot_id: body.slot_id,
                booking_code: `GLU-${getbooking.id}`,
                service_pin: String(
                    ((Number(getbooking.id) * 7919 + Number(getbooking.store_id || 1) * 104729) % 9000) + 1000
                ),
            };
        } catch (error) {
            ////console.log("🚀 ~ updatebooking: ~ error:", error)
            if (error?.type === "ClientException" || error?.name === "ClientException") throw error;
            throw Error.SomethingWentWrong("could not update booking")
        }
    },
    getransactions: async ({ body, user }) => {
        try {
            const transactions = await userDbController.app.gettransactions(body, user.id);

            if (!transactions || transactions.length === 0) {
                return [];
            }

            const items = transactions.map((raw) => (raw.get ? raw.get({ plain: true }) : { ...raw }));

            // Older rows say "Paid via GloUp Wallet for booking GLU-5621" or
            // "Refund for booking #5620"; show them as "Paid · Salon · GLU-5621"
            // like new ones (Figma 31).
            const legacy = /^(Paid via GloUp Wallet for booking GLU-|Refund for booking #)(\d+)$/;
            const bookingIds = [...new Set(items
                .map((it) => String(it.description || "").trim().match(legacy)?.[2])
                .filter(Boolean)
                .map(Number))];
            const storeNames = new Map();
            if (bookingIds.length > 0) {
                const rows = await connection.query(
                    "SELECT a.id, s.name FROM appointments a JOIN Store s ON s.id = a.store_id WHERE a.id IN (:ids)",
                    { replacements: { ids: bookingIds }, type: Sequelize.QueryTypes.SELECT }
                ).catch(() => []);
                for (const r of rows) storeNames.set(Number(r.id), String(r.name || "").trim());
            }

            return items.map((item) => {
                const match = String(item.description || "").trim().match(legacy);
                if (match) {
                    const id = Number(match[2]);
                    const kind = match[1].startsWith("Paid") ? "Paid" : "Refund";
                    item.description = [kind, storeNames.get(id), `GLU-${id}`].filter(Boolean).join(" · ");
                }
                const rawDate = item.date;
                return {
                    ...item,
                    transaction_amount: Number(item.transaction_amount ?? 0),
                    raw_date: rawDate,
                    date: rawDate
                        ? new Date(rawDate).toLocaleString("en-US", {
                            timeZone: "Asia/Kolkata",
                            year: "numeric",
                            month: "2-digit",
                            day: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                            second: "2-digit",
                            hour12: false,
                        })
                        : null,
                };
            });
        } catch (error) {
            throw Error.SomethingWentWrong("could not get transactions")
        }
    },
    getnotification: async ({ body, user }) => {
        try {
            if (!user || !user.id) {
                return [];
            }
            const notifications = await userDbController.app.getnotification(user.id);
            if (!Array.isArray(notifications) || notifications.length === 0) {
                return [];
            }

            return notifications.map((raw) => {
                const item = raw.get ? raw.get({ plain: true }) : { ...raw };
                if (typeof item.image === "string") {
                    try {
                        item.image = JSON.parse(item.image);
                    } catch {
                        // Keep string path if already plain text
                    }
                }
                const text = `${item.title || ""} ${item.description || ""}`.toLowerCase();
                let category = "booking";
                if (text.includes("off") || text.includes("offer") || text.includes("coupon") || text.includes("discount")) {
                    category = "offer";
                } else if (text.includes("wallet") || text.includes("refund") || text.includes("cashback")) {
                    category = "wallet";
                }
                return {
                    ...item,
                    category,
                };
            });
        } catch (error) {
            throw Error.SomethingWentWrong("could not get notification")
        }
    },

    getReviewsV2: async ({ query, user }) => {
        try {
            const page = parseInt(query.page) || 1;
            const limit = parseInt(query.limit) || 10;
            const offset = (page - 1) * limit;

            const { reviews, total } = await userDbController.app.getReviewsV2({
                userId: user.id,
                offset,
                limit
            });

            return formatReviewListV2({ reviews, total, page, limit });
        } catch (error) {
            console.error("Error in getReviewsV2 middleware:", error);
            throw Error.SomethingWentWrong("Failed to fetch reviews");
        }
    },

    getPendingReviewsV2: async ({ user }) => {
        try {
            const pending = await userDbController.app.getPendingReviews(user.id);
            return pending;
        } catch (error) {
            console.error("Error in getPendingReviewsV2:", error);
            throw Error.SomethingWentWrong("Failed to fetch pending reviews");
        }
    },

    updateReviewV2: async ({ body, query, user }) => {
        try {
            const reviewId = query.id;
            if (!reviewId) {
                throw Error.BadRequest("Review ID is required in query parameters");
            }

            const { rating, description } = body;
            if (!rating) {
                throw Error.BadRequest("Rating is required");
            }

            const affectedRows = await userDbController.app.updateReviewV2({
                reviewId,
                userId: user.id,
                rating,
                description
            });

            if (affectedRows === 0) {
                throw Error.NotFound("Review not found or unauthorized");
            }

            return "Review updated successfully";
        } catch (error) {
            if (error.status) throw error;
            console.error("Error in updateReviewV2 middleware:", error);
            throw Error.SomethingWentWrong("Failed to update review");
        }
    },

    deleteReviewV2: async ({ query, user }) => {
        try {
            const reviewId = query.id;
            if (!reviewId) {
                throw Error.BadRequest("Review ID is required in query parameters");
            }

            const affectedRows = await userDbController.app.deleteReviewV2({
                reviewId,
                userId: user.id
            });

            if (affectedRows === 0) {
                throw Error.NotFound("Review not found or unauthorized");
            }

            return "Review deleted successfully";
        } catch (error) {
            if (error.status) throw error;
            console.error("Error in deleteReviewV2 middleware:", error);
            throw Error.SomethingWentWrong("Failed to delete review");
        }
    },

    getbanner: async ({ body }) => {
        try {
            // body.place: "user" (default) or "web" for the website.
            const getbanner = await userDbController.app.getbanner(body?.place === "web" ? "web" : "user");

            if (!getbanner) {
                return []
            }

            return getbanner
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("cannot Get Banner")
        }
    },
    getstorebyid: async ({ body, user }) => {
        try {
            const storedetails = await userDbController.app.getstorebyid(body);

            // Parse images and set favorite status for store details
            if (storedetails && storedetails.length > 0) {
                if (user?.id) void recordUserEvent({ userId: user.id, event: "salon_view", storeId: body.id });
                // Get user's favorites if user is logged in
                let new_array = [];
                if (user && user.id) {
                    const fetchallstores = await userDbController.app.getallfavourites(user.id);
                    new_array = Array.isArray(fetchallstores) ? fetchallstores.map((item) => item.store_id) : [];
                }

                storedetails.forEach((item) => {
                    // Parse images if it's a string
                    if (typeof item.images === "string") {
                        try {
                            item.images = JSON.parse(item.images);
                        } catch (parseError) {
                            // Keep original if parsing fails
                        }
                    }

                    // Set favorite status
                    item.is_favourite = new_array.includes(body.id) ? true : false;
                });
            }

            const get_serviece_category = await userDbController.app.getservicecategory(body.id);
            const aminities = await userDbController.app.getaminities(body);
            const getservices = await userDbController.app.getservices(body);
            const bookingCountForPricing = user?.paid_booking_count ?? null;
            if (Array.isArray(getservices)) {
                const categoryDiscounts = await getActiveCategoryDiscountsMap();
                // 06B: a live partner offer prices its services down.
                await attachOfferPrices(getservices);
                countOfferView(getservices[0]?.store_id);
                // 7.5 Analytics · profile views.
                countProfileView(getservices[0]?.store_id);
                getservices.forEach((item) => {
                    item.discounted_amount = resolveDiscountedAmount(
                        item,
                        bookingCountForPricing,
                        categoryDiscounts.get(item.service_category)
                    );
                });
            }
            const getallproffesionals = await userDbController.app.getallprofessionals(body);
            const getcombos = await userDbController.app.getcombos(body);
            const getratings = await userDbController.app.getallstoreratings(body);


            var total_stars = 0;
            var total_length = 0
            if (getratings != null && getratings.length > 0) {
                getratings.forEach((item) => {
                    total_stars += parseInt(item.rating);

                });
                total_length = getratings.length
            }

            const average_ratings = total_length > 0 ? total_stars / total_length : 0;

            const getpartneraddress = await userDbController.app.getpartneraddress(body);

            let data = [];

            // Get nearby stores if location is available
            if (getpartneraddress && getpartneraddress.location && getpartneraddress.location.coordinates) {
                try {
                    const [long, lat] = getpartneraddress.location.coordinates;
                    const res = await userDbController.app.getstoresnearstorses(long, lat, body.id);

                    // Get user's favorites if user is logged in
                    let new_array = [];
                    if (user && user.id) {
                        const fetchallstores = await userDbController.app.getallfavourites(user.id);
                        new_array = Array.isArray(fetchallstores) ? fetchallstores.map((item) => item.store_id) : [];
                    }

                    for (const item of res) {
                        // Parse images if it's a JSON string
                        if (typeof item.images === "string") {
                            try {
                                item.images = JSON.parse(item.images);
                            } catch (parseError) {
                                // Keep original if parsing fails
                            }
                        }

                        // Set favorite status
                        item.is_favourite = new_array.includes(item.store_id) ? true : false;

                        // Get and calculate average rating
                        try {
                            const reviews = await userDbController.app.getstorereviews(item);
                            const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                            const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                            item.averagerating = averageRating;
                        } catch (reviewError) {
                            item.averagerating = 0;
                        }

                        data.push(item);
                    }
                } catch (nearbyError) {
                    console.log("Error fetching nearby stores:", nearbyError);
                    // Continue without nearby stores
                }
            }

            const responsedata = {
                basicinfo: storedetails,
                services: getservices,
                aminities: aminities,
                stylist: getallproffesionals,
                average: average_ratings,
                address: getpartneraddress,
                service_category: get_serviece_category,
                ratings: getratings,
                combos: getcombos,
                nearbystores: data,
            }
            return responsedata;
        } catch (error) {
            console.log("Error in getstorebyid:", error.message);
            throw Error.SomethingWentWrong("Failed to get store by id")
        }
    },
    getslotsbydate: async ({ body, user }) => {
        try {
            if (user !== null && user !== undefined) {
                let quantity = 1;

                const getactive = await userDbController.app.getactivechairsubs(body);

                if (getactive && getactive !== null && getactive !== undefined) {
                    quantity = parseInt(getactive.quantity);
                }

                const free_slots = await userDbController.app.getfreeslots(body, quantity);


                const booked_slots = await userDbController.app.getbookedslots(body, quantity);



                const taggedFree = free_slots.map(slot => ({ ...slot, status: 'free' }));

                if (new Date(body.date).toDateString() === new Date().toDateString()) {
                    ////console.log("🚀 ~ getslotsbydate: ~ new Date().toDateString():", new Date().toDateString())
                    const currentTime = new Date();
                    const currentHour = currentTime.getHours();
                    const currentMinute = currentTime.getMinutes();

                    // taggedFree slots update
                    taggedFree.forEach(slot => {
                        // Create a Date object for the slot time
                        const slotTime = new Date(`1970-01-01T${slot.from}`);
                        ////console.log("🚀 ~ getslotsbydate: ~ slotTime:", slotTime)
                        // Compare slot time with current time
                        if (slotTime.getHours() < currentHour || (slotTime.getHours() === currentHour && slotTime.getMinutes() <= currentMinute)) {
                            slot.status = 'free';
                        }
                    });
                }


                const taggedBooked = booked_slots.map(slot => ({ ...slot, status: 'booked' }));




                const allSlots = [...taggedFree, ...taggedBooked];

                allSlots.sort((a, b) => a.from.localeCompare(b.from));


                return allSlots
            } else {
                let quantity = 1;

                const getactive = await userDbController.app.getactivechairsubs(body);

                if (getactive && getactive !== null && getactive !== undefined) {
                    quantity = parseInt(getactive.quantity);
                }

                const free_slots = await userDbController.app.getfreeslots(body, quantity);


                const booked_slots = await userDbController.app.getbookedslots(body, quantity);



                const taggedFree = free_slots.map(slot => ({ ...slot, status: 'free' }));

                if (new Date(body.date).toDateString() === new Date().toDateString()) {
                    ////console.log("🚀 ~ getslotsbydate: ~ new Date().toDateString():", new Date().toDateString())
                    const currentTime = new Date();
                    const currentHour = currentTime.getHours();
                    const currentMinute = currentTime.getMinutes();

                    taggedFree.forEach(slot => {
                        const slotTime = new Date(`1970-01-01T${slot.from}`);
                        ////console.log("🚀 ~ getslotsbydate: ~ slotTime:", slotTime)
                        if (slotTime.getHours() < currentHour || (slotTime.getHours() === currentHour && slotTime.getMinutes() <= currentMinute)) {
                            slot.status = 'free';
                        }
                    });
                }


                const taggedBooked = booked_slots.map(slot => ({ ...slot, status: 'booked' }));




                const allSlots = [...taggedFree, ...taggedBooked];

                allSlots.sort((a, b) => a.from.localeCompare(b.from));


                return allSlots
            }

        } catch (error) {
            console.log("🚀 ~ getslotsbydate: ~ error:", error)
            throw Error.SomethingWentWrong();
        }
    },
    getSlotStatusV2: async (store_id, date) => {
        try {
            const holiday = await userDbController.app.getStoreHolidayForDate(
                store_id,
                date
            );
            if (holiday) {
                return {
                    is_holiday: true,
                    holiday_reason: holiday.reason || null,
                    holiday_type: holiday.type || "one_off",
                    weekday: holiday.weekday ?? null,
                    weekday_name: holiday.weekday_name ?? null,
                    slots: [],
                };
            }

            let quantity = 1;
            const getactive = await userDbController.app.getactivechairsubs({ store_id });
            if (getactive && getactive.quantity) {
                quantity = parseInt(getactive.quantity);
            }

            const rawSlots = await userDbController.app.getSlotStatusData(store_id, date);

            const slots = rawSlots.map(slot => {
                const bookedCount = parseInt(slot.appointment_count) || 0;
                const remaining = Math.max(0, quantity - bookedCount);
                let status = 'available';

                if (slot.is_blocked === 1) {
                    status = 'blocked';
                } else if (bookedCount >= quantity) {
                    status = 'booked';
                }

                return {
                    id: slot.id,
                    time: slot.from,
                    to: slot.to,
                    status: status,
                    capacity: quantity,
                    remaining: status === 'available' ? remaining : 0,
                    filling_fast: status === 'available' && quantity > 1 && remaining === 1,
                };
            });

            return {
                is_holiday: false,
                holiday_reason: null,
                slots,
            };
        } catch (error) {
            console.error("Error in getSlotStatusV2 middleware:", error);
            throw Error.SomethingWentWrong();
        }
    },

    getStoreSlotSummaryV2: async (store_id, from, days) => {
        try {
            let quantity = 1;
            const getactive = await userDbController.app.getactivechairsubs({ store_id });
            if (getactive && getactive.quantity) {
                quantity = parseInt(getactive.quantity, 10) || 1;
            }
            return await userDbController.app.getStoreSlotSummary({
                store_id,
                from,
                days,
                quantity,
            });
        } catch (error) {
            if (error.status) throw error;
            console.error("Error in getStoreSlotSummaryV2 middleware:", error);
            throw Error.SomethingWentWrong("Failed to fetch slot summary");
        }
    },

    getStoreHolidaysV2: async (store_id, from, to) => {
        try {
            if (!store_id) {
                throw Error.BadRequest("saloon_id is required");
            }
            const bundle = await userDbController.app.listStoreHolidaysForRange(
                store_id,
                from || null,
                to || null
            );
            // bundle already has dates / holidays / weekly
            return bundle;
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch store holidays");
        }
    },
    addtocart: async ({ body, user }) => {
        try {
            const addtocart = await userDbController.app.getcart();


        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong();
        }
    },
    createorder: async ({ body, user }) => {
        console.log("🚀 ~ body:", body)
        ////console.log("🚀 ~ createorder: ~ body:", body)
        let transaction;
        try {
            const orderPhone = normalizeIndianMobileNumber(body?.customer_phone || user?.phone);
            if (!orderPhone) {
                throw Error.BadRequest("A valid 10-digit mobile number is required before a booking can be confirmed");
            }

            let total = 0
            //Service Data Amount Calculation
            for (const item of body?.service) {
                const get_total_amount = await userDbController.app.gettotal(item.id, user.paid_booking_count)
                console.log("🚀 ~ get_total_amount:", get_total_amount)
                if (!get_total_amount || get_total_amount === null || get_total_amount === undefined) {
                    throw Error.SomethingWentWrong("could not get total amount")
                }
                const new_amount = (get_total_amount.discounted_amount !== null && get_total_amount.discounted_amount > 0)
                    ? get_total_amount.discounted_amount
                    : get_total_amount.amount;
                console.log("🚀 ~ new_amount:", new_amount)
                total += new_amount;

            }
            // Combo Data Amount Calculation
            if (body?.combos && Array.isArray(body.combos)) {
                for (const item of body.combos) {
                    const get_total_amount = await userDbController.app.gettotal_combo(item.id)
                    total += get_total_amount.amount;
                }
            }


            // Discount Calculation
            if (body?.is_discounted === true) {
                const get_discount = await userDbController.app.getdiscount(body.coupon_id);
                if (!get_discount || get_discount === null || get_discount === undefined) {
                    throw Error.SomethingWentWrong("could not get discount")
                }
                const getdiscount = await userDbController.app.getusagecount(body, user.id);

                if (parseInt(get_discount.usage_limit) && parseInt(get_discount.usage_limit) > 0 && getdiscount >= parseInt(get_discount.usage_limit)) {
                    throw Error.SomethingWentWrong("You have exceeded the usage limit for this discount")
                }
                const addusage = await userDbController.app.addusage(body, user.id);
                if (get_discount.discount_type === "percentage") {
                    const discount_amount = (total * get_discount.discount_value) / 100;
                    total = total - discount_amount;
                } else if (get_discount.discount_type === "flat") {
                    total = total - get_discount.discount_value;
                } else {
                    throw Error.SomethingWentWrong("Invalid Discount Type")
                }
            }
            // Final Amount Calculation with GST
            const final_total = total + (total * 0.05);
            console.log("🚀 ~ final_total:", final_total)
            // Wallet Amount Calculation and Order Creation
            if (body.is_wallet) {
                const get_wallet = await userDbController.app.getwalletamount(body, user.id);
                if (!get_wallet.wallet || get_wallet.wallet === null || get_wallet.wallet === undefined) {
                    throw Error.SomethingWentWrong("could not get wallet amount")
                }
                if (get_wallet.wallet >= final_total) {
                    // Full Payment via Wallet
                    const remaining_wallet = get_wallet.wallet - final_total;

                    let is_combo = false
                    // Check if the order includes combo items
                    if (body.is_combo && (body.combos != null || (body.combos != undefined && body.combos.length > 0))) {
                        is_combo = true
                    }
                    // Start a database transaction
                    transaction = await connection.transaction();
                    // Create the order in the database
                    const appointment = await userDbController.app.createorder(body, user.id, transaction, null, is_combo, total, final_total);
                    console.log("🚀 ~ appointment:", appointment)
                    // Initialize an array to hold mail data
                    const maildata = []
                    // Retrieve user data
                    const userdata = await userDbController.app.getuser(body, user);
                    // Add service items to the order
                    if (body.service != null && body.service != undefined && body.service.length > 0) {
                        for (const item of body.service) {
                            // Get the total amount for each service item
                            const get_total_amount = await userDbController.app.gettotal(item.id, user.paid_booking_count);
                            const amount = (get_total_amount.discounted_amount !== null && get_total_amount.discounted_amount > 0)
                                ? get_total_amount.discounted_amount
                                : get_total_amount.amount;
                            // Add service items order in database
                            await userDbController.app.addserviceitems(body, user.id, item.id, amount, appointment.id, transaction);

                            // const getservicebyid = await userDbController.app.getservicebyid(item.id);
                            // maildata.push(getservicebyid);
                        }
                    }
                    // Add combo items to the order
                    if (body.is_combo && (body.combos != null || (body.combos != undefined && body.combos.length > 0))) {
                        for (const item of body.combos) {
                            // Add combo items order in database
                            const additems = await userDbController.app.addcomboitems(body, user.id, item.id, item.amount, appointment.id, transaction);
                            // Retrieve combo item details for mail data
                            const getcomboitems = await userDbController.app.getcombobyid(item.id);
                            maildata.push(getcomboitems);

                        }
                    }

                    // Atomic guarded debit inside the order transaction (the old
                    // read-modify-write let two requests spend the same balance).
                    await debitUserWallet({
                        userId: user.id,
                        amount: final_total,
                        description: "appointment booked",
                        transaction,
                    });
                    // Commit the transaction to the database

                    await transaction.commit();
                    // Return success message with no order ID since payment is completely via wallet
                    return { message: "Payment Successfull", order_id: null }
                } else {
                    // Partial Payment via Wallet
                    const new_total = total - get_wallet.wallet
                    // Calculate remaining wallet balance
                    const remaining_wallet = 0
                    // Create Razorpay order for the remaining amount                       
                    const amount = parseInt(new_total + (new_total * 0.05)) * 100;
                    const currency = 'INR';
                    // Create Razorpay order for the remaining amount
                    const res = await razorpay.orders.create({ amount, currency })
                    // Store the Razorpay order ID
                    const razorpay_id = res.id



                    let is_combo = false
                    // Check if the order includes combo items
                    if (body.is_combo && (body.combos != null || (body.combos != undefined && body.combos.length > 0))) {
                        is_combo = true
                    }
                    // Start a database transaction
                    transaction = await connection.transaction();
                    // Create the order in the database
                    const appointment = await userDbController.app.createorder(body, user.id, transaction, null, is_combo, total, final_total);
                    // Initialize an array to hold mail data
                    if (body.service != null && body.service != undefined && body.service.length > 0) {
                        for (const item of body.service) {
                            // Get the total amount for each service item
                            const get_total_amount = await userDbController.app.gettotal(item.id, user.paid_booking_count);
                            // Determine the amount to be charged for the service item
                            const amount = (get_total_amount.discounted_amount !== null && get_total_amount.discounted_amount > 0)
                                ? get_total_amount.discounted_amount
                                : get_total_amount.amount;
                            // Add service items order in database
                            await userDbController.app.addserviceitems(body, user.id, item.id, amount, appointment.id, transaction);

                            // const getservicebyid = await userDbController.app.getservicebyid(item.id);
                            // maildata.push(getservicebyid);
                        }
                    }
                    // Add combo items to the order
                    if (body.is_combo && (body.combos != null || (body.combos != undefined && body.combos.length > 0))) {
                        for (const item of body.combos) {
                            // Add combo items order in database
                            const additems = await userDbController.app.addcomboitems(body, user.id, item.id, item.amount, appointment.id, transaction);
                        }
                    }
                    // Take what the wallet actually holds, atomically.
                    await debitUpToUserWallet({ userId: user.id, transaction });

                    await transaction.commit();

                    return { order_id: res.id, message: null }


                }
            } else {
                const amount = parseInt(final_total) * 100;
                const currency = 'INR';
                const res = await razorpay.orders.create({ amount, currency })
                const razorpay_id = res.id


                let is_combo = false

                if (body.is_combo && (body.combos != null || (body.combos != undefined && body.combos.length > 0))) {
                    is_combo = true
                }

                transaction = await connection.transaction();

                const appointment = await userDbController.app.createorder(body, user.id, transaction, razorpay_id, is_combo, total, final_total);

                if (body.service != null && body.service != undefined && body.service.length > 0) {
                    for (const item of body.service) {
                        const get_total_amount = await userDbController.app.gettotal(item.id, user.paid_booking_count);
                        const amount = (get_total_amount.discounted_amount !== null && get_total_amount.discounted_amount > 0)
                            ? get_total_amount.discounted_amount
                            : get_total_amount.amount;

                        await userDbController.app.addserviceitems(body, user.id, item.id, amount, appointment.id, transaction);

                        // const getservicebyid = await userDbController.app.getservicebyid(item.id);
                        // maildata.push(getservicebyid);
                    }
                }

                if (body.is_combo && (body.combos != null || (body.combos != undefined && body.combos.length > 0))) {
                    for (const item of body.combos) {
                        const additems = await userDbController.app.addcomboitems(body, user.id, item.id, item.amount, appointment.id, transaction);
                    }
                }

                await transaction.commit();

                return { order_id: res.id, message: null }

            }

        } catch (error) {
            console.log("🚀 ~ error:", error)
            if (transaction) {
                await transaction.rollback();
            }
            if (error instanceof InsufficientFundsError) {
                throw badRequest("Insufficient wallet balance");
            }

            throw Error.SomethingWentWrong("could not add shippping address")
        }
    },

    createOrderV2: async ({ body, user }) => {
        let transaction;
        try {
            const {
                booking_date, slot_id, services, combos, is_combo,
                booking_for, guest_id, guest_name, guest_phone, guest_gender,
                professional_id, amount, is_wallet, is_discounted, discount_id,
                coupon_code, wallet_amount_used, gst, platform_fee, store_id,
                discounted_amount, customer_name, customer_phone, customer_email,
                lat, lng
            } = body;

            // 0. Customer contact details (required from app before booking)
            const contact = validateCustomerContact({
                customer_name,
                customer_phone,
                customer_email,
            });

            // 0b. Booker gender must be Male or Female on the user profile
            const profile = await userDbController.app.getProfileV2(user.id);
            if (!normalizeGender(profile?.gender)) {
                throw badRequest("Please set your gender (Male or Female) before booking");
            }

            // Sync verified mobile to user profile if missing or different (e.g., Google/Apple login)
            if (contact.phone && (!profile?.phone || String(profile.phone).trim() === '' || String(profile.phone) !== contact.phone)) {
                await userDbController.Models.User.update(
                    { phone: contact.phone },
                    { where: { id: user.id } }
                );
            }

            // 0c. Validate guest mobile number if booking for someone else
            if (booking_for && booking_for !== "myself") {
                if (guest_id) {
                    const guest = await userDbController.Models.GuestDetails.findOne({
                        where: { id: guest_id, user_id: user.id }
                    });
                    const guestPhone = normalizeIndianMobileNumber(guest?.phone || guest_phone);
                    if (!guestPhone) {
                        throw badRequest("A valid 10-digit mobile number is required for the guest");
                    }
                } else {
                    const guestPhone = normalizeIndianMobileNumber(guest_phone);
                    if (!guestPhone) {
                        throw badRequest("A valid 10-digit mobile number is required for the guest");
                    }
                }
            }

            // 0d. Record live location if provided with booking
            if (lat != null && lng != null) {
                const parsedLoc = parseLocation({ lat, lng, source: 'live' });
                if (parsedLoc) {
                    await recordUserLocation(user.id, parsedLoc);
                }
            }

            // 1. Validation & Pre-calculations
            const serviceIds = (services || []).map(s => s.service_id);
            const comboIds = (combos || []).map(c => c.combo_id);

            if (serviceIds.length === 0 && comboIds.length === 0) {
                throw Error.SomethingWentWrong("At least one service or combo is required");
            }

            // Fetch all details in parallel (Bulk query to prevent N+1)
            const [dbServices, dbCombos] = await Promise.all([
                serviceIds.length > 0
                    ? userDbController.app.getStoreServicesByIdsV2(serviceIds, store_id)
                    : [],
                comboIds.length > 0 ? userDbController.app.getCombosByIdsV2(comboIds) : []
            ]);

            // Validate that all requested services/combos were found and belong to the store
            if (serviceIds.length > 0 && dbServices.length !== serviceIds.length) {
                throw Error.SomethingWentWrong("One or more services are invalid, inactive, or do not belong to this store");
            }
            if (comboIds.length > 0 && dbCombos.length !== comboIds.length) {
                throw Error.SomethingWentWrong("One or more combos are invalid or inactive");
            }

            // Resolve each service's tier-appropriate discount once, up front,
            // so the subtotal calc below and the item-amount calc further down
            // both see the same already-resolved discounted_amount.
            const categoryDiscountsV2 = await getActiveCategoryDiscountsMap();
            const plainDbServices = await attachOfferPrices(
                dbServices.map((s) => (s.get ? s.get({ plain: true }) : { ...s })),
            );
            const resolvedDbServices = plainDbServices.map(plain => {
                return {
                    ...plain,
                    discounted_amount: resolveDiscountedAmount(
                        plain,
                        user.paid_booking_count,
                        categoryDiscountsV2.get(plain.service_category)
                    ),
                };
            });

            let calculatedSubTotal = 0;
            resolvedDbServices.forEach(s => {
                const discountedAmount = parseFloat(s.discounted_amount) || 0;
                const baseAmount = parseFloat(s.amount) || 0;
                calculatedSubTotal += (discountedAmount > 0 ? discountedAmount : baseAmount);
            });
            dbCombos.forEach(c => {
                calculatedSubTotal += parseFloat(c.amount) || 0;
            });

            if (calculatedSubTotal === 0) {
                throw Error.SomethingWentWrong("Order subtotal cannot be zero");
            }

            const resolvedStoreId =
                store_id || (resolvedDbServices[0]?.store_id || dbCombos[0]?.store_id);

            // Availability guards before charging / creating Razorpay order
            const holiday = await userDbController.app.getStoreHolidayForDate(
                resolvedStoreId,
                booking_date
            );
            if (holiday) {
                const weeklyHint =
                    holiday.type === "weekly" && holiday.weekday_name
                        ? ` (closed every ${holiday.weekday_name})`
                        : "";
                throw Error.BadRequest(
                    `This salon is closed on the selected date${weeklyHint}. Please choose another day.`
                );
            }

            let slotCapacity = 1;
            if (slot_id) {
                const slotBlocked =
                    await userDbController.app.isSlotBlockedOnDate(
                        resolvedStoreId,
                        slot_id,
                        booking_date
                    );
                if (slotBlocked) {
                    throw Error.BadRequest(
                        "Selected slot is blocked for this date. Please choose another slot."
                    );
                }

                let quantity = 1;
                const getactive = await userDbController.app.getactivechairsubs({
                    store_id: resolvedStoreId,
                });
                if (getactive && getactive.quantity) {
                    quantity = parseInt(getactive.quantity, 10) || 1;
                }
                slotCapacity = quantity;
                // Fast-fail only; the authoritative check runs under a slot lock below.
                const occupied =
                    await userDbController.app.countOccupyingAppointmentsForSlot(
                        resolvedStoreId,
                        slot_id,
                        booking_date,
                        null
                    );
                if (occupied >= quantity) {
                    throw Error.BadRequest(
                        "Selected slot is fully booked. Please choose another slot."
                    );
                }
            }

            let finalTotal = calculatedSubTotal;
            let couponDiscountApplied = 0;
            let couponUsageLimit = 0;

            // Handle Discount
            if (is_discounted && discount_id) {
                const discount = await userDbController.app.getdiscount(discount_id);
                if (discount) {
                    couponUsageLimit = Number(discount.usage_limit) || 0;
                    const usageCount = await userDbController.app.getCouponUsageCountv2(discount_id, user.id);
                    if (discount.usage_limit > 0 && usageCount >= discount.usage_limit) {
                        throw Error.BadRequest("Coupon usage limit exceeded");
                    }
                    const bookedCategoryIds = await userDbController.app.getServiceCategoryIds(
                        (services || []).map((s) => s.service_id)
                    );
                    if (!isCouponValidForContext(discount, { storeId: resolvedStoreId, serviceCategoryIds: bookedCategoryIds })) {
                        throw Error.BadRequest("This coupon does not apply to the selected services");
                    }
                    if (discount.discount_type === "percentage") {
                        couponDiscountApplied =
                            (calculatedSubTotal * discount.discount_value) / 100;
                    } else if (discount.discount_type === "flat") {
                        couponDiscountApplied = parseFloat(discount.discount_value) || 0;
                    }
                    finalTotal = Math.max(0, calculatedSubTotal - couponDiscountApplied);
                }
            }

            // Server is source of truth for tax/fees — do not trust client gst/platform_fee as rupees.
            // The app adds the same fixed fee at checkout; it is stored on the booking.
            const GST_RATE = 0.05;
            const PLATFORM_FEE = 3;
            const gstAmount = Math.round(finalTotal * GST_RATE * 100) / 100;
            const platformFeeAmount = PLATFORM_FEE;
            const totalWithTaxes = Math.round((finalTotal + gstAmount + platformFeeAmount) * 100) / 100;

            let razorpayOrderId = null;
            let paymentStatus = "pending";
            const requestedWallet =
                Boolean(is_wallet) || Number(wallet_amount_used) > 0
                    ? Math.max(0, Number(wallet_amount_used) || 0)
                    : 0;
            const userWalletBalance = Math.max(0, Number(profile?.wallet) || 0);
            const walletDeduction =
                requestedWallet > 0
                    ? Math.round(Math.min(userWalletBalance, requestedWallet, totalWithTaxes) * 100) / 100
                    : 0;
            if (requestedWallet > 0 && walletDeduction <= 0) {
                throw Error.BadRequest("Insufficient GloUp Wallet balance");
            }
            const razorpayPayable =
                Math.round(Math.max(0, totalWithTaxes - walletDeduction) * 100) / 100;
            const isFullWallet = razorpayPayable <= 0;

            if (isFullWallet) {
                razorpayOrderId = `wallet_order_${Date.now()}_${user.id}`;
            } else {
                // Create Razorpay Order for the remaining payable after wallet deduction
                const rzpOrder = await razorpay.orders.create({
                    amount: Math.round(razorpayPayable * 100),
                    currency: 'INR'
                });
                razorpayOrderId = rzpOrder.id;
            }

            // 2. Handle Guest Booking (before the transaction: keep the slot lock short)
            let actualGuestId = guest_id;
            if (booking_for !== "myself" && !guest_id && guest_name) {
                const cleanGuestPhone = normalizeIndianMobileNumber(guest_phone);
                const newGuest = await userDbController.app.addGuestDetails({
                    name: guest_name,
                    phone: cleanGuestPhone,
                    gender: guest_gender,
                    age: null
                }, user.id);
                actualGuestId = newGuest.id;
            }
            const bookingLocation = await userDbController.app.getBookingLocationSnapshot(user.id, resolvedStoreId);

            // Slot capacity and coupon limits are enforced under row locks in the
            // same transaction that inserts the booking (no check-then-act gap).
            const appointment = await withBookingReservation(
                {
                    userId: user.id,
                    storeId: resolvedStoreId,
                    slotId: slot_id || null,
                    date: booking_date,
                    capacity: slotCapacity,
                    couponId: is_discounted && discount_id ? discount_id : null,
                    usageLimit: couponUsageLimit,
                },
                async (txn) => {
                    // 3. Create Appointment
                    const appointmentData = {
                        store_id: resolvedStoreId,
                        user_id: user.id,
                        booking_date: booking_date,
                        amount: totalWithTaxes,
                        slot_id: slot_id, // Assuming it maps to BIGINT or handled by DB
                        is_combo: is_combo,
                        profesional_id: professional_id,
                        razorpay_id: razorpayOrderId,
                        payment_status: paymentStatus,
                        is_wallet: walletDeduction > 0 ? 1 : 0,
                        wallet_used: walletDeduction,
                        is_discounted: is_discounted,
                        // Stored in the legacy shape the admin panel, invoices and the partner
                        // app read: price after the coupon (ex-GST) and GST as a percentage.
                        // The user app gets coupon_discount / gst_amount derived from these.
                        discounted_amount: finalTotal,
                        discount_id: discount_id,
                        gst: GST_RATE * 100,
                        platform_fee: platformFeeAmount,
                        status: "booked",
                        booking_for: booking_for || "myself",
                        guest_id: actualGuestId,
                        customer_name: contact.name,
                        customer_phone: contact.phone,
                        customer_email: contact.email,
                        created_at: new Date(),
                        updated_at: new Date()
                    };

                    const appointment = await userDbController.app.createOrderV2(appointmentData, txn, bookingLocation);

                    // 4. Add Items
                    const items = [];
                    resolvedDbServices.forEach(s => {
                        items.push({
                            appointment_id: appointment.id,
                            service_id: s.id,
                            service_amount: (s.discounted_amount > 0 ? s.discounted_amount : s.amount),
                            list_amount: s.amount,
                            is_important: !!s.important
                        });
                    });
                    dbCombos.forEach(c => {
                        items.push({
                            appointment_id: appointment.id,
                            combo_id: c.id,
                            service_amount: c.amount,
                            list_amount: c.amount
                        });
                    });

                    if (items.length > 0) {
                        await userDbController.app.addAppointmentItemsV2(items, txn);
                    }

                    return appointment;
                }
            ).catch((error) => {
                // Same messages the pre-checks use, so the app sees no difference.
                if (error instanceof SlotFullError || error instanceof SlotNotFoundError) {
                    throw Error.BadRequest(error.message);
                }
                if (error instanceof CouponLimitError) {
                    throw Error.BadRequest(error.message);
                }
                throw error;
            });

            if (isFullWallet) {
                const walletPaymentId = `wallet_${Date.now()}_${user.id}`;
                const fin = await finalizeBookingPayment({
                    razorpayOrderId,
                    razorpayPaymentId: walletPaymentId,
                    userId: user.id,
                });
                if (fin.result !== "paid" && fin.result !== "already_paid") {
                    await userDbController.app.releasePendingAppointment({
                        appointmentId: appointment.id,
                        userId: user.id,
                    }).catch(() => {});
                    throw Error.BadRequest("Unable to complete GloUp Wallet payment. Please try again.");
                }
                const servicePin = String(
                    ((Number(appointment.id) * 7919 + Number(resolvedStoreId || 1) * 104729) % 9000) + 1000
                );
                return {
                    order_id: appointment.id,
                    razorpay_order_id: razorpayOrderId,
                    amount: 0,
                    paid_by_wallet: true,
                    wallet_deducted: walletDeduction,
                    confirmation_data: {
                        orderId: appointment.id,
                        bookingCode: `GLU-${appointment.id}`,
                        servicePin,
                        paymentId: walletPaymentId,
                        paidAt: new Date().toISOString(),
                    },
                    currency: "INR",
                    booking_date: booking_date,
                    status: "booked",
                    pricing: {
                        subtotal: calculatedSubTotal,
                        coupon_discount: couponDiscountApplied,
                        taxable_amount: finalTotal,
                        gst_rate: GST_RATE * 100,
                        gst_amount: gstAmount,
                        platform_fee: platformFeeAmount,
                        wallet_used: walletDeduction,
                        total: totalWithTaxes,
                        amount_payable: 0,
                    }
                };
            }

            return {
                order_id: appointment.id,
                razorpay_order_id: razorpayOrderId,
                amount: razorpayPayable,
                paid_by_wallet: false,
                wallet_deducted: walletDeduction,
                currency: "INR",
                booking_date: booking_date,
                status: "booked",
                pricing: {
                    subtotal: calculatedSubTotal,
                    coupon_discount: couponDiscountApplied,
                    taxable_amount: finalTotal,
                    gst_rate: GST_RATE * 100,
                    gst_amount: gstAmount,
                    platform_fee: platformFeeAmount,
                    wallet_used: walletDeduction,
                    total: totalWithTaxes,
                    amount_payable: razorpayPayable,
                }
            };

        } catch (error) {
            console.error("createOrderV2 ERROR:", error);
            if (transaction) await transaction.rollback();
            throw error;
        }
    },

    paymentsuccessV2: async ({ body, user }) => {
        try {
            const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body;

            const appointment = await userDbController.app.getbooking_2(razorpay_order_id, user.id);
            if (!appointment) throw Error.SomethingWentWrong("Appointment not found");

            const bookingCode = `GLU-${appointment.id}`;
            const servicePin = String(
                ((Number(appointment.id) * 7919 + Number(appointment.store_id || 1) * 104729) % 9000) + 1000
            );
            const confirmationData = {
                orderId: appointment.id,
                bookingCode,
                servicePin,
                paymentId: razorpay_payment_id || appointment.payment_id || null,
                paidAt: new Date().toISOString(),
            };
            const confirmed = {
                success: true,
                message: "Payment successfully verified and order confirmed",
                data: confirmationData,
            };

            if (
                appointment.payment_status === "success" ||
                appointment.payment_status === "sucssess"
            ) {
                return confirmed;
            }

            // The signature used to be stored without being checked. Prove the
            // payment is real before the booking is marked paid.
            const expectedGatewayRupees = Math.max(
                0,
                Math.round((Number(appointment.amount) - (Number(appointment.wallet_used) || 0)) * 100) / 100
            );
            const verification = await verifyPayment({
                orderId: razorpay_order_id,
                paymentId: razorpay_payment_id,
                signature: razorpay_signature,
                expectedAmountPaise: Math.round(expectedGatewayRupees * 100),
            });
            if (!verification.ok) {
                console.warn(`[paymentsuccessV2] verification failed for order ${razorpay_order_id}: ${verification.reason}`);
                throw badRequest("Payment could not be verified");
            }

            const outcome = await finalizeBookingPayment({
                razorpayOrderId: razorpay_order_id,
                razorpayPaymentId: razorpay_payment_id,
                razorpaySignature: razorpay_signature,
                userId: user.id,
            });

            if (outcome.result === "already_refunded") {
                throw badRequest("This booking has already been refunded");
            }
            if (outcome.result === "late_unavailable") {
                throw badRequest(
                    "Your payment was received after the slot hold expired and the slot is no longer available. Our team will refund you."
                );
            }
            if (outcome.result === "paid") {
                broadcastNewBooking({
                    id: appointment.id,
                    payable_amount: appointment.amount,
                    status: "booked",
                });
            }

            return confirmed;
        } catch (error) {
            console.error("paymentsuccessV2 ERROR:", error);
            throw error;
        }
    },

    cancelPendingOrderV2: async ({ body, user }) => {
        try {
            const { order_id } = body;

            if (!order_id) {
                throw Error.SomethingWentWrong("Order id is required");
            }

            const released = await userDbController.app.releasePendingAppointment({
                appointmentId: order_id,
                userId: user.id,
            });

            if (!released) {
                throw Error.SomethingWentWrong("No pending booking found to release");
            }

            return {
                success: true,
                message: "Booking cancelled and slot released",
            };
        } catch (error) {
            console.error("cancelPendingOrderV2 ERROR:", error);
            throw error;
        }
    },

    // --- Wallet & Razorpay V2 ---

    createRazorpayOrderV2: async ({ body }) => {
        try {
            const { amount, currency = "INR", receipt, notes } = body;

            if (!amount || amount <= 0) {
                throw Error.SomethingWentWrong("Invalid amount");
            }

            const options = {
                amount: Math.round(amount * 100), // convert to paise
                currency,
                receipt: receipt || `receipt_${Date.now()}`,
                notes: notes || {}
            };

            const order = await razorpay.orders.create(options);
            return {
                order_id: order.id,
                amount: order.amount,
                currency: order.currency
            };
        } catch (error) {
            console.error("createRazorpayOrderV2 Error:", error);
            throw Error.SomethingWentWrong(error.description || "Failed to create Razorpay order");
        }
    },


    createInternalOrder: async ({ body, user }) => {
        let transaction;

        try {
            const orderPhone = normalizeIndianMobileNumber(body?.customer_phone || user?.phone);
            if (!orderPhone) {
                throw Error.BadRequest("A valid 10-digit mobile number is required before a booking can be confirmed");
            }

            let total = 0;

            // Service calculation
            for (const item of body.service || []) {
                const data = await userDbController.app.gettotal(item.id, user.paid_booking_count);
                const amount = data.discounted_amount > 0 ? data.discounted_amount : data.amount;
                total += amount;
            }

            // Combo calculation
            for (const item of body.combos || []) {
                const combo = await userDbController.app.gettotal_combo(item.id);
                total += combo.amount;
            }

            // Discount
            if (body.is_discounted) {
                const discount = await userDbController.app.getdiscount(body.coupon_id);
                if (discount.discount_type === "percentage") {
                    total -= (total * discount.discount_value) / 100;
                } else {
                    total -= discount.discount_value;
                }
            }

            const gst = total * 0.05;
            const final_total = total + gst;

            transaction = await connection.transaction();

            const appointment = await userDbController.app.createorder(
                body,
                user.id,
                transaction,
                null,          // razorpay_order_id (later)
                body.is_combo,
                total,
                final_total
            );

            //Add Coupons
            if (body.coupon_id) {
                const coupon = await userDbController.app.validatecouponwithid(body.coupon_id);
                if (!coupon) {
                    await transaction.rollback();
                    return "The coupon is Invalid or has expired";
                }
                const usageCount = await userDbController.app.getCouponUsageCount1(body, user.id);
                if (coupon.usage_limit > 0 && usageCount >= coupon.usage_limit) {
                    await transaction.rollback();
                    return "You have exceeded the usage limit for this discount";
                }
                await userDbController.app.addUsedCoupons(body.coupon_id, user.id);
            }

            // Add services
            for (const item of body.service || []) {
                const data = await userDbController.app.gettotal(item.id, user.paid_booking_count);
                const amount = data.discounted_amount > 0 ? data.discounted_amount : data.amount;
                await userDbController.app.addserviceitems(
                    body, user.id, item.id, amount, appointment.id, transaction
                );
            }

            // Add combos
            for (const item of body.combos || []) {
                await userDbController.app.addcomboitems(
                    body, user.id, item.id, item.amount, appointment.id, transaction
                );
            }

            await transaction.commit();

            return {
                orderId: appointment.id,
                finalAmount: final_total
            };

        } catch (err) {
            if (transaction) await transaction.rollback();
            throw err;
        }
    },


    createRazorpayOrder: async ({ body }) => {
        if (isNaN(body.amount) || body.amount <= 0) {
            throw Error.SomethingWentWrong("Invalid amount for Razorpay order");
        }
        const razorpayAmount = Math.round(body.amount * 100); // paise

        const razorpayOrder = await razorpay.orders.create({
            amount: razorpayAmount,
            currency: 'INR',
        });

        console.log("🚀 ~ razorpayOrder:", razorpayOrder)



        // Save Razorpay order ID in DB
        //await userDbController.app.updateRazorpayOrderId(
        //   orderId,
        //    razorpayOrder.id
        //);

        return {
            razorpay_order_id: razorpayOrder.id,
            amount: razorpayAmount
        };
    },

    paymentsucssess: async ({ body, user }) => {
        try {
            const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body;

            const getbooking = await userDbController.app.getbooking_2(razorpay_order_id, user.id);
            if (!getbooking) {
                throw Error.SomethingWentWrong("Appointment not found");
            }

            if (
                getbooking.payment_status === "success" ||
                getbooking.payment_status === "sucssess"
            ) {
                return "payment sucssessfull";
            }

            const verification = await verifyPayment({
                orderId: razorpay_order_id,
                paymentId: razorpay_payment_id,
                signature: razorpay_signature,
                expectedAmountPaise: Math.round(Number(getbooking.amount) * 100),
            });
            if (!verification.ok) {
                console.warn(`[paymentsucssess] verification failed for order ${razorpay_order_id}: ${verification.reason}`);
                throw badRequest("Payment could not be verified");
            }

            // Same finalisation as the webhook and /v2/paymentsuccess.
            const outcome = await finalizeBookingPayment({
                razorpayOrderId: razorpay_order_id,
                razorpayPaymentId: razorpay_payment_id,
                razorpaySignature: razorpay_signature,
                userId: user.id,
            });
            if (outcome.result === "already_refunded") {
                throw badRequest("This booking has already been refunded");
            }

            return "payment sucssessfull"
        } catch (error) {
            if (error?.code === "bad-request") throw error;
            throw Error.SomethingWentWrong("Payment Failed");
        }
    },
    getallappoinments: async ({ body, user }) => {
        try {
            let data = []

            const appoinments = await userDbController.app.getallapoinments(body, user.id);
            console.log("🚀 ~ appoinments:", appoinments)

            appoinments.forEach((item) => {
                item.images = JSON.parse(item.images);
            })

            const upcoming = []
            const completed = []
            const cancelled = []

            for (const item of appoinments) {
                item.total_amount = Number(item.total_amount ?? 0);
                item.discounted_amount = Number(item.discounted_amount ?? 0);
                item.gst = Number(item.gst ?? 0);
                item.platform_fee = item.platform_fee != null ? Number(item.platform_fee) : 3;
                if (item.refund_amount != null) {
                    item.refund_amount = Number(item.refund_amount);
                }
                item.booking_code = `GLU-${item.id}`;
                item.service_pin = String(
                    ((Number(item.id) * 7919 + Number(item.store_id || 1) * 104729) % 9000) + 1000
                );
                const bookingDate = new Date(item.booking_date);
                const today = new Date();

                const [hours, minutes, seconds] = item.slot_from.split(':').map(Number);
                const appointmentDateTime = new Date(bookingDate);
                appointmentDateTime.setHours(hours, minutes, seconds, 0);

                if (item.appointment_status === "cancelled" || item.appointment_status === "Cancelled") {
                    item.status = "cancelled";
                } else if (String(item.appointment_status || "").toLowerCase() === "completed") {
                    // Marked completed (admin panel or partner): it is done whatever its slot time.
                    item.status = "completed";
                } else if (appointmentDateTime > today) {
                    item.status = "upcoming";
                } else {
                    item.status = "completed";
                }
            }

            for (const item of appoinments) {

                const getservices = await userDbController.app.getservicebyappoinment(item.id);
                Object.assign(item, deriveBillLines(item, getservices));

                const new_data = {
                    common_data: item,
                    items: getservices
                }

                if (new_data.common_data.status === "cancelled") {
                    cancelled.push(new_data)
                } else if (new_data.common_data.status === "upcoming") {
                    upcoming.push(new_data)
                } else {
                    completed.push(new_data)
                }
            }

            return { upcoming, completed, cancelled }

        } catch (error) {
            throw Error.SomethingWentWrong();
        }
    },
    getstorebycategory: async ({ body, user }) => {
        //console.log("🚀 ~ body:", body)
        try {
            const stores = await userDbController.app.getallstoresbycategory(body);
            //console.log("🚀 ~ stores:", stores)
            if (!Array.isArray(stores) || stores.length === 0) {
                return [];
            }

            const apiKey = process.env.GOOGLE_MAPS_KEY;

            let data = [];

            const new_array = Array.isArray(stores) ? stores.map((item) => item.store_id) : [];

            // --> convert stores to destinations list
            const destinations = stores.map(item => ({
                waypoint: {
                    location: {
                        latLng: {
                            latitude: item.latitude,
                            longitude: item.longitude
                        }
                    }
                }
            }));

            const apiBody = {
                origins: [{
                    waypoint: {
                        location: {
                            latLng: {
                                latitude: body.latitude,
                                longitude: body.longitude
                            }
                        }
                    }
                }],
                destinations: destinations,
                travelMode: "DRIVE"
            };

            // CALL API ONLY ONCE 🔥
            const response = await axios.post(
                "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix",
                apiBody,
                {
                    headers: {
                        "Content-Type": "application/json",
                        "X-Goog-Api-Key": apiKey,
                        "X-Goog-FieldMask":
                            "originIndex,destinationIndex,distanceMeters,duration"
                    }
                }
            );

            const distances = response.data;
            //console.log("🚀 ~ distances:", distances)

            const reviewPromises = stores.map(item => userDbController.app.getstorereviews(item));
            const allReviews = await Promise.all(reviewPromises);

            const favouritePromises = user ? stores.map(item => userDbController.app.getfavourites(item.store_id, user.id)) : [];
            const allFavourites = await Promise.all(favouritePromises);

            for (let i = 0; i < stores.length; i++) {
                const item = stores[i];

                try {
                    item.images = typeof item.images === "string"
                        ? JSON.parse(item.images)
                        : item.images || [];
                } catch {
                    item.images = [];
                }

                const reviews = allReviews[i] || [];
                const favourites = user ? (allFavourites[i] || []) : [];

                // favourite logic
                const favouriteStoreIds = new Set(favourites.map(f => f.store_id));
                item.is_favourite = favouriteStoreIds.has(item.store_id);

                // rating
                const totalRatings = reviews.reduce((acc, r) => acc + r.rating, 0);
                item.averagerating = reviews.length ? totalRatings / reviews.length : 0;

                // distance mapping
                item.distance_m = distances[i]?.distanceMeters ?? null;
                item.distance_km = item.distance_m ? (item.distance_m / 1000).toFixed(2) : null;
                item.duration_ms = distances[i]?.duration
                    ? parseFloat(distances[i].duration.replace("s", "")) * 1000
                    : null;
                data.push(item);
            }


            return data;

        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong();
        }
    },
    addwallet: async ({ body, user }) => {
        try {
            const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body.response || {};

            // The credit needs a real captured payment, uses the amount Razorpay
            // reports (never body.amount) and is idempotent per payment.
            await creditVerifiedTopUp({
                userId: user.id,
                razorpayOrderId: razorpay_order_id,
                razorpayPaymentId: razorpay_payment_id,
                razorpaySignature: razorpay_signature || null,
                clientAmount: body.amount,
            });

            return "wallet added sucssesfully"
        } catch (error) {
            if (error instanceof TopUpError) {
                console.warn("[addwallet] rejected:", error.message);
                throw badRequest(error.message);
            }
            console.error("[addwallet] error:", error);
            throw Error.SomethingWentWrong();
        }
    },
    getallcategory: async ({ body, user }) => {
        try {
            const res = await userDbController.app.getallcategory(body);

            if (!res || res.length == 0) {
                throw Error.SomethingWentWrong("No Category Found")
            }

            return res
        } catch (error) {
            throw Error.SomethingWentWrong();
        }
    },
    deleteuser: async ({ body, user }) => {
        try {
            const res = await userDbController.app.deleteuser(body, user.id);

            if (!res) {
                throw Error.SomethingWentWrong("could not delete user")
            }

            return "User deleted successfully"
        } catch (error) {
            throw Error.SomethingWentWrong("could not delete user")
        }
    },
    topsaloons: async ({ body, user }) => {
        try {
            // Get favourites only if user exists
            const favouritesarray = user
                ? (await userDbController.app.getfavourites_1(user.id))?.map(i => i.store_id) || []
                : [];

            const res = await userDbController.app.topsaloons(body);

            const data = await Promise.all(
                res.map(async (item) => {

                    // Parse images
                    if (typeof item.images === "string") {
                        try {
                            item.images = JSON.parse(item.images);
                        } catch {
                            item.images = [];
                        }
                    }

                    // Get reviews
                    const reviews = await userDbController.app.getstorereviews(item);

                    // Calculate average rating
                    const totalRatings = reviews.reduce((sum, r) => sum + r.rating, 0);
                    item.averagerating = reviews.length ? totalRatings / reviews.length : 0;

                    // Favourite logic
                    item.is_favourite = favouritesarray.includes(item.store_id);

                    return item;
                })
            );

            return data;

        } catch (error) {
            console.log("🚀 ~ error:", error);
            throw Error.SomethingWentWrong("could not get top saloons");
        }
    },
    cretae_order_wallet: async ({ body, user }) => {
        try {
            const amount = parseInt(body.amount) * 100;
            const currency = 'INR';
            const res = await razorpay.orders.create({ amount, currency })
            const razorpay_id = res.id

            // Remember whose top-up this order is, so only they can credit it.
            await registerTopUpOrder({ userId: user.id, razorpayOrderId: razorpay_id, amountRupees: amount / 100 });

            return { order_id: razorpay_id }

        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong();
        }
    },
    getactivecoupons: async ({ body, query, user }) => {
        try {
            const getcoupons = await userDbController.app.getactivecoupons(body, user.id);

            if (!getcoupons || getcoupons.length == 0) {
                return []
            }

            const storeId = body?.store_id ?? query?.store_id ?? null;
            const rawCity = body?.city ?? query?.city ?? null;
            const storeCity = rawCity || (storeId ? await userDbController.app.getStoreCityById(storeId) : null);

            for (const item of getcoupons) {
                item.id = item.id;
                item.used_count = 0;
                const usageCount = await userDbController.app.getCouponUsageCount(item, user.id);
                item.used_count = usageCount;
            }

            const serviceCategoryIds = await userDbController.app.getServiceCategoryIds(
                parseServiceIds(body?.service_ids ?? query?.service_ids)
            );
            const now = new Date();
            const filteredCoupons = getcoupons.filter(coupon => {
                if (!isCouponValidForContext(coupon, { now, storeCity, storeId, serviceCategoryIds })) {
                    return false;
                }
                if (parseInt(coupon.usage_limit) && parseInt(coupon.usage_limit) > 0) {
                    return coupon.used_count < parseInt(coupon.usage_limit);
                }
                return true; // Include coupons with no usage limit
            });

            return filteredCoupons;
        } catch (error) {
            throw Error.SomethingWentWrong("could not get active coupons")
        }

    },
    validatecoupon: async ({ body, user }) => {
        try {
            const getcoupon = await userDbController.app.validatecoupon(body, user.id);
            const storeId = body?.store_id ?? null;
            const rawCity = body?.city ?? null;
            const storeCity = rawCity || (storeId ? await userDbController.app.getStoreCityById(storeId) : null);

            const serviceCategoryIds = await userDbController.app.getServiceCategoryIds(
                parseServiceIds(body?.service_ids)
            );
            if (!getcoupon || !isCouponValidForContext(getcoupon, { now: new Date(), storeCity, storeId, serviceCategoryIds })) {
                void recordUserEvent({ userId: user?.id, event: "coupon_attempt_failed", couponCode: body?.code });
                throw Error.BadRequest("The coupon is Invalid or has expired");
            }

            void recordUserEvent({ userId: user.id, event: "coupon_apply", couponCode: body.code });
            return getcoupon;
        } catch (error) {
            // Invalid / expired code: a failed attempt (repeated-attempt analytics).
            void recordUserEvent({ userId: user?.id, event: "coupon_attempt_failed", couponCode: body?.code });
            if (error?.status) throw error;
            throw Error.BadRequest("The coupon is Invalid or has expired");
        }
    },
    getstoresbyserach: async ({ body, user }) => {
        console.log("🚀 ~ body:", body)
        try {
            if (user !== null && user !== undefined) {
                const { latitude, longitude } = body;
                if (!latitude || !longitude) {
                    throw Error.SomethingWentWrong("Latitude and Longitude are required");
                }



                const max_radius_m = 500000

                const dLat = max_radius_m / 111045;
                const dLng = max_radius_m / (111045 * Math.cos(latitude * Math.PI / 180));
                const minLat = latitude - dLat, maxLat = latitude + dLat;
                const minLng = longitude - dLng, maxLng = longitude + dLng;

                console.log("🚀 ~ search params:", {
                    latitude, longitude, minLat, maxLat, minLng, maxLng, search: body.search
                });

                const nearbyStores = await userDbController.app.getnearbystorebyserach(latitude, longitude, minLat, maxLat, minLng, maxLng, body.search);
                console.log("🚀 ~ nearbyStores:", nearbyStores)


                const fetchallstores = await userDbController.app.getallfavourites(user.id);




                const new_array = Array.isArray(fetchallstores) ? fetchallstores.map((item) => item.store_id) : [];

                const storePromises = nearbyStores.map(store => {
                    // Parse images if it's a string
                    if (typeof store.images === "string") {
                        try {
                            store.images = JSON.parse(store.images);
                        } catch (parseError) {
                        }
                    }


                    // Return a promise for each store
                    return userDbController.app.getstorereviews(store)
                        .then(reviews => {
                            // Calculate average rating 
                            store.is_favourite = new_array.includes(store.store_id) ? true : false;
                            const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                            const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                            store.averagerating = averageRating;
                            return store;
                        })
                        .catch(error => {
                            store.averagerating = 0;
                            return store;
                        });
                });

                // Wait for all store promises to resolve
                const stores = await Promise.all(storePromises);

                return stores;
            } else {
                const { latitude, longitude } = body;
                if (!latitude || !longitude) {
                    throw Error.SomethingWentWrong("Latitude and Longitude are required");
                }



                const max_radius_m = 500000;

                const dLat = max_radius_m / 111045;
                const dLng = max_radius_m / (111045 * Math.cos(latitude * Math.PI / 180));
                const minLat = latitude - dLat, maxLat = latitude + dLat;
                const minLng = longitude - dLng, maxLng = longitude + dLng;

                const nearbyStores = await userDbController.app.getnearbystorebyserach(latitude, longitude, minLat, maxLat, minLng, maxLng, body.search);
                console.log("🚀 ~ nearbyStores:", nearbyStores)

                const storePromises = nearbyStores.map(store => {
                    if (typeof store.images === "string") {
                        try {
                            store.images = JSON.parse(store.images);
                        } catch (parseError) {
                        }
                    }

                    return userDbController.app.getstorereviews(store)
                        .then(reviews => {
                            store.is_favourite = false;
                            const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                            const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                            store.averagerating = averageRating;
                            return store;
                        })
                        .catch(error => {
                            store.averagerating = 0;
                            return store;
                        });
                });


                const stores = await Promise.all(storePromises);

                return stores;
            }
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("could not get nearby stores")
        }
    },
    getstoreservices: async ({ body, user }) => {
        console.log("🚀 ~ body:", body)
        try {
            if (user !== null) {
                const { latitude, longitude } = body;
                if (!latitude || !longitude) {
                    throw Error.SomethingWentWrong("Latitude and Longitude are required");
                }



                const max_radius_m = 500000

                const dLat = max_radius_m / 111045;
                const dLng = max_radius_m / (111045 * Math.cos(latitude * Math.PI / 180));
                const minLat = latitude - dLat, maxLat = latitude + dLat;
                const minLng = longitude - dLng, maxLng = longitude + dLng;

                console.log("🚀 ~ search params:", {
                    latitude, longitude, minLat, maxLat, minLng, maxLng, search: body.search
                });

                const nearbyStores = await userDbController.app.getnearbystoreservice(latitude, longitude, minLat, maxLat, minLng, maxLng, body.service);
                console.log("🚀 ~ nearbyStores:", nearbyStores)


                const fetchallstores = await userDbController.app.getallfavourites(user.id);




                const new_array = Array.isArray(fetchallstores) ? fetchallstores.map((item) => item.store_id) : [];

                const storePromises = nearbyStores.map(store => {
                    // Parse images if it's a string
                    if (typeof store.images === "string") {
                        try {
                            store.images = JSON.parse(store.images);
                        } catch (parseError) {
                        }
                    }


                    // Return a promise for each store
                    return userDbController.app.getstorereviews(store)
                        .then(reviews => {
                            // Calculate average rating 
                            store.is_favourite = new_array.includes(store.store_id) ? true : false;
                            const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                            const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                            store.averagerating = averageRating;
                            return store;
                        })
                        .catch(error => {
                            store.averagerating = 0;
                            return store;
                        });
                });

                // Wait for all store promises to resolve
                const stores = await Promise.all(storePromises);

                return stores;
            } else {
                const { latitude, longitude } = body;
                if (!latitude || !longitude) {
                    throw Error.SomethingWentWrong("Latitude and Longitude are required");
                }

                // const max_radius = await userDbController.app.getmaxradius(body);

                const max_radius_m = 5000

                const dLat = max_radius_m / 111045;
                const dLng = max_radius_m / (111045 * Math.cos(latitude * Math.PI / 180));
                const minLat = latitude - dLat, maxLat = latitude + dLat;
                const minLng = longitude - dLng, maxLng = longitude + dLng;

                const nearbyStores = await userDbController.app.getnearbystorebyserach(latitude, longitude, minLat, maxLat, minLng, maxLng);

                const storePromises = nearbyStores.map(store => {
                    if (typeof store.images === "string") {
                        try {
                            store.images = JSON.parse(store.images);
                        } catch (parseError) {
                        }
                    }

                    return userDbController.app.getstorereviews(store)
                        .then(reviews => {
                            store.is_favourite = false;
                            const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                            const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                            store.averagerating = averageRating;
                            return store;
                        })
                        .catch(error => {
                            store.averagerating = 0;
                            return store;
                        });
                });


                const stores = await Promise.all(storePromises);

                return stores;
            }
        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("could not get nearby stores")
        }
    },
    getstorebusearch: async ({ body, user }) => {
        try {

        } catch (error) {
            throw Error.SomethingWentWrong("could not search store")
        }
    },
    getwalletamount: async ({ body, user }) => {
        try {
            const getwallet = userDbController.app.getwalletamount(body, user.id);

            if (!getwallet) {
                throw Error.SomethingWentWrong("could not get wallet")
            }

            return getwallet
        } catch (error) {
            throw Error.SomethingWentWrong();
        }
    },
    getnearbystores: async ({ body, user }) => {
        try {
            if (user !== null && user !== undefined) {
                const { latitude, longitude } = body;
                if (!latitude || !longitude) {
                    throw Error.SomethingWentWrong("Latitude and Longitude are required");
                }

                const max_radius = await userDbController.app.getmaxradius(body);

                const max_radius_m = 500000

                const dLat = max_radius_m / 111045;
                const dLng = max_radius_m / (111045 * Math.cos(latitude * Math.PI / 180));
                const minLat = latitude - dLat, maxLat = latitude + dLat;
                const minLng = longitude - dLng, maxLng = longitude + dLng;

                const nearbyStores = await userDbController.app.getnearbystores(latitude, longitude, minLat, maxLat, minLng, maxLng);


                const fetchallstores = await userDbController.app.getallfavourites(user.id);




                const new_array = Array.isArray(fetchallstores) ? fetchallstores.map((item) => item.store_id) : [];

                const storePromises = nearbyStores.map(store => {
                    // Parse images if it's a string
                    if (typeof store.images === "string") {
                        try {
                            store.images = JSON.parse(store.images);
                        } catch (parseError) {
                        }
                    }


                    return userDbController.app.getstorereviews(store)
                        .then(reviews => {
                            // Calculate average rating 
                            store.is_favourite = new_array.includes(store.store_id) ? true : false;
                            const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                            const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                            store.averagerating = averageRating;
                            return store;
                        })
                        .catch(error => {
                            store.averagerating = 0;
                            return store;
                        });
                });

                const stores = await Promise.all(storePromises);

                return stores;
            } else {
                const { latitude, longitude } = body;
                if (!latitude || !longitude) {
                    throw Error.SomethingWentWrong("Latitude and Longitude are required");
                }

                const max_radius = await userDbController.app.getmaxradius(body);

                const max_radius_m = max_radius

                const dLat = max_radius_m / 111045;
                const dLng = max_radius_m / (111045 * Math.cos(latitude * Math.PI / 180));
                const minLat = latitude - dLat, maxLat = latitude + dLat;
                const minLng = longitude - dLng, maxLng = longitude + dLng;

                const nearbyStores = await userDbController.app.getnearbystores(latitude, longitude, minLat, maxLat, minLng, maxLng);

                const storePromises = nearbyStores.map(store => {
                    if (typeof store.images === "string") {
                        try {
                            store.images = JSON.parse(store.images);
                        } catch (parseError) {
                        }
                    }

                    return userDbController.app.getstorereviews(store)
                        .then(reviews => {
                            store.is_favourite = false;
                            const totalRatings = reviews.reduce((acc, review) => acc + review.rating, 0);
                            const averageRating = reviews.length ? totalRatings / reviews.length : 0;
                            console.log("🚀 ~ averageRating:", averageRating)
                            store.averagerating = averageRating;
                            return store;
                        })
                        .catch(error => {
                            store.averagerating = 0;
                            return store;
                        });
                });


                const stores = await Promise.all(storePromises);

                return stores;
            }

        } catch (error) {
            console.log("🚀 ~ error:", error)
            throw Error.SomethingWentWrong("could not get nearby stores")
        }
    },


    // this version2 of middleware
    // get banner 
    // `place`: "user" (default) or "web" (?place=web, for the website).
    // Live banners only (status active, inside their schedule), in the
    // admin's display order. `type` is the placement the admin picked
    // (main / sub / sub2) and `store_id` the linked salon, if any.
    getBannerV2: async (place) => {
        try {
            const banners = await userDbController.Models.Banner.findAll({
                where: liveBannerWhere(place === "web" ? "web" : "user"),
                attributes: ["id", "image", "type", "store_id", "name", "color"],
                order: BANNER_ORDER,
                raw: true,
            });
            if (!banners || banners.length === 0) {
                return [];
            }

            return banners.map((item) => ({
                id: item.id,
                imageUrl: item.image,
                type: item.type || null,
                store_id: item.store_id || null,
                name: item.name || null,
                color: item.color || null,
            }));

        } catch (error) {
            throw new Error("Failed to fetch banners");
        }
    },

    getnearbystoresv2: async ({ body, user }) => {
        const { lat, lng, gender, page, limit, sort, minRating, minPrice, maxPrice, hasOffers, maxDistance, openNow, premium, serviceIds } = body;

        if (!lat || !lng) {
            throw Error.SomethingWentWrong("lat and lng are required");
        }
        const allowedSorts = ["distance", "rating", "price_asc", "price_desc", "earliest_slot"];
        const parsedServiceIds = Array.isArray(serviceIds)
            ? serviceIds.map((v) => String(v).trim()).filter(Boolean)
            : (typeof serviceIds === "string" && serviceIds.trim() !== ""
                ? serviceIds.split(",").map((v) => v.trim()).filter(Boolean)
                : []);
        const parsedPage = page ? Math.max(1, Number(page)) : 1;
        // Capped like get-all-stores so a client can never ask for an unbounded page.
        const parsedLimit = limit ? Math.min(50, Math.max(1, Number(limit) || 10)) : 10;
        // Search radius in km: the client's maxDistance filter when given, else the 10 km default.
        // Capped so the bounding box (and the cache key space) stays bounded.
        const requestedRadius = Number(maxDistance);
        const radius = Number.isFinite(requestedRadius) && requestedRadius > 0 ? Math.min(requestedRadius, 100) : 10;

        // Gender filter logic:
        // male -> male + unisex salons
        // female -> female + unisex salons
        // unisex -> unisex salons only
        let genderFilter = null;
        if (gender) {
            const g = gender.toLowerCase().trim();
            if (["male", "female", "unisex", "male_only", "female_only"].includes(g)) {
                genderFilter = g;
            }
        }

        const [{ rawData, totalRecords }, categoryDiscounts] = await Promise.all([
            userDbController.app.getNearbyStoresv2({
                latitude: lat,
                longitude: lng,
                gender: genderFilter,
                radius,
                user_id: user?.id || null,
                limit: parsedLimit,
                page: parsedPage,
                sort: allowedSorts.includes(sort) ? sort : "distance",
                minRating: minRating ?? null,
                minPrice: minPrice ?? null,
                maxPrice: maxPrice ?? null,
                hasOffers: hasOffers === true || hasOffers === "true",
                openNow: openNow === true || openNow === "true" || openNow === 1 || openNow === "1",
                premium: premium === true || premium === "true",
                serviceIds: parsedServiceIds
            }),
            getActiveCategoryDiscountsMap(),
        ]);

        const totalPages = Math.ceil(totalRecords / parsedLimit);
        const pricingCtx = {
            bookingCount: user?.paid_booking_count ?? null,
            categoryDiscounts,
        };

        // 09 Boost: a paid salon takes the top spots for customers inside its
        // reach, and being listed counts towards its "Seen by".
        const ordered = await rankBoostedFirst(rawData);
        countBoostImpressions(ordered.map((row) => row.id));

        return {
            pagination: {
                page: parsedPage,
                limit: parsedLimit,
                totalRecords,
                totalPages
            },
            data: formatNearbyStores(ordered, pricingCtx)
        };
    },

    getAllSalons: async (params) => {
    const [initialResult, categoryDiscounts] = await Promise.all([
        userDbController.app.getAllSalons(params),
        getActiveCategoryDiscountsMap(),
    ]);
    let result = initialResult;

    // Fallback if no nearby results
    if (params.lat && params.lng && result.rawData.length === 0) {
        result = await userDbController.app.getAllSalons({
        ...params,
        lat: null,
        lng: null
        });
    }

    let bookingCount = null;
    if (params.userId) {
        const u = await userDbController.Models.User.findOne({
            where: { id: params.userId },
            attributes: ["paid_booking_count"],
            raw: true,
        });
        bookingCount = u?.paid_booking_count ?? null;
    }

    // 09 Boost, as in the nearby list above.
    const ordered = await rankBoostedFirst(result.rawData);
    countBoostImpressions(ordered.map((row) => row.id));

    return formatSalonList({
        rawData: ordered,
        page: params.page,
        limit: params.limit,
        totalRecords: result.totalRecords,
        lat: params.lat,
        lng: params.lng,
        pricingCtx: { bookingCount, categoryDiscounts },
    });
    },
    // getTopSalons: async ({ limit, page, gender, userId, lat, lng }) => {

    //     const { rawData, totalRecords } =
    //         await userDbController.app.getTopSalons({
    //             limit,
    //             page,
    //             gender,
    //             userId,
    //             lat,
    //             lng
    //         });

    //     return formatTopSalons({
    //         rawData,
    //         page,
    //         limit,
    //         totalRecords,
    //         lat,
    //         lng
    //     });
    // },
    // Favourite module middleware
    // CRUD favourites
    getMapMarkersClustered: async ({ body, user }) => {
        try {
            const { bounds, zoom, filters = {}, limit = 500 } = body;

            // Validate required fields
            if (!bounds || !bounds.northEast || !bounds.southWest || !zoom) {
                throw Error.BadRequest("bounds and zoom are required");
            }

            const userId = user && user.id ? user.id : null;

            // Get all markers from database
            const markers = await userDbController.app.getMapMarkers({
                bounds,
                filters,
                userId
            });

            // Apply limit
            const limitedMarkers = markers.slice(0, limit);

            // Clustering logic based on zoom level
            const CLUSTER_ZOOM_THRESHOLD = 14;
            const clusteringEnabled = zoom < CLUSTER_ZOOM_THRESHOLD;

            let response;

            if (clusteringEnabled) {
                // Perform clustering using grid-based algorithm
                const clusters = performClustering(limitedMarkers, zoom, bounds);

                response = {
                    success: true,
                    zoom,
                    clusteringEnabled: true,
                    data: {
                        clusters: clusters.clusters,
                        markers: clusters.outliers // Individual markers not in clusters
                    },
                    totalCount: markers.length,
                    timestamp: new Date().toISOString()
                };
            } else {
                // Return individual markers
                response = {
                    success: true,
                    zoom,
                    clusteringEnabled: false,
                    data: {
                        clusters: [],
                        markers: limitedMarkers.map(m => ({
                            id: m.id,
                            type: "marker",
                            name: m.name,
                            lat: parseFloat(m.lat),
                            lng: parseFloat(m.lng),
                            rating: parseFloat(m.rating),
                            isPremium: Boolean(m.isPremium),
                            isFavorite: Boolean(m.isFavorite)
                        }))
                    },
                    totalCount: markers.length,
                    timestamp: new Date().toISOString()
                };
            }

            return response;
        } catch (error) {
            console.error("Error in getMapMarkersClustered:", error);
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch map markers");
        }
    },

    getTopSalons: async (filters) => {

        const { page, limit, lat, lng } = filters;

        const offset = (page - 1) * limit;

        // Bounding box optimization
        if (filters.lat !== null && filters.lng !== null) {
            const EARTH_RADIUS = 6371;
            const radius = 5;

            const lat = filters.lat;
            const lng = filters.lng;

            const latDelta = (radius / EARTH_RADIUS) * (180 / Math.PI);
            const lngDelta =
                (radius / (EARTH_RADIUS * Math.cos(lat * Math.PI / 180))) *
                (180 / Math.PI);

            filters.minLat = lat - latDelta;
            filters.maxLat = lat + latDelta;
            filters.minLng = lng - lngDelta;
            filters.maxLng = lng + lngDelta;
        }

        const { rawData, totalRecords } =
            await userDbController.app.getTopSalons({
                ...filters,
                offset
            });

        return formatTopSalons({
            rawData,
            page,
            limit,
            totalRecords,
            lat,
            lng
        });
    },
    toggleFavourite: async (storeId, userId) => {

        if (!storeId) {
            return {
                status: 400,
                success: false,
                message: "store_id is required"
            };
        }
        // Validate store exists
        const store = await userDbController.app.validateStore(storeId);
        if (!store) {
            return {
                status: 404,
                success: false,
                message: "Store not found or inactive"
            };
        }
        const existing = await userDbController.app.findByStoreAndUser(storeId, userId);

        if (existing && existing.status === "active") {

            await userDbController.app.updateStatus(storeId, userId, "inactive");

            return {
                status: 200,
                success: true,
                message: "Store removed from favourites"
            };
        }

        // If exists but inactive → reactivate
        if (existing && existing.status === "inactive") {
            await userDbController.app.updateStatus(storeId, userId, "active");


            return {
                status: 200,
                success: true,
                message: "Store added to favourites"
            };
        }
        // If no record → create
        await userDbController.app.create(storeId, userId);

        return {
            status: 201,
            success: true,
            message: "Store added to favourites"
        };
    },
    getFavourites: async (userId, { lat = null, lng = null } = {}) => {

        const data = await userDbController.app.getUserFavourites(userId, { lat, lng });

        return {
            status: 200,
            success: true,
            message: "Favourites fetched successfully",
            data: formatNearbyStores(data)
        };
    },

    removeFavourite: async (storeId, userId) => {

        const existing = await userDbController.app.findActive(storeId, userId);

        if (!existing) {
            return {
                status: 404,
                success: false,
                message: "Favourite not found"
            };
        }

        await userDbController.app.updateStatus(storeId, userId, "inactive");

        return {
            status: 200,
            success: true,
            message: "Favourite removed successfully"
        };
    },
    // get category 
    getAllCategoryV2: async () => {
        try {
            const categories = await userDbController.Models.category.findAll({
                where: { status: "active" },
                attributes: ["id", "name", "image"],
                order: [["id", "DESC"]],
                raw: true,
            });

            if (!categories || categories.length === 0) {
                return [];
            }

            const mapped = categories.map((item) => ({
                id: item.id,
                label: item.name,
                imageUrl: item.image || null,
            }));

            return deduplicateCategoriesByName(mapped);

        } catch (error) {
            throw new Error("Failed to fetch categories");
        }
    },

    getstoredetailsv2: async ({ body, user }) => {
        try {

            const { store_id, sex } = body;

            if (!store_id) {
                throw Error.SomethingWentWrong("Salon ID is required");
            }

            const [
                store,
                services,
                stylists,
                reviews,
                languages,
                slots,
                amenities,
                ratingData,
                workingHours,
                reviewTopics
            ] = await Promise.all([
                userDbController.app.getStoreBasicDetailsv2(store_id),
                userDbController.app.getStoreServicesv2(store_id, sex),
                userDbController.app.getStylistsv2(store_id),
                userDbController.app.getReviewsv2(store_id),
                userDbController.app.getStoreLanguagesv2(store_id),
                userDbController.app.getSlotsv2(store_id),
                userDbController.app.getAmenitiesv2(store_id),
                userDbController.app.getRatingSummaryv2(store_id),
                userDbController.app.getWorkingHoursv2(store_id),
                userDbController.app.getReviewTopicCounts(store_id).catch(() => [])
            ]);

            if (!store) {
                throw Error.NotFound("Salon not found");
            }
            // A weekly-off day has no opening hours (the booking page already says "Closed").
            const weeklyOff = await userDbController.Models.StoreWeeklyHolidays.findAll({
                where: { store_id },
                attributes: ["weekday"],
                raw: true,
            }).catch(() => []);
            const weeklyOffNames = new Set(
                weeklyOff.map((w) => weekdayName(normalizeWeekday(w.weekday))).filter(Boolean)
            );
            const openSlots = Array.isArray(slots)
                ? slots.filter((sl) => !weeklyOffNames.has(sl.day))
                : slots;
            if (user?.id) void recordUserEvent({ userId: user.id, event: "salon_view", storeId: store_id });
            console.log("Raw languages from DB:", languages);

            const bookingCountForPricing = user?.paid_booking_count ?? null;
            const categoryDiscountsListing = await getActiveCategoryDiscountsMap();
            if (Array.isArray(services)) await attachOfferPrices(services);
            const pricedServices = Array.isArray(services)
                ? services.map((s) => ({
                    ...s,
                    discounted_amount: resolveDiscountedAmount(
                        s,
                        bookingCountForPricing,
                        categoryDiscountsListing.get(s.service_category)
                    ),
                }))
                : services;

            return {
                ...formatSalonResponse({
                    store,
                    services: pricedServices,
                    stylists,
                    reviews,
                    languages,
                    slots: openSlots,
                    amenities,
                    ratingData,
                    workingHours
                }),
                reviewTopics,
            };

        } catch (error) {
            throw Error.SomethingWentWrong(error.message);
        }
    },

    getTopCategoryServicesBySex: async ({ body }) => {
        try {

            const { sex } = body;

            const services =
            await userDbController.app.getTopCategoryServicesBySex(
                sex || "male"
            );

            return services;

        } catch (error) {

            throw Error.SomethingWentWrong(error.message);
        }
    },

    // Get Stores By Category
    getStoresByServiceCategory: async (req) => {

    try {

        const body = req.body || {};
        const query = req.query || {};
        const { category_id, sex, budget, rating } = body;

        const parsedLat =
            body.lat ?? body.latitude ?? query.lat ?? query.latitude;
        const parsedLng =
            body.lng ?? body.longitude ?? query.lng ?? query.longitude;

        const stores =
        await userDbController.app.getStoresByServiceCategory(
            {
                categoryId: category_id,
                sex,
                budget,
                rating,
                lat:
                    parsedLat != null && parsedLat !== "" && !isNaN(Number(parsedLat))
                        ? Number(parsedLat)
                        : null,
                lng:
                    parsedLng != null && parsedLng !== "" && !isNaN(Number(parsedLng))
                        ? Number(parsedLng)
                        : null,
            }
        );

        return formatNearbyStores(stores);

    } catch (error) {

        throw Error.SomethingWentWrong(error.message);
    }
    },

    // getactivecouponv2: async (req,user) => {
    //     try {
    //         // const userId = 1; // Temporary bypass for testing
    //         const getcoupons = await userDbController.app.getactivecoupons();
    //         console.log("Raw coupons from DB:", JSON.stringify(getcoupons, null, 2));

    //         if (!getcoupons || getcoupons.length == 0) {
    //             return []
    //         }

    //         const couponPromises = getcoupons.map(async (item) => {
    //             const usageCount = await userDbController.app.getCouponUsageCount(item, user);
    //             const couponData = item.get ? item.get({ plain: true }) : item;
    //             return {
    //                 ...couponData,
    //                 used_count: usageCount
    //             };
    //         });

    //         const couponsWithUsage = await Promise.all(couponPromises);

    //         const filteredCoupons = couponsWithUsage.filter(coupon => {
    //             if (parseInt(coupon.usage_limit) && parseInt(coupon.usage_limit) > 0) {
    //                 return coupon.used_count < parseInt(coupon.usage_limit);
    //             }
    //             return true;
    //         });

    //         return formatCouponResponse(filteredCoupons);

    //     } catch (error) {
    //         console.error("Error in getactivecouponv2:", error);
    //         throw Error.SomethingWentWrong("could not get active coupons");
    //     }
    // },
    // Home "Welcome gift" pop-up (Figma 04). Returns null once the user has
    // booked or redeemed the welcome coupon, or when it is not configured.
    getWelcomeOfferV2: async (req) => {
        const userId = req.user.id;
        const code = process.env.WELCOME_COUPON_CODE || "GLOWNEW";
        const coupon = await userDbController.app.getWelcomeCoupon(code);
        if (!coupon) return null;

        const [user, used] = await Promise.all([
            userDbController.Models.User.findOne({
                where: { id: userId },
                attributes: ["id", "registered_at", "paid_booking_count"],
                raw: true,
            }),
            userDbController.app.getCouponUsageCountv2(coupon.id, userId),
        ]);
        if (!user || Number(user.paid_booking_count || 0) > 0 || used > 0) return null;

        const hours = Number(process.env.WELCOME_OFFER_HOURS || 48);
        const created = user.registered_at ? new Date(user.registered_at) : null;
        let validUntil = created ? new Date(created.getTime() + hours * 3600 * 1000) : null;
        if (coupon.end_date && (!validUntil || new Date(coupon.end_date) < validUntil)) {
            validUntil = new Date(coupon.end_date);
        }
        if (validUntil && validUntil < new Date()) return null;

        return formatWelcomeOffer(coupon, validUntil);
    },

    getactivecouponv2: async (req) => {
        try {
            const userId = req.user.id;
            const storeId = req.query?.store_id ?? req.body?.store_id ?? null;
            const rawCity = req.query?.city ?? req.body?.city ?? null;
            const storeCity = rawCity || (storeId ? await userDbController.app.getStoreCityById(storeId) : null);

            const getcoupons = await userDbController.app.getactivecoupons();
            if (!getcoupons?.length) return [];

            const couponPromises = getcoupons.map(async (item) => {
                const couponData = item.get ? item.get({ plain: true }) : item;

                const usageCount = await userDbController.app.getCouponUsageCountv2(
                    couponData.id,
                    userId
                );

                return {
                    ...couponData,
                    used_count: usageCount || 0
                };
            });

            const couponsWithUsage = await Promise.all(couponPromises);

            const serviceCategoryIds = await userDbController.app.getServiceCategoryIds(
                parseServiceIds(req.query?.service_ids ?? req.body?.service_ids)
            );
            const now = new Date();
            const filteredCoupons = couponsWithUsage.filter(coupon => {
                if (!isCouponValidForContext(coupon, { now, storeCity, storeId, serviceCategoryIds })) {
                    return false;
                }
                const limit = Number(coupon.usage_limit);
                if (!isNaN(limit) && limit > 0) {
                    return coupon.used_count < limit;
                }
                return true;
            });

            return formatCouponResponse(filteredCoupons);

        } catch (error) {
            console.error("Error in getactivecouponv2:", error);
            throw Error.SomethingWentWrong("could not get active coupons");
        }
    },
    addGuestDetails: async ({ body, user }) => {
        try {
            const { name, gender, age, phone } = body;
            if (!name || !gender || !age || !phone) {
                throw Error.BadRequest("name, gender, age and phone are required");
            }

            const cleanPhone = normalizeIndianMobileNumber(phone);
            if (!cleanPhone) {
                throw Error.BadRequest("Guest phone number must be a valid 10-digit Indian mobile number");
            }

            const normalizedGender = normalizeGender(gender);
            if (!normalizedGender) {
                throw Error.BadRequest("Guest gender must be Male or Female");
            }

            // const userId = 36; // Constant userId for testing
            return await userDbController.app.addGuestDetails({ ...body, phone: cleanPhone, gender: normalizedGender }, user.id);
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong(error.message);
        }
    },

    getGuestDetails: async (user) => {
        try {
            // const userId = 36; // Constant userId for testing
            return await userDbController.app.getGuestDetails(user.id);
        } catch (error) {
            throw Error.SomethingWentWrong(error.message);
        }
    },
    updateGuestDetails: async (req) => {
        try {
            const { guestId, name, gender, age, phone, status} = req.body;
            const userId = req.user.id;
            console.log("guestId:", guestId);
                console.log("user_id:", userId);
                console.log("BODY:",req.body);

            if (!guestId) {
                console.log(guestId)
                throw Error.BadRequest("guestId is required");
            }

            // At least one field should be provided for update
            if (!name && !gender && !age && !phone && !status) {
                throw Error.BadRequest("At least one field (name, gender, age, phone, status) is required for update");
            }

            const updateBody = { ...req.body };
            if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
                const cleanPhone = normalizeIndianMobileNumber(phone);
                if (!cleanPhone) {
                    throw Error.BadRequest("Guest phone number must be a valid 10-digit Indian mobile number");
                }
                updateBody.phone = cleanPhone;
            }
            if (gender !== undefined && gender !== null && String(gender).trim() !== '') {
                const normalizedGender = normalizeGender(gender);
                if (!normalizedGender) {
                    throw Error.BadRequest("Guest gender must be Male or Female");
                }
                updateBody.gender = normalizedGender;
            }

            return await userDbController.app.updateGuestDetails(guestId, updateBody, userId);
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong(error.message);
        }
    },
    getProfileV2: async ({ user }) => {
        try {
            if (!user || !user.id) {
                throw Error.Unauthorized("User not authenticated");
            }
            const profile = await userDbController.app.getProfileV2(user.id);
            if (!profile) {
                throw Error.NotFound("User profile not found");
            }
            return profile;
        } catch (error) {
            console.error("Error in getProfileV2 middleware:", error);
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to fetch profile");
        }
    },
    updateProfileV2: async ({ body, file, user }) => {
        try {
            if (!user || !user.id) {
                throw Error.Unauthorized("User not authenticated");
            }

            let { name, firstname, lastname, email, phone, age, gender, dob, city, country } = body;
            if (!firstname && name) {
                const parts = String(name).trim().split(' ');
                firstname = parts[0];
                if (parts.length > 1) {
                    lastname = parts.slice(1).join(' ');
                }
            }
            const profilePic = file ? file.path : body.profilePic;

            // Basic validation
            if (email && !/^\S+@\S+\.\S+$/.test(email)) {
                throw Error.BadRequest("Invalid email format");
            }

            let normalizedPhone = phone;
            if (phone !== undefined && phone !== null && String(phone).trim() !== '' && String(phone).trim() !== 'null') {
                const cleanPhone = normalizeIndianMobileNumber(phone);
                if (!cleanPhone) {
                    throw Error.BadRequest("Phone number must be a valid 10-digit Indian mobile number");
                }
                normalizedPhone = cleanPhone;
            }

            let normalizedGender = gender;
            if (gender !== undefined && gender !== null && String(gender).trim() !== '') {
                normalizedGender = normalizeGender(gender);
                if (!normalizedGender) {
                    throw Error.BadRequest("Gender must be Male or Female");
                }
            }

            const updateData = { firstname, lastname, email, phone: normalizedPhone, age, gender: normalizedGender, dob, city, country, profilePic };

            const success = await userDbController.app.updateProfileV2(user.id, updateData);
            if (!success) {
                throw Error.SomethingWentWrong("Failed to update profile");
            }

            return "Profile updated successfully";
        } catch (error) {
            console.error("Error in updateProfileV2 middleware:", error);
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to update profile");
        }
    },
    deleteUserV2: async ({ user, body, query }) => {
        try {
            if (!user || !user.id) {
                throw Error.Unauthorized("User not authenticated");
            }

            // Optional leave reason from the app; never blocks the deletion.
            const reason = body?.reason ?? query?.reason;
            const note = body?.note ?? query?.note;
            if (reason || note) {
                await recordFeedback(user.id, { type: "account_delete", reason, note }).catch((error) =>
                    console.warn("[deleteUserV2] reason not recorded:", error?.message || error)
                );
            }

            const success = await userDbController.app.deleteUserV2(user.id);
            if (!success) {
                throw Error.SomethingWentWrong("Failed to delete user account");
            }

            return "Account deleted successfully";
        } catch (error) {
            console.error("Error in deleteUserV2 middleware:", error);
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to delete account");
        }
    },

    // App-reported location: live GPS (on open / on ~500 m moves) or a place
    // the user picked manually. Bookings snapshot it - see userLocation.js.
    saveLocationV2: async ({ user, body }) => {
        try {
            if (!user?.id) throw Error.Unauthorized("User not authenticated");
            const location = parseLocation(body);
            if (!location) throw badRequest("Valid lat and lng are required");
            return await recordUserLocation(user.id, location);
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to save location");
        }
    },

    // Batch of app events (taps, screens, gestures, searches, ...); see
    // appUsageTracker.js for the accepted types and fields.
    saveAppEventsV2: async ({ user, body, client }) => {
        try {
            if (!user?.id) throw Error.Unauthorized("User not authenticated");
            if (!Array.isArray(body?.events) || !body.events.length) {
                throw badRequest("events must be a non-empty array");
            }
            return await recordAppEvents(user.id, body.events, client);
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to save events");
        }
    },

    // Install source, reported once after the first login.
    saveAttributionV2: async ({ user, body, client }) => {
        try {
            if (!user?.id) throw Error.Unauthorized("User not authenticated");
            return await recordAttribution(user.id, body, client);
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to save attribution");
        }
    },

    // A reason the user picked (checkout exit, cancel, ...).
    saveFeedbackV2: async ({ user, body }) => {
        try {
            if (!user?.id) throw Error.Unauthorized("User not authenticated");
            const saved = await recordFeedback(user.id, body);
            if (!saved) {
                throw badRequest("type must be checkout_exit, account_delete, cancel_booking or other, with a reason or note");
            }
            return saved;
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Failed to save feedback");
        }
    },

    heartbeat: async ({ user, body, client }) => {
        try {
            if (!user?.id) throw Error.Unauthorized("User not authenticated");
            const isOnline = body?.online !== false;
            // Going to the background is always written; a foreground ping touches the session
            // row at most once per HEARTBEAT_DB_WRITE_INTERVAL_SECONDS (presence itself is in Redis).
            if (!isOnline || (await claimUserSessionTouch(user.id))) {
                await userDbController.Models.UserSession.update(
                    { updated_at: isOnline ? new Date() : new Date(0) },
                    { where: { user_id: user.id, status: "active" } }
                );
            }
            await recordAppHeartbeat({
                userId: user.id,
                online: isOnline,
                platform: client?.platform || null,
                appVersion: client?.appVersion || null,
            });
            try {
                const presence = await import("../../core/utils/presenceService.js");
                if (isOnline) await presence.markUserOnline(user.id);
                else await presence.markUserOffline(user.id);
            } catch (presenceErr) {
                console.warn(
                    "[Heartbeat] User presence Redis update failed:",
                    presenceErr?.message || presenceErr
                );
            }
            return { ok: true, online: isOnline };
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong("Heartbeat failed");
        }
    },

    /**
     * Search individual services by name.
     * Query params: q, lat, lng, gender, category, page, limit
     */
    searchServices: async (req) => {
        try {
            const q = req.query?.q || req.body?.q || '';
            if (!q.trim()) throw { status: 400, message: 'q is required' };

            const lat = req.query?.lat != null ? Number(req.query.lat) : null;
            const lng = req.query?.lng != null ? Number(req.query.lng) : null;
            const gender = req.query?.gender || req.body?.gender || null;
            const category = req.query?.category || req.body?.category || null;
            const page = parseInt(req.query?.page || req.body?.page || '1', 10);
            const limit = Math.min(parseInt(req.query?.limit || req.body?.limit || '20', 10), 50);

            const [result, categoryDiscounts] = await Promise.all([
                userDbController.app.searchServices({
                    q,
                    lat: lat != null && !isNaN(lat) ? lat : null,
                    lng: lng != null && !isNaN(lng) ? lng : null,
                    gender,
                    category,
                    page,
                    limit,
                }),
                getActiveCategoryDiscountsMap(),
            ]);

            const bookingCount = req.user?.paid_booking_count ?? null;
            return {
                ...result,
                services: applyServicePricing(result.services, bookingCount, categoryDiscounts),
            };
        } catch (error) {
            if (error.status) throw error;
            throw Error.SomethingWentWrong(error.message || 'Failed to search services');
        }
    },

    getBannerOffersV2: async ({ user, body }) => {
        try {
            const {
                bannerId = null,
                lat = 22.7196,
                lng = 75.8577,
                page = 1,
                limit = 10,
                sort = "biggest_discount",
                dealFilter = "all",
                gender = null,
                minRating = null,
                maxPrice = null,
                maxDistance = 50,
            } = body || {};

            const parsedLat = Number(lat) || 22.7196;
            const parsedLng = Number(lng) || 75.8577;
            const parsedPage = Math.max(1, Number(page) || 1);
            const parsedLimit = Math.min(50, Math.max(1, Number(limit) || 10));

            let banner = null;
            if (bannerId != null && String(bannerId).trim() !== "") {
                banner = await userDbController.Models.Banner.findOne({
                    where: { id: Number(bannerId), status: "active" },
                    raw: true,
                });
            }
            if (!banner) {
                banner = await userDbController.Models.Banner.findOne({
                    where: { status: "active", place: "user" },
                    order: [["sort_order", "ASC"], ["id", "DESC"]],
                    raw: true,
                });
            }

            let rawConfig = banner?.campaign_config || null;
            if (typeof rawConfig === "string") {
                try {
                    rawConfig = JSON.parse(rawConfig);
                } catch (_) {
                    rawConfig = null;
                }
            }
            const cfg = (rawConfig && typeof rawConfig === "object") ? rawConfig : {};

            const [{ rawData }, categoryDiscounts] = await Promise.all([
                userDbController.app.getNearbyStoresv2({
                    latitude: parsedLat,
                    longitude: parsedLng,
                    gender,
                    radius: Math.min(Number(maxDistance) || 50, 100),
                    user_id: user?.id || null,
                    limit: 50,
                    page: 1,
                    sort: "distance",
                    minRating: minRating != null ? Number(minRating) : null,
                    maxPrice: maxPrice != null ? Number(maxPrice) : null,
                    hasOffers: false,
                }),
                getActiveCategoryDiscountsMap(),
            ]);

            let favoriteIds = new Set();
            if (user?.id) {
                const favRows = await userDbController.Models.Favourites.findAll({
                    where: { user_id: user.id, status: "active" },
                    attributes: ["store_id"],
                    raw: true,
                });
                favoriteIds = new Set(favRows.map((f) => Number(f.store_id)));
            }

            const baseFormatted = formatNearbyStores(rawData, {
                bookingCount: user?.paid_booking_count ?? null,
                categoryDiscounts,
            });

            const parseRawServices = (rawList) => {
                if (Array.isArray(rawList)) return rawList;
                if (typeof rawList === "string") {
                    try {
                        const parsed = JSON.parse(rawList);
                        return Array.isArray(parsed) ? parsed : [];
                    } catch (_) {
                        return [];
                    }
                }
                return [];
            };

            let globalMinPrice = null;
            let globalMaxDiscount = 0;

            // A banner can be about one service ("Haircut ₹49"): campaign_config.serviceKeywords
            // keeps only the services whose name contains one of the words.
            const serviceKeywords = (Array.isArray(cfg.serviceKeywords) ? cfg.serviceKeywords : [])
                .map((k) => String(k).trim().toLowerCase())
                .filter(Boolean);
            const matchesBanner = (s) =>
                serviceKeywords.length === 0 ||
                serviceKeywords.some((k) => String(s.name || "").toLowerCase().includes(k));

            const enriched = baseFormatted.map((formatted, idx) => {
                const rawStore = rawData[idx] || {};
                const services = parseRawServices(rawStore.servicesList)
                    .filter(matchesBanner)
                    .map((s) => {
                        const orig = Number(s.price ?? s.discountedPrice ?? 0);
                        const disc = Number(s.discountedPrice ?? s.price ?? orig);
                        if (!orig && !disc) return null;
                        const pct = orig > disc && orig > 0
                            ? Math.round(((orig - disc) / orig) * 100)
                            : 0;
                        if (disc > 0 && (globalMinPrice === null || disc < globalMinPrice)) {
                            globalMinPrice = disc;
                        }
                        if (pct > globalMaxDiscount) {
                            globalMaxDiscount = pct;
                        }
                        return {
                            name: String(s.name || "").trim(),
                            price: orig,
                            discountedPrice: disc,
                            discountPercent: pct,
                            savings: Math.max(0, orig - disc),
                        };
                    })
                    .filter((s) => s && s.name.length > 0)
                    .sort((a, b) => {
                        if (serviceKeywords.length > 0) return a.discountedPrice - b.discountedPrice;
                        if ((a.discountedPrice <= 9) !== (b.discountedPrice <= 9)) {
                            return a.discountedPrice <= 9 ? -1 : 1;
                        }
                        if (b.discountPercent !== a.discountPercent) {
                            return b.discountPercent - a.discountPercent;
                        }
                        return a.discountedPrice - b.discountedPrice;
                    });

                const discountedOnly = services.filter(
                    (s) => s.discountedPrice < s.price || s.discountedPrice <= 9
                );
                const dealSource = serviceKeywords.length > 0 || discountedOnly.length === 0
                    ? services
                    : discountedOnly;
                const featuredDeals = dealSource.slice(0, 2);
                const topDeal = dealSource[0] || null;
                const remainingCount = Math.max(0, dealSource.length - 1);
                const maxOtherPct = dealSource.slice(1).reduce(
                    (acc, s) => Math.max(acc, s.discountPercent),
                    0
                );

                const isFav = favoriteIds.has(Number(formatted.id)) || formatted.isFavorite;
                const nextSlotShort = formatted.nextSlot
                    ? String(formatted.nextSlot).replace(/^today,\s*/i, "")
                    : null;

                return {
                    ...formatted,
                    isFavorite: isFav,
                    isSignature: Boolean(formatted.isPremium || Number(formatted.rating || 0) >= 4.5),
                    dealsCount: dealSource.length,
                    nextSlotShort,
                    featuredDeals,
                    bestDiscountPercent: topDeal?.discountPercent || 0,
                    minDealPrice: services.reduce(
                        (min, s) => Math.min(min, s.discountedPrice),
                        services[0]?.discountedPrice ?? 999999
                    ),
                    highlightDeal: topDeal
                        ? {
                              badgeText: topDeal.discountedPrice <= 9
                                  ? `₹${Math.round(topDeal.discountedPrice)}`
                                  : topDeal.discountPercent > 0
                                      ? `${topDeal.discountPercent}%`
                                      : `₹${Math.round(topDeal.discountedPrice)}`,
                              isFlatPrice: topDeal.discountedPrice <= 9 || topDeal.discountPercent === 0,
                              serviceName: topDeal.name,
                              discountedPrice: Math.round(topDeal.discountedPrice),
                              originalPrice: topDeal.price > topDeal.discountedPrice
                                  ? Math.round(topDeal.price)
                                  : null,
                              discountPercent: topDeal.discountPercent,
                          }
                        : null,
                    moreDealsLabel: remainingCount > 0
                        ? (maxOtherPct > 0
                            ? `+ ${remainingCount} more ${remainingCount === 1 ? "deal" : "deals"} up to ${maxOtherPct}% off`
                            : `+ ${remainingCount} more ${remainingCount === 1 ? "deal" : "deals"}`)
                        : null,
                };
            });

            const targetedStoreId = banner?.store_id ? Number(banner.store_id) : null;
            const signaturePool = targetedStoreId
                ? enriched.filter((s) => Number(s.id) === targetedStoreId).concat(
                      enriched.filter((s) => Number(s.id) !== targetedStoreId)
                  )
                : [...enriched].sort((a, b) => {
                      if (b.isSignature !== a.isSignature) return b.isSignature ? 1 : -1;
                      if (b.rating !== a.rating) return b.rating - a.rating;
                      return (a.distance ?? 999) - (b.distance ?? 999);
                  });

            const signatureSalons = signaturePool
                .filter((s) => s.featuredDeals.length > 0)
                .slice(0, 5);

            let filtered = enriched.filter((s) => s.highlightDeal !== null);
            switch (String(dealFilter || "all").toLowerCase()) {
                case "deals_9":
                    filtered = filtered.filter((s) => s.minDealPrice <= 9);
                    break;
                case "under_199":
                    filtered = filtered.filter((s) => s.minDealPrice <= 199);
                    break;
                case "under_499":
                    filtered = filtered.filter((s) => s.minDealPrice <= 499);
                    break;
                case "rating_4":
                    filtered = filtered.filter((s) => Number(s.rating || 0) >= 4.0);
                    break;
                default:
                    break;
            }

            // A one-service banner ("Head massage ₹199") lists the cheapest first,
            // so the price on the banner is what the user sees at the top.
            const effectiveSort = serviceKeywords.length > 0 && String(sort || "biggest_discount").toLowerCase() === "biggest_discount"
                ? "price_asc"
                : sort;
            switch (String(effectiveSort || "biggest_discount").toLowerCase()) {
                case "nearest":
                case "distance":
                    filtered.sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));
                    break;
                case "rating":
                    filtered.sort((a, b) => (b.rating || 0) - (a.rating || 0));
                    break;
                case "price_asc":
                    filtered.sort((a, b) => a.minDealPrice - b.minDealPrice);
                    break;
                case "biggest_discount":
                default:
                    filtered.sort((a, b) => {
                        if (b.bestDiscountPercent !== a.bestDiscountPercent) {
                            return b.bestDiscountPercent - a.bestDiscountPercent;
                        }
                        return (a.distance ?? 999) - (b.distance ?? 999);
                    });
                    break;
            }

            const totalRecords = filtered.length;
            const totalPages = Math.max(1, Math.ceil(totalRecords / parsedLimit));
            const startIdx = (parsedPage - 1) * parsedLimit;
            const pagedOffers = filtered.slice(startIdx, startIdx + parsedLimit);

            const endsAtDate = banner?.end_date ? new Date(banner.end_date) : null;
            const validEnd = endsAtDate && !isNaN(endsAtDate.getTime())
                ? endsAtDate
                : new Date(Date.now() + ((4 * 24 + 12) * 3600 + 36 * 60) * 1000);
            const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
            const defaultTill = `Till ${validEnd.getUTCDate()} ${months[validEnd.getUTCMonth()]}`;

            // Admin-uploaded banners are auto-named "GloUp Special #129"; the row number is
            // not something to show a customer.
            const campaignTitle = cfg.title
                || String(banner?.name || "").replace(/\s*#\d+\s*$/, "").trim()
                || "Festive Glow-Up";
            const heroPriceLabel = cfg.heroPriceLabel || `₹${globalMinPrice ?? 9}`;
            const defaultPerks = [
                {
                    title: heroPriceLabel,
                    subtitle: "Threading & trims on your first visit",
                    isAccent: false,
                },
                {
                    title: `${globalMaxDiscount > 0 ? globalMaxDiscount : 60}%`,
                    subtitle: "Off hair, skin & spa menus",
                    isAccent: false,
                },
                {
                    title: "Free",
                    subtitle: "Hair spa on bills above ₹1,499",
                    isAccent: true,
                },
            ];

            const defaultCollage = [];

            return {
                campaign: {
                    bannerId: banner?.id ?? null,
                    title: campaignTitle,
                    eyebrow: cfg.eyebrow || `GLOUP · ${String(campaignTitle).toUpperCase()}`,
                    headlinePrefix: cfg.headlinePrefix || "Services from",
                    heroPriceLabel,
                    subtitle: cfg.subtitle || banner?.description || `Up to ${globalMaxDiscount > 0 ? globalMaxDiscount : 60}% off at ${Math.max(totalRecords, 1)}+ salons near you`,
                    endsAt: validEnd.toISOString(),
                    tillLabel: cfg.tillLabel || defaultTill,
                    collageImages: Array.isArray(cfg.collageImages) && cfg.collageImages.length >= 3
                        ? cfg.collageImages.slice(0, 3)
                        : defaultCollage,
                    perks: Array.isArray(cfg.perks) && cfg.perks.length > 0
                        ? cfg.perks
                        : defaultPerks,
                    signatureSectionEyebrow: cfg.signatureSectionEyebrow || "HANDPICKED",
                    signatureSectionTitle: cfg.signatureSectionTitle || "Signature salons",
                    allOffersEyebrow: cfg.allOffersEyebrow || "ALL OFFERS",
                    allOffersSuffix: cfg.allOffersSuffix || `salons on ${campaignTitle}`,
                    terms: cfg.terms || "₹9 deal valid once per user on the first booking, on selected services. Prices include taxes.",
                    shareText: cfg.shareText || `Check out GloUp ${campaignTitle}! Services starting ${heroPriceLabel} near you.`,
                },
                signatureSalons,
                allOffers: {
                    pagination: {
                        page: parsedPage,
                        limit: parsedLimit,
                        totalRecords,
                        totalPages,
                    },
                    salons: pagedOffers,
                },
            };
        } catch (error) {
            console.error("getBannerOffersV2 error:", error);
            if (error.status) throw error;
            throw Error.SomethingWentWrong(error.message || "Failed to fetch banner offers");
        }
    },

    getNearbyLocalitiesV2: async ({ body }) => {
        try {
            const rawLat = body?.lat ?? body?.latitude;
            const rawLng = body?.lng ?? body?.longitude;
            const lat = Number(rawLat);
            const lng = Number(rawLng);
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
                throw badRequest("Valid lat and lng are required");
            }

            const radiusKm = body?.radiusKm != null ? Number(body.radiusKm) : 25;
            const limit = body?.limit != null ? Number(body.limit) : 8;
            const q = typeof body?.q === "string" ? body.q.trim() : null;

            const localities = await userDbController.app.getNearbyLocalitiesV2({
                latitude: lat,
                longitude: lng,
                radiusKm,
                limit,
                q,
            });

            return {
                localities,
            };
        } catch (error) {
            console.error("getNearbyLocalitiesV2 error:", error);
            if (error.status) throw error;
            throw Error.SomethingWentWrong(error.message || "Failed to fetch nearby localities");
        }
    },

}
