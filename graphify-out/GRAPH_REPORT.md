# Graph Report - Gloup-Test-Backend  (2026-11-25)

## Corpus Check
- 190 files · ~332,458 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 14 file(s) not represented in the graph (top: (none) 6, .log 3, .rest 2)

## Summary
- 1702 nodes · 4316 edges · 125 communities (66 shown, 59 thin omitted)
- Extraction: 92% EXTRACTED · 8% INFERRED · 0% AMBIGUOUS · INFERRED: 353 edges (avg confidence: 0.85)
- Token cost: 210,990 input · 0 output

## Community Hubs (Navigation)
- Admin App Controller
- Partner App Controller
- User App Controller
- Admin DB Queries & Booking Enums
- OpenAPI Export & Monthly Invoice PDF
- Core Dependencies & Middleware
- GCS/S3 Storage & Apple/Google Auth
- Appointment Migrations (Jul-Oct)
- Response Formatter
- Partner Onboarding API Docs
- Cron Jobs & WhatsApp Notifications
- Redis Cache & Push Notifications
- Firebase FCM & AJV Validation
- Admin Settings & Review Migrations
- Partner Data Models
- App Usage Tracking
- Runtime Dependencies
- Partner Subscription & Holiday Migrations
- Booking Payment Flow Doc
- Presence & SSE
- Express App Bootstrap
- package.json Metadata
- UAT Deploy Workflow
- User Data Models
- Scale Readiness Review
- FCM Token & Booking Notifications
- Application Error Types
- Prod Deploy Workflow
- Razorpay Plan Sync
- User DB Queries & Pricing
- Booking Invoice PDF
- npm Scripts
- Admin Dashboard Date Ranges
- Admin Data Models
- Docker Compose App Service
- Store Holidays
- Partner Auth
- User Auth
- Docker Compose Env Vars
- Partner Subscription Billing
- Admin Auth
- Dev Dependencies & ESLint
- Admin Targeted Notifications Doc
- Discount & Pricing Migrations
- Marketing Uploads (Multer)
- Razorpay Webhooks
- Docker Compose Services
- Grafana Datasource
- Umzug Migration Runner
- DB Initialization
- Smart Links & Deep Links
- Docker Compose Redis
- Partner v2 Services API Doc
- Store Gender Filter
- Docker Compose DB
- Prometheus Config
- Refunds
- ApplicationResult (result.js)
- Docker Healthcheck
- Docker Compose Monitoring
- Idempotent Payment Finalization
- Swagger / OpenAPI Docs
- Mailer Connection
- Excel Parser
- App Config
- Pending Status Migration
- Glowup Logo
- ApplicationResult Class
- ApplicationResponse Class
- Date/Slot Formatters
- Paid Booking Count Migration
- Notification Loyalty Migration
- Refund Cancel Notify Migration
- Refunded-At Migration
- App Version Migration
- Refund Details Migration
- Repository Metadata
- Dep: ajv-formats
- Dep: app-store-server-api
- Dep: @apple/app-store-server-library
- Dep: apple-auth
- Dep: apple-signin-auth
- Dep: @aws-sdk/client-s3
- Dep: cors
- Dep: download
- Dep: ejs
- Dep: err-code
- Dep: express-prom-bundle
- Dep: express-rate-limit
- Dep: https
- Dep: iap_verifier
- Dep: jsonwebtoken
- Dep: jwk-to-pem
- Dep: logger
- Dep: moment
- Dep: multer-s3
- Dep: mysql
- Dep: mysql2
- Dep: node-apple-receipt-verify
- Dep: node-cache
- Dep: pm2
- Dep: prom-client
- Dep: puppeteer
- Dep: randomatic
- Dep: sharp
- Dep: shelljs
- Dep: umzug
- Dep: yarn
- Docker Entrypoint
- UAT Server Bootstrap
- Languages Schema
- Subscription Schema
- Invoice Signature
- Appointment Confirmation Email

## God Nodes (most connected - your core abstractions)
1. `tableExists()` - 121 edges
2. `addColumnIfMissing()` - 56 edges
3. `dropColumnIfExists()` - 56 edges
4. `Booking and Payment Flow Doc` - 28 edges
5. `dotenv` - 27 edges
6. `API Scale Readiness For 100,000 Users` - 23 edges
7. `requirejs` - 19 edges
8. `addIndexIfMissing()` - 19 edges
9. `uploadToGCS()` - 18 edges
10. `scripts` - 17 edges

## Surprising Connections (you probably didn't know these)
- `down()` --calls--> `tableExists()`  [EXTRACTED]
  migrations/20260731120000-store-holidays.js → src/core/database/migrationHelpers.js
- `down()` --calls--> `tableExists()`  [EXTRACTED]
  migrations/20260731130000-store-weekly-holidays.js → src/core/database/migrationHelpers.js
- `down()` --calls--> `tableExists()`  [EXTRACTED]
  migrations/20260806120000-invoice-payouts.js → src/core/database/migrationHelpers.js
- `down()` --calls--> `tableExists()`  [EXTRACTED]
  migrations/20260826120100-partner-manual-subscriptions.js → src/core/database/migrationHelpers.js
- `down()` --calls--> `tableExists()`  [EXTRACTED]
  migrations/20260902130000-category-discounts-table.js → src/core/database/migrationHelpers.js

## Import Cycles
- 2-file cycle: `src/core/database/Controller/AdminDbController.js -> src/core/utils/loggerDB.js -> src/core/database/Controller/AdminDbController.js`
- 2-file cycle: `src/Admin/controller/adminappcontroller.js -> src/Admin/middleware/adminappmiddleware.js -> src/Admin/controller/adminappcontroller.js`
- 2-file cycle: `src/Partner/controller/partnerappcontroller.js -> src/core/database/Controller/partnerDbController.js -> src/Partner/controller/partnerappcontroller.js`
- 2-file cycle: `src/Partner/controller/partnerauthcontroller.js -> src/Partner/middleware/partnerauthmiddleware.js -> src/Partner/controller/partnerauthcontroller.js`
- 2-file cycle: `src/User/controller/userappcontroller.js -> src/User/middleware/appmiddleware.js -> src/User/controller/userappcontroller.js`
- 2-file cycle: `src/User/controller/userauthcontroller.js -> src/User/middleware/authmiddleware.js -> src/User/controller/userauthcontroller.js`
- 2-file cycle: `src/Partner/routes/partnerapproutes.js -> src/User/routes/userapproutes.js -> src/Partner/routes/partnerapproutes.js`
- 3-file cycle: `src/User/controller/userappcontroller.js -> src/User/middleware/appmiddleware.js -> src/core/database/Controller/userDbController.js -> src/User/controller/userappcontroller.js`
- 3-file cycle: `src/User/controller/userauthcontroller.js -> src/User/middleware/authmiddleware.js -> src/core/database/Controller/userDbController.js -> src/User/controller/userauthcontroller.js`
- 3-file cycle: `src/core/database/Controller/AdminDbController.js -> src/core/database/Controller/partnerDbController.js -> src/core/utils/loggerDB.js -> src/core/database/Controller/AdminDbController.js`
- 3-file cycle: `src/Partner/controller/partnerappcontroller.js -> src/core/database/Controller/AdminDbController.js -> src/core/database/Controller/partnerDbController.js -> src/Partner/controller/partnerappcontroller.js`
- 3-file cycle: `src/Partner/controller/partnerappcontroller.js -> src/Partner/middleware/partnerappmiddleware.js -> src/core/database/Controller/partnerDbController.js -> src/Partner/controller/partnerappcontroller.js`
- 3-file cycle: `src/Admin/controller/adminappcontroller.js -> src/Admin/middleware/adminappmiddleware.js -> src/core/database/Controller/partnerDbController.js -> src/Admin/controller/adminappcontroller.js`
- 3-file cycle: `src/Admin/controller/adminappcontroller.js -> src/Admin/middleware/adminappmiddleware.js -> src/core/database/Controller/AdminDbController.js -> src/Admin/controller/adminappcontroller.js`
- 4-file cycle: `src/User/controller/userappcontroller.js -> src/User/middleware/appmiddleware.js -> src/core/utils/bookingNotifications.js -> src/core/database/Controller/userDbController.js -> src/User/controller/userappcontroller.js`
- 4-file cycle: `src/User/controller/userauthcontroller.js -> src/User/middleware/authmiddleware.js -> src/core/utils/fcmTokenService.js -> src/core/database/Controller/userDbController.js -> src/User/controller/userauthcontroller.js`
- 4-file cycle: `src/Admin/controller/adminappcontroller.js -> src/Admin/middleware/adminappmiddleware.js -> src/core/utils/fcmTokenService.js -> src/core/database/Controller/AdminDbController.js -> src/Admin/controller/adminappcontroller.js`
- 4-file cycle: `src/Admin/controller/adminappcontroller.js -> src/Admin/middleware/adminappmiddleware.js -> src/core/utils/fcmTokenService.js -> src/core/database/Controller/partnerDbController.js -> src/Admin/controller/adminappcontroller.js`
- 4-file cycle: `src/core/database/Controller/AdminDbController.js -> src/core/utils/syncRazorpayPlans.js -> src/core/database/Controller/partnerDbController.js -> src/core/utils/loggerDB.js -> src/core/database/Controller/AdminDbController.js`
- 4-file cycle: `src/Partner/controller/partnerappcontroller.js -> src/core/database/Controller/AdminDbController.js -> src/core/utils/syncRazorpayPlans.js -> src/core/database/Controller/partnerDbController.js -> src/Partner/controller/partnerappcontroller.js`

## Hyperedges (group relationships)
- **Razorpay Payment Finalization Flow** — docs_booking_payment_flow_createorder_v2, docs_booking_payment_flow_razorpay_order, docs_booking_payment_flow_paymentsuccess_v2, docs_booking_payment_flow_razorpay_webhook, docs_booking_payment_flow_shared_payment_finalization, docs_booking_payment_flow_appointments_table [EXTRACTED 1.00]
- **FCM Notification Delivery And Token Management** — docs_admin_targeted_notification_api_send_targeted_notification, docs_admin_targeted_notification_api_addnotification_broadcast, docs_admin_targeted_notification_api_fcm_invalid_token_pruning, docs_admin_targeted_notification_api_single_active_fcm_token, docs_admin_targeted_notification_api_user_device_id, docs_admin_targeted_notification_api_partner_device_id [EXTRACTED 1.00]
- **Horizontal Scale Infrastructure Prerequisites** — docs_api_scale_readiness_100k_users_redis_cache, docs_api_scale_readiness_100k_users_rate_limiting, docs_api_scale_readiness_100k_users_background_jobs, docs_api_scale_readiness_100k_users_migrations, docs_api_scale_readiness_100k_users_observability, docs_api_scale_readiness_100k_users_read_replicas [INFERRED 0.85]
- **Partner store onboarding and admin approval flow** — api_test_partner_v2_verifyotp, api_test_partner_v2_createstore, api_test_admin_getpartnerverification, api_test_user_searchsalons, api_test_store_visibility_gate [EXTRACTED 1.00]
- **Umzug migration pipeline** — migrations_readme_umzug, migrations_readme_sequelizemeta, scripts_migrate, migrations_readme_deploy_workflow, migrations_readme_addcolumnifmissing [EXTRACTED 1.00]

## Communities (125 total, 59 thin omitted)

### Community 0 - "Admin App Controller"
Cohesion: 0.05
Nodes (165): addbanner(), addCategoryDiscount(), addcoupons(), addnotification(), addpartnersubscription(), addpayouts(), addStoreHoliday, addsubscription() (+157 more)

### Community 1 - "Partner App Controller"
Cohesion: 0.04
Nodes (100): addcategory(), { Op, Sequelize }, partnerDbController, razorpay, deleteFromGCS(), GCSUpload, deleteIfExists, S3upload (+92 more)

### Community 2 - "User App Controller"
Cohesion: 0.05
Nodes (68): addfavourites(), addGuestDetails(), addreview(), addtocart(), addwallet(), cancelPendingOrderV2(), create_order_wallet(), createInternalOrder() (+60 more)

### Community 3 - "Admin DB Queries & Booking Enums"
Cohesion: 0.04
Nodes (41): ALLOWED_STATUS_TRANSITIONS, BOOKING_FREQUENCY_BUCKETS, BOOKING_LEVELS, BOOKING_PAYMENT_FILTERS, BOOKING_STATUSES, createDefaultTimeSlots(), DAY_BANDS, DAYS_TO_SECOND_BUCKETS (+33 more)

### Community 4 - "OpenAPI Export & Monthly Invoice PDF"
Cohesion: 0.06
Nodes (42): __dirname, outPath, spec, buildOpenApiSpec(), buildRequestBody(), pathToOpenApi(), SECURITY_SCHEMES, securityForRoute() (+34 more)

### Community 5 - "Core Dependencies & Middleware"
Cohesion: 0.10
Nodes (32): ajv, axios, bcrypt, crypto-js, dotenv, google-auth-library, path, requirejs (+24 more)

### Community 6 - "GCS/S3 Storage & Apple/Google Auth"
Cohesion: 0.06
Nodes (36): fs@^0.0.1-security, fs, client, cloneImages(), downloadFile(), exportDir, appleAuthentication, appleAuthentication1 (+28 more)

### Community 7 - "Appointment Migrations (Jul-Oct)"
Cohesion: 0.08
Nodes (32): down(), up(), down(), up(), down(), up(), down(), up() (+24 more)

### Community 8 - "Response Formatter"
Cohesion: 0.10
Nodes (42): buildDynamicServices(), buildOfferBadge(), buildSalonAddress(), calculateTimeAgo(), checkIfOpen(), formatAmenities(), formatAmenitiesV2(), formatCouponResponse() (+34 more)

### Community 9 - "Partner Onboarding API Docs"
Cohesion: 0.06
Nodes (34): POST /admin/app/getpartnerverification/:id, POST /admin/app/getverifypartner, Gloup Partner API Testing Scenarios, POST /partner/auth/logout, POST /partner/v2/createstore, POST /partner/v2/sendotp, POST /partner/v2/verifyotp, partnertoken (AES-encrypted JWT) (+26 more)

### Community 10 - "Cron Jobs & WhatsApp Notifications"
Cohesion: 0.13
Nodes (24): CronHelper, formatDisplayDate(), formatPayout(), sendInvoiceViaWhatsApp(), formatDisplayDate(), MAX_ATTEMPTS, monthlyReportBlockedReason(), runMonthlyPartnerReports() (+16 more)

### Community 11 - "Redis Cache & Push Notifications"
Cohesion: 0.13
Nodes (28): redis@^4.6.13, redis, Adminappmiddleware, razorpay, resolveStoreTypeFromServicesProvidedFor(), redisClient, dedupeTokenObjects(), deliverMulticastPush() (+20 more)

### Community 12 - "Firebase FCM & AJV Validation"
Cohesion: 0.09
Nodes (22): ajv, require, schemaFormats, birthDate, customTime, isNotEmpty, createHireStudent, otpLogin (+14 more)

### Community 13 - "Admin Settings & Review Migrations"
Cohesion: 0.11
Nodes (21): down(), up(), down(), up(), down(), up(), down(), up() (+13 more)

### Community 14 - "Partner Data Models"
Cohesion: 0.06
Nodes (30): Aminities, CategoryDiscounts, CategoryTable, Combinations, Combo, Enquiry, HireStudent, Languages (+22 more)

### Community 15 - "App Usage Tracking"
Cohesion: 0.11
Nodes (26): APP_EVENT_TYPES, APP_PLATFORMS, appEventRow(), cleanAppVersion(), clientMetaOf(), eventTime(), FEEDBACK_TYPES, recentScreens (+18 more)

### Community 16 - "Runtime Dependencies"
Cohesion: 0.08
Nodes (26): dependencies, ajv@^8.8.2, axios@^1.9.0, bcrypt@^6.0.0, crypto-js@^4.2.0, dotenv@^10.0.0, firebase-admin@^13.4.0, geo-tz@^8.1.6 (+18 more)

### Community 17 - "Partner Subscription & Holiday Migrations"
Cohesion: 0.13
Nodes (17): down(), up(), down(), up(), down(), up(), down(), up() (+9 more)

### Community 18 - "Booking Payment Flow Doc"
Cohesion: 0.15
Nodes (21): Admin Refund Paths (updaterefundrequest / refundbookings), Admin Booking Status Transitions (updateBookingStatus), appointment_items Table, appointments Table, Appointment Marked booked Before Payment, Coupon Usage Recording And Validation (UsedCoupons), POST /user/app/v2/create-razorpay-order, POST /user/app/v2/createorder (createOrderV2) (+13 more)

### Community 19 - "Presence & SSE"
Cohesion: 0.16
Nodes (22): bookingSSE(), countActivePartners(), countActiveUsers(), countZset(), dropMember(), getPresenceCounts(), initPresenceFanout(), isRedisReady() (+14 more)

### Community 20 - "Express App Bootstrap"
Cohesion: 0.12
Nodes (18): app, corsOptions, corsOrigins, __dirname, metricsMiddleware, express@^4.17.1, express, approutes (+10 more)

### Community 21 - "package.json Metadata"
Cohesion: 0.09
Nodes (22): author, bugs, url, compression@^1.7.5, @google-cloud/storage@^7.11.2, helmet@^4.6.0, xlsx@^0.18.5, zeptomail@^6.2.1 (+14 more)

### Community 22 - "UAT Deploy Workflow"
Cohesion: 0.09
Nodes (21): name, runs-on, steps, jobs, deploy, name, on, push (+13 more)

### Community 23 - "User Data Models"
Cohesion: 0.09
Nodes (21): AccountLogs, appointment_items, appointments, DiscountsUsed, Favourites, GuestDetails, NotificationLogs, OtpLogs (+13 more)

### Community 24 - "Scale Readiness Review"
Cohesion: 0.14
Nodes (10): Sensitive Console Logging, Cron Jobs Inside API Process (CronHelper.initCronJobs), API Scale Readiness For 100,000 Users, Missing Index Strategy / Recommended Indexes, Nearby Salon Location Query (bounding box + ST_Distance_Sphere), 5-second DB Pool Logging, Optimization Roadmap (5 Phases), Production Startup connection.sync() (+2 more)

### Community 25 - "FCM Token & Booking Notifications"
Cohesion: 0.22
Nodes (16): main(), TEST_EMAIL, addPartnerBookingLogIfNew(), addUserBookingLogIfNew(), sendBookingCancelledNotifications(), sendBookingConfirmedNotifications(), extractFcmTokens(), FCM_PRUNABLE_ERRORS (+8 more)

### Community 26 - "Application Error Types"
Cohesion: 0.16
Nodes (13): ApplicationError, AlreadyExists(), AuthenticationFailed(), CustomError(), FileLimit(), InternalError(), NotFound(), NotSaved() (+5 more)

### Community 27 - "Prod Deploy Workflow"
Cohesion: 0.11
Nodes (17): name, runs-on, steps, jobs, deploy, name, on, push (+9 more)

### Community 28 - "Razorpay Plan Sync"
Cohesion: 0.20
Nodes (10): razorpay, main(), SchemaError, ensurePlanSyncedToRazorpay(), linkRazorpayPlanIdToDb(), razorpay, resolveRazorpayPlanId(), syncPlanToRazorpay() (+2 more)

### Community 29 - "User DB Queries & Pricing"
Cohesion: 0.18
Nodes (12): sequelize, { Op, Sequelize }, SLOT_OCCUPANCY_SQL_ALIASED, getActiveCategoryDiscountsMap(), resolveDiscountedAmount(), BOOKING_LIVE_LOCATION_MAX_AGE_MS, bookingLocationSnapshot(), haversineKm() (+4 more)

### Community 30 - "Booking Invoice PDF"
Cohesion: 0.16
Nodes (17): amountToWords(), ASSETS_DIR, CHROME_TMP_ROOT, COMPANY, __dirname, escapeHtml(), fileToDataUri(), formatDate() (+9 more)

### Community 31 - "npm Scripts"
Cohesion: 0.12
Nodes (17): scripts, deploy, deploy:migrate, fcm:reset-test-tokens, infra:down, infra:up, lint, lint:fix (+9 more)

### Community 32 - "Admin Dashboard Date Ranges"
Cohesion: 0.18
Nodes (16): bookingListDateBasis(), dayString(), parseRenewalBookingLimit(), requireReviewIds(), requireUserId(), resolveAnalyticsWindow(), resolveInvoiceDate(), resolveInvoiceMonthRange() (+8 more)

### Community 33 - "Admin Data Models"
Cohesion: 0.12
Nodes (16): admin, Adminnotificationlogs, adminSession, AdminSettings, Banner, category, Coupons, ErrorLogs (+8 more)

### Community 34 - "Docker Compose App Service"
Cohesion: 0.12
Nodes (16): build, depends_on, dns, env_file, image, ports, restart, security_opt (+8 more)

### Community 35 - "Store Holidays"
Cohesion: 0.30
Nodes (12): assertDateOnly(), assertDateRange(), assertWeekday(), expandWeeklyDates(), findClosureReason(), mergeClosedDates(), normalizeReason(), normalizeWeekday() (+4 more)

### Community 36 - "Partner Auth"
Cohesion: 0.21
Nodes (14): appleLoginPartner(), deleteaccount(), emaillogin(), getdeviceId(), googleloginpartner(), logout(), otp_login(), otp_verify() (+6 more)

### Community 37 - "User Auth"
Cohesion: 0.19
Nodes (14): applelogin(), getdeviceId(), googlelogin(), logout(), OptionalUserAuthenticate(), otpLogin(), updateprofile(), UserAuthenticate() (+6 more)

### Community 38 - "Docker Compose Env Vars"
Cohesion: 0.13
Nodes (15): environment, CLIENT_ID, DB_HOST, DB_PASSWORD, DB_USERNAME, GCS_BASE_URL, GCS_BUCKET, GCS_PROJECT_ID (+7 more)

### Community 39 - "Partner Subscription Billing"
Cohesion: 0.30
Nodes (12): previousDay(), up(), accrueDue(), addOneMonth(), anchorDayOf(), cycleAfterPayout(), cycleFee(), dateOrNull() (+4 more)

### Community 40 - "Admin Auth"
Cohesion: 0.21
Nodes (13): changePassword(), forgotPassword(), login(), logout(), resetPassword(), sendAuthResult(), verifyadmin(), adminauthmiddleware (+5 more)

### Community 41 - "Dev Dependencies & ESLint"
Cohesion: 0.15
Nodes (13): devDependencies, eslint@^10.3.0, @eslint/js@^10.0.1, globals@^17.6.0, sequelize-cli@^6.3.0, @types/cors@^2.8.10, @types/express@^4.17.11, eslint (+5 more)

### Community 42 - "Admin Targeted Notifications Doc"
Cohesion: 0.27
Nodes (9): POST /admin/app/addnotification (Broadcast), adminauth Admin Token Header, Admin Targeted Notification API Doc, In-app Notification Log (always written), POST /partner/auth/deviceId, POST /admin/app/send-targeted-notification, POST /user/auth/deviceId, Booking Notifications (Order Confirmed / New Booking) (+1 more)

### Community 43 - "Discount & Pricing Migrations"
Cohesion: 0.24
Nodes (8): down(), up(), hasColumns(), SOURCES, up(), down(), up(), columnExists()

### Community 44 - "Marketing Uploads (Multer)"
Cohesion: 0.17
Nodes (8): multer@^1.4.5-lts.1, multer, EXCEL_MIME_TYPES, IMAGE_MIME_TYPES, marketingUpload, EXCEL_MIME_TYPES, marketingVideoUpload, VIDEO_MIME_TYPES

### Community 45 - "Razorpay Webhooks"
Cohesion: 0.29
Nodes (10): handlePaymentCaptured(), handlePaymentFailed(), handleSubscriptionActivated(), handleSubscriptionAuthenticated(), handleSubscriptionCancelled(), handleSubscriptionCharged(), handleSubscriptionCompleted(), handleSubscriptionHalted() (+2 more)

### Community 46 - "Docker Compose Services"
Cohesion: 0.18
Nodes (10): container_name, image, ports, restart, services, redis, volumes, db_data (+2 more)

### Community 47 - "Grafana Datasource"
Cohesion: 0.18
Nodes (10): apiVersion, datasources, access, basicAuth, editable, isDefault, name, orgId (+2 more)

### Community 48 - "Umzug Migration Runner"
Cohesion: 0.35
Nodes (9): GitHub deploy workflow (deploy.yml), [command = "up", arg], main(), createMigrator(), __dirname, migrationsGlob, migrationStatus(), runPendingMigrations() (+1 more)

### Community 49 - "DB Initialization"
Cohesion: 0.35
Nodes (9): chalk@^5.6.2, chalk, Configurations(), dbConnection(), dbSync(), modelAssociations(), spinner, processBlock() (+1 more)

### Community 50 - "Smart Links & Deep Links"
Cohesion: 0.20
Nodes (6): detectDevice(), PARTNER_ANDROID_SHA256, renderOrRedirectDownload(), router, smartLinkRouter, wellKnownDir

### Community 51 - "Docker Compose Redis"
Cohesion: 0.22
Nodes (9): env_file, environment, image, ports, restart, volumes, MYSQL_DATABASE, MYSQL_ROOT_PASSWORD (+1 more)

### Community 52 - "Partner v2 Services API Doc"
Cohesion: 0.44
Nodes (8): POST /partner/app/v2/addservices, Partner App v2 Services API Doc, Service Duration Conversion (1h/30m -> HH:MM:SS, default 00:30:00), partnertoken Partner Session Header (AES-encrypted JWT), GET /partner/app/v2/service-categories, service_for Gender Target (male/female/unisex), GET /partner/app/v2/services, PATCH /partner/app/v2/updateservices

### Community 53 - "Store Gender Filter"
Cohesion: 0.58
Nodes (8): femaleTypeMatch(), maleTypeMatch(), storeGenderCondition(), storeGenderWhereSql(), storeTypeColumn(), strictFemaleTypeMatch(), strictMaleTypeMatch(), strictUnisexMatch()

### Community 54 - "Docker Compose DB"
Cohesion: 0.25
Nodes (8): container_name, depends_on, environment, image, ports, restart, volumes, grafana

### Community 55 - "Prometheus Config"
Cohesion: 0.25
Nodes (7): global, scrape_interval, scrape_configs, job_name, scrape_interval, static_configs, targets

### Community 56 - "Refunds"
Cohesion: 0.29
Nodes (7): refund_requests, bookingPaidAmount(), closeRefundRequests(), isPaidBooking(), isWalletPaid(), openRefundRequests(), PAID_PAYMENT_STATUSES

### Community 58 - "Docker Healthcheck"
Cohesion: 0.48
Nodes (7): healthcheck, healthcheck, interval, retries, start_period, test, timeout

### Community 59 - "Docker Compose Monitoring"
Cohesion: 0.29
Nodes (7): command, container_name, image, ports, restart, volumes, prometheus

### Community 61 - "Swagger / OpenAPI Docs"
Cohesion: 0.48
Nodes (7): /api-docs Swagger UI, Auth Inference From Route Middleware, Swagger / OpenAPI Documentation Doc, Named Request Body Schemas (schemas.js / resolveRequestBody.js), /api-docs/openapi.json OpenAPI 3.0 Spec, Route Parsing (src/core/swagger/parseRoutes.js), SWAGGER_SERVER_URL env

### Community 62 - "Mailer Connection"
Cohesion: 0.33
Nodes (4): connection, mailerFunction, mailerHost, rootuser

### Community 63 - "Excel Parser"
Cohesion: 0.33
Nodes (6): buildUsersExcelBuffer(), formatDurationFromDecimal(), normalizeCategoryKey(), normalizeRow(), parseServicesFromExcel(), parseUsersFromExcel()

### Community 64 - "App Config"
Cohesion: 0.33
Nodes (5): defaultdata, development, mode, production, s3

### Community 65 - "Pending Status Migration"
Cohesion: 0.83
Nodes (3): down(), up(), getColumnType()

### Community 66 - "Glowup Logo"
Cohesion: 0.50
Nodes (4): Glowup Brand Identity, Glowup Wordmark Logo (Invoice), Invoice Header Branding, Monochrome Geometric Sans Wordmark Style

### Community 76 - "Repository Metadata"
Cohesion: 0.67
Nodes (3): repository, type, url

## Ambiguous Edges - Review These
- `Glowup Wordmark Logo (Invoice)` → `Invoice Header Branding`  [AMBIGUOUS]
  src/core/assests/invoice/logo.png · relation: conceptually_related_to

## Knowledge Gaps
- **34 isolated node(s):** `SWAGGER_SERVER_URL env`, `Unbounded Admin Queries (getallusers, getallpartner, getpayoutlogs...)`, `5-second DB Pool Logging`, `Nearby Salon Location Query (bounding box + ST_Distance_Sphere)`, `Sensitive Console Logging` (+29 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 459 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **59 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `tableExists()` connect `Admin Settings & Review Migrations` to `Paid Booking Count Migration`, `Notification Loyalty Migration`, `Appointment Migrations (Jul-Oct)`, `Refund Cancel Notify Migration`, `Partner Subscription Billing`, `Discount & Pricing Migrations`, `Refunded-At Migration`, `App Version Migration`, `Refund Details Migration`, `Partner Subscription & Holiday Migrations`?**
  _High betweenness centrality (0.074) - this node is a cross-community bridge._
- **What connects `SWAGGER_SERVER_URL env`, `Unbounded Admin Queries (getallusers, getallpartner, getpayoutlogs...)`, `5-second DB Pool Logging` to the rest of the system?**
  _34 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Admin App Controller` be split into smaller, more focused modules?**
  _Cohesion score 0.04998259658893143 - nodes in this community are weakly interconnected._
- **Why does `dotenv` connect `Core Dependencies & Middleware` to `App Config`, `Admin App Controller`, `Partner App Controller`, `User App Controller`, `Partner Auth`, `User Auth`, `GCS/S3 Storage & Apple/Google Auth`, `Admin Auth`, `Cron Jobs & WhatsApp Notifications`, `Redis Cache & Push Notifications`, `Razorpay Webhooks`, `Runtime Dependencies`, `Umzug Migration Runner`, `Express App Bootstrap`, `package.json Metadata`, `Application Error Types`, `Razorpay Plan Sync`?**
  _High betweenness centrality (0.063) - this node is a cross-community bridge._
- **Should `Partner App Controller` be split into smaller, more focused modules?**
  _Cohesion score 0.03976848394324122 - nodes in this community are weakly interconnected._
- **Why does `toIstDatePart()` connect `Admin Dashboard Date Ranges` to `Partner App Controller`, `Admin DB Queries & Booking Enums`, `Date/Slot Formatters`, `Partner Subscription Billing`?**
  _High betweenness centrality (0.058) - this node is a cross-community bridge._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `Glowup Wordmark Logo (Invoice)` and `Invoice Header Branding`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._