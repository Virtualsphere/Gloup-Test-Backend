import { Router } from "express";
import require from "requirejs";
const rateLimit = require("express-rate-limit");
import { verifyadmin } from "../controller/authcontroller.js";
import { upload, categoryupload, bannerupload, bannerimage, profileimage, imageSizeMiddleware, categoryimage } from "../../core/utils/imageResizer.js";

import {
  addbanner,
  getBannersV2,
  updateBanner,
  duplicateBanner,
  sendMarketingWhatsapp,
  sendVideoMarketingWhatsapp,
  sendMarketingSMS,
  getPartnerPaymentStatus,
  bookingSSE,
  addcategory,
  addcoupons,
  addnotification,
  getScheduledNotifications,
  cancelScheduledNotification,
  sendTargetedNotification,
  getnotificationbyid,
  addpayouts,
  addsubscription,
  createPartner,
  createService,
  bulkCreateServices,
  deletebanner,
  deletecategory,
  deletePartner,
  deletereviewrequest,
  editPartner,
  editService,
  updateServiceImportant,
  updateServiceAmount,
  getGenderProbabilityUsers,
  updateUserGender,
  getCategoryDiscountOverview,
  getCategoryDiscountHistory,
  addCategoryDiscount,
  endCategoryDiscountNow,
  cancelScheduledCategoryDiscount,
  getAdvancedSearch,
  getallcategory,
  getallcoupons,
  getallnotification,
  getLoyaltyStatusCounts,
  getallpartner,
  getallpartnerdetails,
  getallsubscription,
  getalluserbooking,
  getallusers,
  getbanner,
  getBookings,
  getCancelledOrders,
  getCategoryRevenue,
  getCustomers,
  getdashboard,
  updateDashboardDataStartDate,
  getUsersListV2,
  getUsersSummaryV2,
  getUserProfileV2,
  getUserActivityV2,
  getUserOffersV2,
  getBookingsListV2,
  getTopSalonsByDateRange,
  getBookingsSummaryV2,
  getFreeBookingLimit,
  updateFreeBookingLimit,
  getDashboardV2Metrics,
  getDashboardV2Alerts,
  getLiveStats,
  getFilteredStores,
  getFilterReport,
  getMonthlyReport,
  getMonthlyBookingsReport,
  getBookingsByDateRange,
  getCurrentMonthBookingsCount,
  getpayoutlogs,
  getrefundrequests,
  getRegisteredStore,
  getRevenueCategory,
  getRevenueCategoryGrowth,
  getreviewrequest,
  getallreviews,
  getReviewsListV2,
  getReviewsSummaryV2,
  updateReviewStatusV2,
  replyReviewV2,
  deleteReviewReplyV2,
  getSalons,
  getservices,
  getStoreBySearch,
  getStoresByStatus,
  getTopPerformingSalon,
  updatecoupons,
  updateMultiplePartner,
  updateMultipleStore,
  updatepartner,
  updaterefundrequests,
  updatereviewrequest,
  updateSalon,
  updatesubscription,
  updateuser,
  getverifyPartnerlist,
  verifypartnerdetails,
  getBookingsDetails,
  getBookingsDetailsByOrderDate,
  getBookingsDetailsById,
  updatebookingstatus,
  downloadBookingPDF,
  getInvoicePartnersToday,
  getInvoiceDetailsForPartner,
  markInvoicePayout,
  undoInvoicePayout,
  getPartnersNeedingManualSubscription,
  getAllManualPartnerSubscriptions,
  assignManualPartnerSubscription,
  updateManualPartnerSubscription,
  deactivateManualPartnerSubscription,
  getManualSubscriptionsListV2,
  getManualSubscriptionsSummaryV2,
  getManualSubscriptionHistoryV2,
  getInvoicePayoutsSummaryV2,
  getInvoicePayoutPartnersV2,
  getPartnerInvoiceDaysV2,
  setPartnerPayoutFrequencyV2,
  payPartnerInvoicesV2,
  getMonthlyReportSummaryV2,
  getMonthlyReportSalonsV2,
  getAnalyticsProfitabilityV2,
  getAnalyticsSwitchingV2,
  getAnalyticsGravityV2,
  getAnalyticsUninstalledV2,
  getUserAnalyticsOverviewV2,
  getUserRetentionV2,
  getDeepUserInsightsV2,
  getServiceIntelligenceV2,
  getBookingIntelligenceV2,
  getSalonHeatmapV2,
  getSalonCategoryV2,
  getPartnerPickerV2,
  getPartnerOverviewV2,
  getUserSegmentsV2,
  getUserLiveFeedV2,
  getBehaviorAnalyticsV2,
  getClickInteractionV2,
  getGrowthDashboardV2,
  sendBulkUserPushV2,
  resetAllUserPaidBookingCounts,
  downloadInvoicePDF,
  getInvoicePartnersMonthly,
  getMonthlyInvoiceDetailsForPartner,
  downloadMonthlyInvoicePDF,
  downloadUsersExcel,
  updaterefundBooking,
  razorpayRefundBooking,
  walletRefundBooking,
  checkRefundStatus,
  getservicecategorylist,
  updateservicecategoryimage,
  createdefaulttimeslot,
  blockAndUnblockSlot,
  getBlockedSlots,
  getlanguage,
  getamenitylist,
  getserviceprovidedfor,
  getallpartnersubscription,
  getpartnersubscriptionbyid,
  updatepartnersubscription,
  deletepartnersubscription,
  addpartnersubscription,
  getallpartnersubscriptionfeatures,
  deleteservice,
  listStoreHolidays,
  addStoreHoliday,
  removeStoreHoliday,
  addWeeklyHoliday,
  removeWeeklyHoliday,
} from "../controller/adminappcontroller.js";

import { getservicecategory } from "../../Partner/controller/partnerappcontroller.js";
import { S3upload } from "../../core/utils/s3/s3Upload.js";
import { marketingUpload } from "../../core/utils/marketingUpload.js";
import { marketingVideoUpload } from "../../core/utils/marketingVideoUpload.js";
import { broadcastNewBooking } from "../../core/utils/sseManager.js";




export const approutes = Router();

approutes.post("/getallusers", verifyadmin, getallusers);
approutes.post("/downloadUsersExcel", verifyadmin, downloadUsersExcel);
approutes.post("/addsubscription", verifyadmin, addsubscription);
approutes.post("/updateuser", verifyadmin, updateuser);
approutes.post("/getalluserdeatils", verifyadmin, getalluserbooking);
approutes.post("/getUsersListV2", verifyadmin, getUsersListV2); // Paginated users: SQL search/filters, gender, city, join date, source, last active, last booking, booking count
approutes.post("/getUsersSummaryV2", verifyadmin, getUsersSummaryV2); // Users KPIs: totals, gender, booked users, new per month, growth, top cities, latest activity
approutes.post("/getUserProfileV2", verifyadmin, getUserProfileV2); // Body { id } - profile for any status + bookings with real status, amounts paid, savings
approutes.post("/getUserActivityV2", verifyadmin, getUserActivityV2); // Body { id, limit } - merged timeline + push notification history
approutes.post("/getUserOffersV2", verifyadmin, getUserOffersV2); // Body { id } - coupons redeemed + wallet transactions
approutes.post("/getallpartner", verifyadmin, getallpartner);
approutes.post("/getallpartnerdetails", verifyadmin, getallpartnerdetails);
approutes.post("/getrefundrequets", verifyadmin, getrefundrequests);

//maddy
approutes.post("/updatesubscription", verifyadmin, updatesubscription);
approutes.post("/updatepartner", verifyadmin, updatepartner);
approutes.post("/updateMultiplePartner", verifyadmin, updateMultiplePartner);
approutes.post("/deletePartner", verifyadmin, deletePartner);
//approutes.post("/createpartner", verifyadmin, upload.fields([{ name: 'images', maxCount: 6 }, { name: 'documents', maxCount: 2 }, { name: "logo", maxCount: 1 }]), imageSizeMiddleware, createPartner);
// approutes.post('/editpartner', verifyadmin, upload.fields([{ name: 'images', maxCount: 6 }, { name: 'documents', maxCount: 2 }, { name: "logo", maxCount: 1 }]), imageSizeMiddleware, editPartner);
approutes.post("/createpartner", verifyadmin, S3upload.fields([{ name: 'images', maxCount: 15 }, { name: 'documents', maxCount: 5 }, { name: "logo", maxCount: 1 }]), createPartner);
approutes.post('/editpartner', verifyadmin, S3upload.fields([{ name: 'images', maxCount: 15 }, { name: 'documents', maxCount: 5 }, { name: "logo", maxCount: 1 }]), editPartner);
approutes.post('/getpartnerverification/:id', verifyadmin, verifypartnerdetails);
approutes.post('/getverifypartner', verifyadmin, getverifyPartnerlist);

// services
approutes.post('/createservice', verifyadmin, createService);
approutes.post(
    '/bulkcreateservices',
    verifyadmin,
    marketingUpload.fields([{ name: 'excel', maxCount: 1 }]),
    bulkCreateServices
);
approutes.post("/getPartnerPaymentStatus", verifyadmin, getPartnerPaymentStatus);
approutes.post('/editservice', verifyadmin, editService);
approutes.post('/updateserviceimportant', verifyadmin, updateServiceImportant);
approutes.post('/updateserviceamount', verifyadmin, updateServiceAmount);
approutes.post('/getgenderprobabilityusers', verifyadmin, getGenderProbabilityUsers);
approutes.post('/updateusergender', verifyadmin, updateUserGender);
approutes.post('/getcategorydiscountoverview', verifyadmin, getCategoryDiscountOverview);
approutes.post('/getcategorydiscounthistory', verifyadmin, getCategoryDiscountHistory);
approutes.post('/addcategorydiscount', verifyadmin, addCategoryDiscount);
approutes.post('/endcategorydiscountnow', verifyadmin, endCategoryDiscountNow);
approutes.post('/cancelscheduledcategorydiscount', verifyadmin, cancelScheduledCategoryDiscount);
approutes.post('/getservicecategorylist', verifyadmin, getservicecategorylist);
approutes.post('/updateservicecategoryimage', verifyadmin, S3upload.single('image'), updateservicecategoryimage);
approutes.post("/getservices", verifyadmin, getservices);
approutes.post("/deleteservice", verifyadmin, deleteservice);

// TimeSlot
approutes.post('/generateDefaultSlots', verifyadmin, createdefaulttimeslot);
approutes.post('/blockandunblockslot', verifyadmin, blockAndUnblockSlot);
approutes.post('/getblockedslots', verifyadmin, getBlockedSlots);
approutes.post('/getlanguagelist', verifyadmin, getlanguage);
approutes.post('/getamenitylist', verifyadmin, getamenitylist);
approutes.post('/getserviceprovidedforoptions', verifyadmin, getserviceprovidedfor);

// Store holidays (one-off + weekly) — any salon via store_id
approutes.post('/listholidays', verifyadmin, listStoreHolidays);
approutes.post('/addholiday', verifyadmin, addStoreHoliday);
approutes.post('/removeholiday', verifyadmin, removeStoreHoliday);
approutes.post('/addweeklyholiday', verifyadmin, addWeeklyHoliday);
approutes.post('/removeweeklyholiday', verifyadmin, removeWeeklyHoliday);

approutes.post('/updaterefundrequest', verifyadmin, updaterefundrequests);
// approutes.post('/getallsubscription',verifyadmin,getallsubscription);

approutes.post('/getallsubscriptions', verifyadmin, getallsubscription);

// approutes.post("/getpost",)
approutes.post('/addpayout', verifyadmin, addpayouts);

// banner 
approutes.post('/addbanner', verifyadmin, S3upload.array('image', 10), addbanner);
approutes.post('/getactivebanner', verifyadmin, getbanner);
approutes.post('/deletebanner', verifyadmin, deletebanner);
approutes.post('/getbannersv2', verifyadmin, getBannersV2);
approutes.post('/updatebanner', verifyadmin, S3upload.single('image'), updateBanner);
approutes.post('/duplicatebanner', verifyadmin, duplicateBanner);

// category  
approutes.post("/addcategory", verifyadmin, S3upload.single('image'), categoryimage, addcategory);
//approutes.post("/addcategory", verifyadmin, addcategory);
approutes.post("/getallcategory", verifyadmin, getallcategory);
approutes.post("/deletecategory", verifyadmin, deletecategory);

//notification 
approutes.post('/addnotification', verifyadmin, S3upload.single('image'), addnotification);
approutes.post('/send-targeted-notification', verifyadmin, sendTargetedNotification);
approutes.post('/getalnotification', verifyadmin, getallnotification);
approutes.post('/getschedulednotifications', verifyadmin, getScheduledNotifications);
approutes.post('/cancelschedulednotification', verifyadmin, cancelScheduledNotification);
approutes.post('/getloyaltystatuscounts', verifyadmin, getLoyaltyStatusCounts);
approutes.post('/getnotificationbyid', verifyadmin, getnotificationbyid);
approutes.post(
    '/sendmarketingwhatsapp',
    verifyadmin,
    marketingUpload.fields([
        { name: 'excel', maxCount: 1 },
        { name: 'image', maxCount: 1 },
    ]),
    sendMarketingWhatsapp
);
approutes.post(
    '/sendvideomarketingwhatsapp',
    verifyadmin,
    marketingVideoUpload.fields([
        { name: 'excel', maxCount: 1 },
        { name: 'video', maxCount: 1 },
    ]),
    sendVideoMarketingWhatsapp
);
approutes.post(
    '/sendmarketingsms',
    verifyadmin,
    marketingUpload.fields([{ name: 'excel', maxCount: 1 }]),
    sendMarketingSMS
);

//reviews 
// approutes.post('/getrefundrequestrequest',verifyadmin,deletereviewrequest);
approutes.post('/getreviewrequest', verifyadmin, getreviewrequest);
approutes.post('/getallreviews', verifyadmin, getallreviews);
approutes.post('/updatereviewrequest', verifyadmin, updatereviewrequest);
approutes.post("/getReviewsListV2", verifyadmin, getReviewsListV2); // Paginated reviews: SQL search/filters, salon status/logo, customer type, pending removal request, admin reply
approutes.post("/getReviewsSummaryV2", verifyadmin, getReviewsSummaryV2); // Review KPIs per named IST range, top salons, queue sizes, reviewed salons
approutes.post("/updateReviewStatusV2", verifyadmin, updateReviewStatusV2); // Hide / restore one or many reviews
approutes.post("/replyReviewV2", verifyadmin, replyReviewV2); // Add or edit the admin reply to a review
approutes.post("/deleteReviewReplyV2", verifyadmin, deleteReviewReplyV2); // Remove the admin reply

// Partner subscription
approutes.post('/getallpartnersubscription', verifyadmin, getallpartnersubscription);
approutes.post('/getpartnersubscriptionbyid', verifyadmin, getpartnersubscriptionbyid);
approutes.post('/updatepartnersubscription', verifyadmin, updatepartnersubscription);
approutes.post('/deletepartnersubscription', verifyadmin, deletepartnersubscription);
approutes.post('/addpartnersubscription', verifyadmin, addpartnersubscription);
approutes.post('/getallpartnersubscriptionfeatures',verifyadmin, getallpartnersubscriptionfeatures);


approutes.post('/getpayoutlogs', verifyadmin, getpayoutlogs);

// approutes.post('/getall') 

approutes.post('/getdashborad', verifyadmin, getdashboard);
approutes.post('/updatedashboarddatastartdate', verifyadmin, updateDashboardDataStartDate);
approutes.post('/getDashboardV2Metrics', verifyadmin, getDashboardV2Metrics); // Same metrics for each requested { key, from, to } range
approutes.post('/getDashboardV2Alerts', verifyadmin, getDashboardV2Alerts); // Idle salons, overdue payouts, subscription dues, checkout drop-offs
approutes.get('/livestats', verifyadmin, getLiveStats);
// approutes.post('/getallcoupons',verifyadmin,getallcoupons);
approutes.post("/addcoupons", verifyadmin, addcoupons);
approutes.post("/getallcoupons", verifyadmin, getallcoupons);
approutes.post('/deletecoupons', verifyadmin, updatecoupons);

approutes.post("/getBookings", verifyadmin, getBookings);
approutes.post("/getBookingsDetails", verifyadmin, getBookingsDetails);
approutes.post("/getBookingsDetailsByOrderDate", verifyadmin, getBookingsDetailsByOrderDate); // Same as getBookingsDetails but filtered by appointment/order date (booking_date)
approutes.post("/getBookingsDetailsById", verifyadmin, getBookingsDetailsById);
approutes.post("/getBookingsListV2", verifyadmin, getBookingsListV2); // V2 bookings list: phone, city, slot time, services/categories; SQL search + payment + category filters
approutes.post("/getTopSalonsByDateRange", verifyadmin, getTopSalonsByDateRange); // Salons ranked by revenue (completed) for a date range
approutes.post("/getBookingsSummaryV2", verifyadmin, getBookingsSummaryV2); // Revenue (invoice rule), avg order value, today's revenue, bookings by hour placed
approutes.get("/bookings/sse", verifyadmin, bookingSSE);
// TEMP — remove before production
approutes.get("/bookings/sse/test", verifyadmin, (req, res) => {
  broadcastNewBooking({
    id: Math.floor(Math.random() * 1000),
    payable_amount: 850,
    status: "booked",
  });
  res.json({ success: true, message: "Test booking broadcasted" });
});
approutes.post("/updateBookingStatus", verifyadmin, updatebookingstatus);
approutes.post("/downloadBookingPDF/:id", verifyadmin, downloadBookingPDF);
approutes.post("/getinvoicepartnerstoday", verifyadmin, getInvoicePartnersToday);
approutes.post("/getinvoicedetails", verifyadmin, getInvoiceDetailsForPartner);
approutes.post("/markinvoicepayout", verifyadmin, markInvoicePayout);
approutes.post("/undoinvoicepayout", verifyadmin, undoInvoicePayout);
approutes.post("/getfreebookinglimit", verifyadmin, getFreeBookingLimit); // Free paid bookings before a partner needs a manual subscription
approutes.post("/updatefreebookinglimit", verifyadmin, updateFreeBookingLimit); // Body: { free_booking_limit } - whole number, 0 = no free bookings
approutes.post("/getpartnersneedingmanualsubscription", verifyadmin, getPartnersNeedingManualSubscription);
approutes.post("/getallmanualpartnersubscriptions", verifyadmin, getAllManualPartnerSubscriptions);
approutes.post("/assignmanualpartnersubscription", verifyadmin, assignManualPartnerSubscription);
approutes.post("/updatemanualpartnersubscription", verifyadmin, updateManualPartnerSubscription);
approutes.post("/deactivatemanualpartnersubscription", verifyadmin, deactivateManualPartnerSubscription);
approutes.post("/getManualSubscriptionsListV2", verifyadmin, getManualSubscriptionsListV2); // Paginated subscriptions + pending salons: SQL filters, email/city/bookings, owed today, collected
approutes.post("/getManualSubscriptionsSummaryV2", verifyadmin, getManualSubscriptionsSummaryV2); // Collected per IST range, status counts, owed now, due soon, plan mix, top partners, filter options
approutes.post("/getManualSubscriptionHistoryV2", verifyadmin, getManualSubscriptionHistoryV2); // One salon's fee deductions from daily payouts
approutes.post("/getInvoicePayoutsSummaryV2", verifyadmin, getInvoicePayoutsSummaryV2); // Invoice KPIs per range, unpaid/overdue totals, by payout frequency, all-time paid out
approutes.post("/getInvoicePayoutPartnersV2", verifyadmin, getInvoicePayoutPartnersV2); // Paginated payout queue per salon: unpaid/due/overdue, next payout, estimated payout
approutes.post("/getPartnerInvoiceDaysV2", verifyadmin, getPartnerInvoiceDaysV2); // One salon's invoice days with payout status
approutes.post("/setPartnerPayoutFrequencyV2", verifyadmin, setPartnerPayoutFrequencyV2); // Body: { store_ids, frequency: daily|weekly|monthly }
approutes.post("/payPartnerInvoicesV2", verifyadmin, payPartnerInvoicesV2); // Mark a salon's due invoice days paid, oldest first (markInvoicePayout per day)
approutes.post("/getMonthlyReportSummaryV2", verifyadmin, getMonthlyReportSummaryV2); // Month vs previous month totals: bookings, invoice value, payout, platform fee, GST, CAC, customers
approutes.post("/getMonthlyReportSalonsV2", verifyadmin, getMonthlyReportSalonsV2); // Paginated per-salon monthly report: search, city, sort
approutes.post("/getAnalyticsProfitabilityV2", verifyadmin, getAnalyticsProfitabilityV2); // Body: { from, to } - per-salon GMV, GloUp revenue, contribution, margin tier (+ previous window)
approutes.post("/getAnalyticsSwitchingV2", verifyadmin, getAnalyticsSwitchingV2); // Body: { from, to } - stayed / switched / no return, top switched-to, switching risk per salon
approutes.post("/getAnalyticsGravityV2", verifyadmin, getAnalyticsGravityV2); // Body: { from, to } - customers, repeat customers, retention per salon and overall
approutes.post("/getAnalyticsUninstalledV2", verifyadmin, getAnalyticsUninstalledV2); // Body: { from, to, include_users } - push-token-unregistered users, segments, contact list
approutes.post("/getUserAnalyticsOverviewV2", verifyadmin, getUserAnalyticsOverviewV2); // Body: { from, to, city, platform } - User Analytics V2 KPIs, funnel, activity, heatmaps, drop-offs
approutes.post("/getUserRetentionV2", verifyadmin, getUserRetentionV2); // Body: { mode: signup|first_booking, to, weeks } - weekly retention cohorts
approutes.post("/getDeepUserInsightsV2", verifyadmin, getDeepUserInsightsV2); // Body: { from, to, city, include_far_users } - booking distance, travel, heat map, reasons
approutes.post("/getServiceIntelligenceV2", verifyadmin, getServiceIntelligenceV2); // Body: { from, to, city, salon_type } - top services, categories, add-ons, prices, repeat
approutes.post("/getBookingIntelligenceV2", verifyadmin, getBookingIntelligenceV2); // Body: { from, to, city } - slot x weekday / period, peaks, day bands, trend
approutes.post("/getSalonHeatmapV2", verifyadmin, getSalonHeatmapV2); // Body: { from, to, city } - bookings / GMV / growth per salon area
approutes.post("/getSalonCategoryV2", verifyadmin, getSalonCategoryV2); // Body: { from, to, city, area } - men's / unisex / women's salon metrics
approutes.post("/getPartnerPickerV2", verifyadmin, getPartnerPickerV2); // Body: { search } - salons for the Partner Details picker
approutes.post("/getPartnerOverviewV2", verifyadmin, getPartnerOverviewV2); // Body: { store_id, from, to } - Partner Details V2 overview
approutes.post("/getUserSegmentsV2", verifyadmin, getUserSegmentsV2); // Body: { from, to } - segments, age, LTV, acquisition, booking behaviour
approutes.post("/getUserLiveFeedV2", verifyadmin, getUserLiveFeedV2); // Body: { limit } - latest sign-ups, bookings, reviews
approutes.post("/getBehaviorAnalyticsV2", verifyadmin, getBehaviorAnalyticsV2); // Body: { from, to, platform, include_list } - behaviour signals and opportunities
approutes.post("/getClickInteractionV2", verifyadmin, getClickInteractionV2); // Body: { from, to, platform, app_version } - screens, taps, journeys, repeated attempts
approutes.post("/getGrowthDashboardV2", verifyadmin, getGrowthDashboardV2); // Body: { date, from, to, include_list } - intent, empty slots, locations, 2nd booking, alerts
approutes.post("/sendBulkUserPushV2", verifyadmin, sendBulkUserPushV2); // Body: { user_ids: [], title, description, image } - push + in-app notification to many users
approutes.post("/resetalluserpaidbookingcounts", verifyadmin, resetAllUserPaidBookingCounts);
approutes.post("/downloadinvoicepdf/:partnerId", verifyadmin, downloadInvoicePDF);
approutes.post("/getinvoicepartnersmonthly", verifyadmin, getInvoicePartnersMonthly);
approutes.post("/getmonthlyinvoicedetails", verifyadmin, getMonthlyInvoiceDetailsForPartner);
approutes.post("/downloadmonthlyinvoicepdf/:partnerId", verifyadmin, downloadMonthlyInvoicePDF);
approutes.post("/refundbookings", verifyadmin, updaterefundBooking);
approutes.post("/razorpayrefund", verifyadmin, razorpayRefundBooking);
approutes.post("/walletrefund", verifyadmin, walletRefundBooking);
approutes.post("/checkrefundstatus", verifyadmin, checkRefundStatus);

approutes.post("/getCancelledOrders", verifyadmin, getCancelledOrders);
approutes.post("/getTopSaloon", verifyadmin, getTopPerformingSalon);
approutes.post("/getReports", verifyadmin, getFilterReport);
approutes.post("/getMonthlyReports", verifyadmin, getMonthlyReport); //Get Monthly Revenue & Appointments
approutes.post("/getMonthlyBookingsReport", verifyadmin, getMonthlyBookingsReport); // Get Monthly Booking Counts (optionally per salon via store_id)
approutes.post("/getBookingsByDateRange", verifyadmin, getBookingsByDateRange); // Get Bookings List for a Date Range (user, appointment, payment & partner details)
approutes.post("/getCurrentMonthBookingsCount", verifyadmin, getCurrentMonthBookingsCount); // Get Total Bookings Count for the Current Month (optionally per salon via store_id)
approutes.post("/getFilteredStores", verifyadmin, getFilteredStores); // Get Store By Category Filter
approutes.post("/getCategoryRevenue", verifyadmin, getCategoryRevenue); //Get Revenue By Category, Month, Year
approutes.post("/getStores", verifyadmin, getStoreBySearch); // Get Store by City Name
approutes.post("/getStoreByStatus", verifyadmin, getStoresByStatus);
approutes.post("/getSalons/:id", verifyadmin, getSalons);
approutes.post("/getRevenueCategory", verifyadmin, getRevenueCategory); //Get Total Revenue & Appointment Count
approutes.post("/getRevenueGrowth", verifyadmin, getRevenueCategoryGrowth); //Get Revenue % By Category
approutes.post("/updateMultipleSalon", verifyadmin, updateMultipleStore);
approutes.post("/advancedSearch", verifyadmin, getAdvancedSearch); //Get Store By Phone, Name, Email
approutes.post("/updateSalon", verifyadmin, upload.fields([{ name: 'images', maxCount: 4 }, { name: 'documents', maxCount: 1 }]), imageSizeMiddleware, updateSalon);
approutes.post("/getCustomers", verifyadmin, getCustomers); // Get Customer % of New and Old Customers
approutes.post("/getStoresByDate", verifyadmin, getRegisteredStore); //Get Store By Registration Date Filter
