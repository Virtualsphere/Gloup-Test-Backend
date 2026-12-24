import require from "requirejs";
import * as Error from "../../errors/ErrorConstant.js";
import { connection, runRead } from "../connection.js";
import { cacheAside } from "../../utils/cache.js";
import { overlayFavourites } from "../../services/favouritesOverlay.js";
import * as Models from "../models/index.js";
import { deleteuser, gettransactions, validatecoupon } from "../../../User/controller/userappcontroller.js";
import { getdeviceId } from "../../../User/controller/userauthcontroller.js";
import redisClient from '../redisClient.js';
import {
  storeGenderCondition,
  storeGenderWhereSql,
} from "../../utils/storeGenderFilter.js";
import {
  assertDateOnly,
  assertDateRange,
  toDateOnly,
  mergeClosedDates,
  findClosureReason,
  weekdayName,
} from "../../utils/storeHolidays.js";
import { resolveDiscountedAmount, getActiveCategoryDiscountsMap } from "../../utils/servicePricing.js";
import { escapeLikePattern } from "../../utils/sqlAndCouponHelpers.js";
import { resolveClientPlatform } from "../../utils/appUsageTracker.js";
import { syncUserLoyaltyStatus } from "../../services/loyalty.js";
import { SLOT_OCCUPANCY_SQL, SLOT_OCCUPANCY_SQL_ALIASED } from "../../services/slotOccupancy.js";
import { expirePendingAppointments as expirePendingAppointmentsJob } from "../../services/appointmentExpiry.js";
import { bookingLocationSnapshot } from "../../utils/userLocation.js";
import { BANNER_ORDER, liveBannerWhere } from "../../utils/banners.js";

const { appointments, StoreServices, Stylist, Servicecategory, Store, Languages, StoreLanguages } = Models;
const { Op, Sequelize } = require("sequelize");
var randomize = require('randomatic');

// Slot is occupied when paid, or unpaid checkout is still within the 5-minute hold.
// Uses payment_status (not status='pending') so production DB enum needs no migration.
const formatDuration = (duration) => {
  if (!duration) return null;

  const [hours, minutes, seconds] = duration.split(":").map(Number);

  if (hours === 0) {
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")} min`;
  }

  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")} hrs`;
};


export class userDbController { }
userDbController.scope = "defaultScope";
userDbController.Models = Models;
userDbController.connection = connection;
userDbController.defaults = {};

userDbController.auth = {
  oAuthUserLogin: async (data) => {
    try {
      return await userDbController.Models.User.findOne({
        where: {
          email: data.email,
        },
        raw: true,
      });
    } catch (error) {
      console.log("🚀 ~ error:", error)
      throw Error.InternalError();
    }
  },

  checkPhoneExists: async (data) => {
    try {
      return await userDbController.Models.User.findOne({
        where: {
          phone: data.phone
        }
      })
    } catch (error) {
      return null;
      // throw Error.InternalError("cannot get user data")
    }
  },
  insertsession: async (encryptedToken, userId, deviceinfo) => {
    //console.log("🚀 ~ encryptedToken:", encryptedToken)
    //console.log("🚀 ~ userId:", userId)
    //console.log("🚀 ~ deviceinfo:", deviceinfo)
    try {
      return await userDbController.Models.UserSession.create({
        user_id: userId,
        token: encryptedToken,
        ipv4: deviceinfo.userAgent,
        user_agent: deviceinfo.userAgent ? String(deviceinfo.userAgent).slice(0, 512) : null,
        platform: resolveClientPlatform(null, deviceinfo.userAgent),
        status: 'active',
        created_at: new Date(),
        updated_at: new Date(),
      })
    } catch (error) {
      console.log("🚀 ~ error:", error)
      throw Error.InternalError("cannot insert session data")
    }
  },
  adduser: async (email, name, given_name, role) => {
    try {
      return await userDbController.Models.User.create({
        firstname: name || null,
        email: email || null,
        status: "active",
        invited_code: randomize('a', 1) + randomize('0', 6) + email.slice(-3),
      }, {
        returning: true
      })
    } catch (error) {
      console.log("🚀 ~ error:", error);
      throw Error.InternalError("cannot add user data")
    }
  },
  adduser1: async (email, name, given_name, role, apple_sub) => {
    try {
      return await userDbController.Models.User.create({
        firstname: name || null,
        email: email || null,
        status: "active",
        invited_code: randomize('a', 1) + randomize('0', 6) + email.slice(-3),
        apple_sub: apple_sub,
      }, {
        returning: true
      })
    } catch (error) {
      console.log("🚀 ~ error:", error);
      throw Error.InternalError("cannot add user data")
    }
  },
  checksession: async (userId) => {
    try {
      return await userDbController.Models.UserSession.findOne({
        where: {
          user_id: userId,
          status: "active"
        }
      })
    } catch (error) {
      throw Error.InternalError("cannot get user session data")
    }
  },
  checkuser: async (data) => {
    try {
      const res = await userDbController.Models.User.findOne({
        where: {
          email: data,
          status: {
            [Op.in]: ["active", "inactive"]
          }
        }
      })
      return res;
    } catch (error) {
      console.log("🚀 ~ error:", error)
      throw Error.InternalError("cannot get user data")
    }
  },
  checkUserByAppleSub: async (sub) => {
    try {
      // Query the User table using the new apple_sub column
      const user = await userDbController.Models.User.findOne({
        where: { apple_sub: sub },
      });
      return user ? user.toJSON() : null;
    } catch (error) {
      console.error("Error in checkUserByAppleSub:", error);
      throw error;
    }
  },
  updateUserAppleSub: async (userId, sub) => {
    try {
      await userDbController.Models.User.update(
        { apple_sub: sub },
        { where: { id: userId } }
      );
    } catch (error) {
      console.error("Error in updateUserAppleSub:", error);
      throw error;
    }
  },
  addDeviceId: async (deviceId, id) => {
    try {
      return await userDbController.Models.User.update({
        device_id: JSON.stringify(deviceId)
      }, {
        where: {
          id: id
        }
      })
    } catch (error) {
      throw Error.InternalError("cannot add device id");
    }
  },
  updateOTPExpiry: async (data) => {
    try {
      return await userDbController.Models.User.update(
        { otp: 0, optExpiration: 0, status: "active" },
        { where: { id: data.id } },
        { plain: true, returning: true }
      );
    } catch (error) {
      throw Error.InternalError();
    }
  },
  createSession: async (token, device, customerId) => {
    try {
      await redisClient.setEx(`session:${token}`, 30 * 24 * 60 * 60, customerId.toString()); // 30 days
      return await userDbController.Models.UserSession.create({
        user_id: customerId,
        token: token,
        ipv4: device.ip || device.ipv,
        user_agent: device.userAgent ? String(device.userAgent).slice(0, 512) : null,
        platform: resolveClientPlatform(null, device.userAgent),
        status: 'active',
        created_at: new Date(),
        updated_at: new Date(),
      });
    } catch (error) {
      throw Error.InternalError();
    }
  },
  createOTPExpiry: async (data) => {
    try {
      return await userDbController.Models.User.update({
        opt: 0, optExpiration: data.expiry
      }, {
        where: {
          id: data.id
        }
      })
    } catch (error) {
      throw Error.InternalError("cannot set expiry ")
    }
  },
  createOTPLog: async (data) => {
    try {
      return await userDbController.Models.OtpLogs.create({
        userId: data.id,
        userName: data.firstname,
        phone: data.phone,
        requestId: data.requestId,
        smsType: data.type,
        msgType: data.msgType,
        userType: "user",
        status: "active",
      });
    } catch (error) {
      console.log("🚀 ~ error:", error)
      throw Error.InternalError();
    }
  },
  createCustomer: async (body) => {
    try {
      return await userDbController.Models.User.create({
        phone: body.phone,
        status: "active",
        invited_code: randomize('a', 1) + randomize('0', 6) + body.phone.slice(-3),
      })
    } catch (error) {
      throw Error.InternalError("cannot create customer")
    }
  },
  findsession: async (token) => {
    try {
      const cachedUserId = await redisClient.get(`session:${token}`);
      if (cachedUserId) return { token: token, user_id: cachedUserId, status: 'active' };

      const dbSession = await userDbController.Models.UserSession.findOne({
        where: {
          token: token
        },
        raw: true
      });

      if (dbSession && dbSession.status === 'active') {
         await redisClient.setEx(`session:${token}`, 30 * 24 * 60 * 60, dbSession.user_id.toString());
      }
      return dbSession;
    } catch (error) {
      throw Error.InternalError();
    }
  },
  checkUserIdExists: async (data) => {
    //console.log("🚀 ~ data:", data)
    try {
      return await userDbController.Models.User.findOne({
        where: {
          id: data.id
        },
        raw: true
      })
    } catch (error) {
      //console.log("🚀 ~ error:", error)
      throw Error.InternalError();
    }
  },
  destroysession: async (token) => {
    try {
      await redisClient.del(`session:${token}`);
      return await userDbController.Models.UserSession.update({
        status: "expired"
      }, {
        where: {
          token: token
        },
        raw: true
      })
    } catch (error) {
      throw Error.InternalError();
    }
  },
  updateprofile: async (reqobj, pic, id) => {
    const user = await userDbController.Models.User.findOne({
      attributes: ["phone"],
      where: { id }
    });

    if (!user) throw Error.NotFound("User not found");
    if (user.phone) {
      if (reqobj.phone && String(reqobj.phone) !== String(user.phone)) {
        throw Error.BadRequest("Phone number cannot be updated again");
      }
    }
    const newPhone = user.phone ? user.phone : reqobj.phone;

    return await userDbController.Models.User.update({
      firstname: reqobj.firstname,
      lastname: reqobj.lastname,
      email: reqobj.email,
      phone: newPhone,
      profilePic: pic,
      gender: reqobj.gender,
      country: reqobj.country,
      date_of_birth: reqobj.date_of_birth,
      age: reqobj.age,
      city: reqobj.city || ''
    }, {
      where: { id }
    });
  },
  checkUserExists: async (data, id) => {
    try {
      return await userDbController.Models.User.findOne({
        where: {
          id: id
        }
      })
    } catch (error) {
      throw Error.InternalError("could not get user data")
    }
  },

  updateUserStatus: async (userId, status) => {
    try {
      // ✅ Update user status
      const res = await userDbController.Models.User.update(
        {
          status: status
        },
        {
          where: { id: userId },
        }
      );

      // ✅ Audit log
      await userDbController.Models.AccountLogs.create({
        user_id: userId,
        action: "ACCOUNT_REACTIVATED",
        date: new Date(),
        description: `User account reactivated to status: ${status}`,
      });

      return res; // [affectedRows]

    } catch (error) {
      console.error("updateUserStatus error:", error);
      throw Error.InternalError("could not update user status");
    }
  },

  getdeviceId: async (data, id) => {
    try {
      return await userDbController.Models.User.findOne({
        where: {
          id: id
        },
        attributes: ['device_id']
      })
    } catch (error) {
      throw Error.InternalError("could not get device id")
    }
  },
  updatedeviceId: async (data, id) => {
    try {
      return await userDbController.Models.User.update({
        device_id: JSON.stringify(data)
      }, {
        where: {
          id: id
        }
      })
    } catch (error) {
      throw Error.InternalError("could not update device id")
    }
  }
}

const NEXT_SLOT_JOIN_SQL = `
  LEFT JOIN (
      SELECT sl.store_id,
             TRIM(TIME_FORMAT(
               MIN(CASE
                 WHEN LOWER(sl.day) = LOWER(DAYNAME(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30')))
                  AND sl.\`from\` >= TIME(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'))
                  AND NOT EXISTS (
                    SELECT 1 FROM StoreWeeklyHolidays swh
                    WHERE swh.store_id = sl.store_id
                      AND swh.weekday = DAYOFWEEK(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30')) - 1
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM StoreHolidays sh
                    WHERE sh.store_id = sl.store_id
                      AND sh.holiday_date = DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'))
                  )
                 THEN sl.\`from\`
               END),
               '%l:%i %p'
             )) AS nextSlotToday,
             TRIM(TIME_FORMAT(
               MIN(CASE
                 WHEN LOWER(sl.day) = LOWER(DAYNAME(DATE_ADD(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'), INTERVAL 1 DAY)))
                  AND NOT EXISTS (
                    SELECT 1 FROM StoreWeeklyHolidays swh2
                    WHERE swh2.store_id = sl.store_id
                      AND swh2.weekday = DAYOFWEEK(DATE_ADD(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'), INTERVAL 1 DAY)) - 1
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM StoreHolidays sh2
                    WHERE sh2.store_id = sl.store_id
                      AND sh2.holiday_date = DATE(DATE_ADD(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'), INTERVAL 1 DAY))
                  )
                 THEN sl.\`from\`
               END),
               '%l:%i %p'
             )) AS nextSlotTomorrow
      FROM Slots sl
      WHERE sl.status = 'active'
      GROUP BY sl.store_id
  ) SL ON SL.store_id = S.id
`;

const HOME_CATEGORY_TO_SERVICE_IDS = {
  56: [5, 19, 27, 28],           // Haircut
  55: [6, 20, 21],               // Beard
  54: [7, 18, 22, 23, 25, 26, 30], // Facial
  53: [12, 13],                  // Nails
  52: [17, 29, 31],              // Massage
  51: [3, 14, 15],               // Makeup
  50: [4, 10],                   // Styling (Haircuts / Hair Spa are their own categories)
  49: [9, 24],                   // Threading
};

const CATEGORY_KEYWORD_MAP = [
  [/hair\s*cut|haircut/, [5, 19, 27, 28]],
  [/beard|shave|trim/, [6, 20, 21]],
  [/facial|clean|skin|detan|de-tan|bleach/, [7, 18, 22, 23, 25, 26, 30]],
  [/nail|manicure|pedicure/, [12, 13]],
  [/massage|spa/, [11, 17, 29, 31]],
  [/makeup|bridal/, [3, 14, 15]],
  [/styl|color|colour|keratin/, [4, 10]],
  [/thread|eyebrow|wax/, [8, 9, 24]],
];

async function resolveServiceCategoryIds(rawCategory) {
  const trimmed = rawCategory != null ? String(rawCategory).trim() : "";
  if (!trimmed || trimmed.toLowerCase() === "all") return [];
  const numId = Number(trimmed);
  const ids = new Set();
  if (Number.isFinite(numId) && numId > 0) {
    ids.add(numId);
    const mapped = HOME_CATEGORY_TO_SERVICE_IDS[numId];
    if (mapped) mapped.forEach((id) => ids.add(id));
  }

  let lookupName = trimmed.toLowerCase();
  if (Number.isFinite(numId) && numId > 0 && !HOME_CATEGORY_TO_SERVICE_IDS[numId]) {
    const [rows] = await connection.query(
      "SELECT name FROM category WHERE id = :id LIMIT 1",
      { replacements: { id: numId } }
    );
    if (rows?.[0]?.name) {
      lookupName = String(rows[0].name).toLowerCase();
    }
  }
  for (const [pattern, catIds] of CATEGORY_KEYWORD_MAP) {
    if (pattern.test(lookupName)) {
      catIds.forEach((id) => ids.add(id));
    }
  }
  return Array.from(ids);
}

const OPEN_NOW_EXISTS_SQL = `
  EXISTS (
    SELECT 1
    FROM Slots sl_o
    WHERE sl_o.store_id = S.id
      AND sl_o.status = 'active'
      AND LOWER(sl_o.day) = LOWER(DAYNAME(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30')))
      AND NOT EXISTS (
        SELECT 1 FROM StoreWeeklyHolidays swh_o
        WHERE swh_o.store_id = S.id
          AND swh_o.weekday = DAYOFWEEK(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30')) - 1
      )
      AND NOT EXISTS (
        SELECT 1 FROM StoreHolidays sh_o
        WHERE sh_o.store_id = S.id
          AND sh_o.holiday_date = DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'))
      )
    GROUP BY sl_o.store_id
    HAVING TIME(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30')) BETWEEN MIN(sl_o.\`from\`) AND MAX(sl_o.\`to\`)
  )
`;

async function resolveFilterServiceCategoryIds(serviceIds = []) {
  if (!Array.isArray(serviceIds) || serviceIds.length === 0) return [];
  const merged = new Set();
  for (const item of serviceIds) {
    const resolved = await resolveServiceCategoryIds(item);
    resolved.forEach((id) => merged.add(id));
  }
  return Array.from(merged);
}

function tokenizeSearchTerms(rawQuery) {
  const normalized = String(rawQuery || "")
    .replace(/\bsaloons?\b/gi, "salon")
    .trim();
  if (!normalized) return [];
  return normalized
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 4);
}

userDbController.app = {
  getprofile: async (id) => {
    try {
      return await userDbController.Models.User.findOne({ where: { id: id } })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  gettodayorders: async (date) => {
    try {
      let sql = `SELECT a.*,sl.from ,s.name ,u.* FROM appointments a JOIN Store s ON a.store_id = s.id JOIN Slots sl ON a.slot_id = sl.id JOIN User u ON a.user_id = u.id WHERE a.status = 'booked' AND DATE(a.booking_date) = :date`;

      return await connection.query(sql, { replacements: { date: date }, type: Sequelize.QueryTypes.SELECT });
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to get today's orders");
    }
  },
  addusage: async (data, id) => {
    try {
      return await userDbController.Models.DiscountsUsed.create({
        discount_id: data.coupon_id,
        user_id: id
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  addUsedCoupons: async (data, id) => {
    try {
      return await userDbController.Models.UsedCoupons.create({
        coupon_id: data,
        user_id: id
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getCouponUsageCount: async (data, id) => {
    try {
      return await userDbController.Models.UsedCoupons.count({
        where: {
          coupon_id: data.id,
          user_id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getCouponUsageCount1: async (data, id) => {
    try {
      return await userDbController.Models.UsedCoupons.count({
        where: {
          coupon_id: data.coupon_id,
          user_id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getreview: async (data, id) => {
    try {
      return await userDbController.Models.Reviews.findOne({
        where: {
          store_id: data.store_id,
          user_id: id,
          status: "active"
        },
        attributes: [
          'id',
          'rating',
          'review_description',
          'cretaed_at'
        ]
        //attributes: ['id', 'rating', 'review', 'createdAt']
      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to get review");
    }
  },
  getusagecount: async (data, id) => {
    try {
      return await userDbController.Models.DiscountsUsed.count({
        where: {
          discount_id: data.coupon_id,
          user_id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  updateaddress: async (id) => {
    try {
      return await userDbController.Models.PartnerAddress.update({
        radius: 3000
      }, {
        where: {
          status: "active",
          store_id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to update address");
    }
  },
  updatecompletion: async (id) => {
    try {
      return await userDbController.Models.Store.update({
        completion_status: "pending",
      }, {
        where: {
          id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to update completion percentage");
    }
  },
  updatecompletion_1: async (id) => {
    try {
      return await userDbController.Models.Store.update({
        completion_status: "completed",
      }, {
        where: {
          id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to update completion percentage");
    }
  },
  getcompletionpercentage: async (data) => {
    try {
      let sql = `SELECT COUNT(ad.id) AS count, 'address' AS type FROM PartnerAddress ad WHERE ad.store_id = :id AND ad.status = 'active' UNION ALL 
     SELECT COUNT(st.id) AS count, 'store' AS type FROM Store st WHERE st.id = :id AND st.status = 'active' UNION ALL
     SELECT COUNT(s.id) AS count, 'service' AS type FROM StoreServices s WHERE s.store_id = :id AND s.status = 'active' UNION ALL 
     SELECT COUNT(w.id) AS count, 'working_hours' AS type FROM WorkingHours w WHERE w.store_id = :id UNION ALL 
     SELECT COUNT(a.id) AS count, 'aminities' AS type FROM StoreAminities a WHERE a.store_id = :id  UNION ALL 
     SELECT COUNT(p.id) AS count, 'professional' AS type FROM Stylist p WHERE p.store_id = :id AND p.status = 'active'`;

      const result = await connection.query(sql, { replacements: { id: data }, type: Sequelize.QueryTypes.SELECT });
      return result;
    } catch (error) {
      //////console.log("🚀 ~ getcompletionpercentage: ~ error:", error)
      throw Error.SomethingWentWrong("Failed to get completion percentage");
    }
  },
  activatediscounts: async (date) => {
    try {
      return await userDbController.Models.Coupons.update({
        status: "active"
      }, {
        where: {
          start_date: {
            [Op.gt]: date
          },
          status: "active"
        },
        // returning: true
      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to activate expired coupons");
    }
  },
  deactivatesdiscounts: async (date) => {
    try {
      return await userDbController.Models.Coupons.update({
        status: "inactive"
      }, {
        where: {
          end_date: {
            [Op.gt]: date
          },
          status: "inactive"
        },
        // returning: true
      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to deactivate expired coupons");
    }
  },
  deactivatesubs: async (date) => {
    try {

      return await userDbController.Models.StoreSubscription.update({
        status: "inactive"
      }, {
        where: {
          end_date: {
            [Op.lt]: date
          },
          status: "active"
        },
      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to deactivate expired subscriptions");
    }
  },
  getactiveplans: async (date) => {
    try {
      return await userDbController.Models.StoreSubscription.findAll({
        where: {
          end_date: {
            [Op.lt]: date
          },
          status: "active"
        },

      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to deactivate expired subscriptions");
    }
  },
  validatecoupon: async (data, id) => {
    try {
      const code = String(data?.code || "").trim();
      if (!code) {
        throw Error.BadRequest("Coupon code is required");
      }
      const coupon = await userDbController.Models.Coupons.findOne({
        where: {
          code,
          status: "active",
        }
      });

      if (!coupon) {
        throw Error.BadRequest(`Invalid or inactive coupon code: ${code}`);
      }
      return coupon;
    } catch (error) {
      if (error?.status) throw error;
      throw Error.SomethingWentWrong();
    }
  },
  validatecouponwithid: async (data, id) => {
    try {
      const coupon = await userDbController.Models.Coupons.findOne({
        where: {
          id: data,
          status: "active",
        }
      });

      if (!coupon) {
        throw Error.BadRequest(`Invalid or inactive coupon id: ${data}`);
      }
      return coupon;
    } catch (error) {
      if (error?.status) throw error;
      throw Error.SomethingWentWrong();
    }
  },
  getminimumprice: async (id) => {
    try {
      let sql = `SELECT MIN(amount) as minimum_price FROM StoreServices WHERE store_id = :id AND status = 'active'`;
      const result = await connection.query(sql, { replacements: { id: id }, type: Sequelize.QueryTypes.SELECT });
      return result[0] || { minimum_price: 0 }; // Return an object with minimum_price key
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getdiscount: async (couponid) => {
    try {
      return await userDbController.Models.Coupons.findOne({
        where: {
          id: couponid,
          status: "active"
        },
        attributes: ['id', 'usage_limit', 'discount_type', 'discount_value', 'service_category_ids']
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getWelcomeCoupon: async (code) => {
    const now = new Date();
    const coupon = await userDbController.Models.Coupons.findOne({
      where: { code, status: "active" },
      raw: true,
    });
    if (!coupon) return null;
    if (coupon.start_date && new Date(coupon.start_date) > now) return null;
    if (coupon.end_date && new Date(coupon.end_date) < now) return null;
    return coupon;
  },
  getactivecoupons: async (id) => {
    try {
      return await userDbController.Models.Coupons.findAll({
        where: {
          status: "active",
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  /** Servicecategory ids of the given StoreServices ids (null when none are given). */
  getServiceCategoryIds: async (serviceIds) => {
    const ids = (Array.isArray(serviceIds) ? serviceIds : [])
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
    if (ids.length === 0) return null;
    const rows = await connection.query(
      "SELECT DISTINCT service_category FROM StoreServices WHERE id IN (:ids)",
      { replacements: { ids }, type: Sequelize.QueryTypes.SELECT }
    );
    return rows.map((r) => Number(r.service_category)).filter((n) => Number.isFinite(n));
  },
  /**
   * How many of a salon's active reviews talk about each topic (Figma review
   * buttons: "Hygiene · 212", "On time · 180"). Topics come from words in the
   * review text; only topics that are mentioned are returned, most-mentioned first.
   */
  getReviewTopicCounts: async (storeId) => {
    const TOPICS = [
      ["hygiene", "Hygiene", ["clean", "hygien", "sanit"]],
      ["on_time", "On time", ["punctual", "on time", "on-time", "zero waiting", "no wait", "quick"]],
      ["staff", "Staff", ["staff", "stylist", "team", "courteous", "polite", "welcoming", "friendly", "skilled"]],
      ["value", "Value", ["pricing", "price", "rupee", "worth", "value", "afford"]],
      ["ambience", "Ambience", ["ambiance", "ambience", "lounge", "music", "decor"]],
    ];
    const selects = TOPICS.map(([key, , words]) => {
      const cond = words.map((w) => `LOWER(review_description) LIKE '%${w}%'`).join(" OR ");
      return `SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END) AS ${key}`;
    }).join(", ");
    const [row] = await connection.query(
      `SELECT ${selects} FROM Reviews WHERE store_id = :storeId AND status = 'active' AND review_description IS NOT NULL`,
      { replacements: { storeId }, type: Sequelize.QueryTypes.SELECT }
    );
    return TOPICS
      .map(([key, label]) => ({ key, label, count: Number(row?.[key] || 0) }))
      .filter((t) => t.count > 0)
      .sort((a, b) => b.count - a.count);
  },
  getStoreCityById: async (storeId) => {
    if (!storeId) return null;
    try {
      const addr = await userDbController.Models.PartnerAddress.findOne({
        where: { store_id: storeId, status: "active" },
        attributes: ["city"],
        raw: true,
      });
      return addr?.city || null;
    } catch {
      return null;
    }
  },
  getappointmentbyid: async (id) => {
    try {
      return await userDbController.Models.appointments.findOne({
        where: {
          id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getallfavourites: async (id) => {
    try {
      return await userDbController.Models.Favourites.findAll({
        where: {
          status: "active",
          user_id: id
        },
        attributes: ['store_id']
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getuser: async (data, id) => {
    try {
      return await userDbController.Models.User.findOne({
        where: {
          id: id
        },
        attributes: ['id', 'firstname', 'lastname', 'email', 'phone', 'profilePic']
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  addwalletamount: async (store_id, amount) => {
    try {
      return await userDbController.Models.Store.increment(
        { wallet_remaining: amount }, {
        where:
          { id: store_id }
      }
      )
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getdeviceIdbypartner: async (id) => {
    try {
      return await userDbController.Models.Store.findOne({
        where: {
          id: id
        },
        attributes: ['deviceId']
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  topsaloons: async (data) => {
    try {
      // let sql = `
      // Select s.id as store_id , s.name , s.images , s.category_id,
      // sa.addressLine1, sa.addressLine2, sa.district, sa.city,
      // sa.zipcode, sa.latitude, sa.longitude,sa.location,
      // COUNT (a.id) as total_appointments FROM Store s JOIN PartnerAddress sa ON s.address_id = sa.id
      // LEFT JOIN appointments a ON s.id = a.store_id AND a.status = 'booked'
      // WHERE s.status = 'active' AND s.completion_status = 'completed' AND sa.status = 'active'
      // GROUP BY s.id ORDER BY total_appointments DESC LIMIT 10`;

      // const result = await connection.query(sql, { type: Sequelize.QueryTypes.SELECT });

      let sql = `Select s.id as store_id , s.name , s.images , s.category_id,sa.addressLine1, sa.addressLine2, sa.district, sa.city, sa.zipcode, sa.latitude, sa.longitude,sa.location,COUNT (a.id) as total_appointments,
      ST_Distance_Sphere(
        sa.location,
        ST_GeomFromText(CONCAT('POINT(', :user_lng, ' ', :user_lat, ')'))
      ) AS distance_m
      FROM Store s JOIN PartnerAddress sa ON s.address_id = sa.id LEFT JOIN appointments a ON s.id = a.store_id AND a.status = 'booked' WHERE s.status = 'active' AND s.completion_status = 'completed' AND sa.status = 'active' GROUP BY s.id ORDER BY total_appointments DESC LIMIT 10`;

      const replacements = {
        user_lat: data.latitude,
        user_lng: data.longitude
      };

      const result = await connection.query(sql, {
        replacements,
        type: Sequelize.QueryTypes.SELECT
      });
      return result
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getactivechairsubs: async (data, id) => {
    try {
      const res = await userDbController.Models.StoreSubscription.findOne({
        where: {
          store_id: data.store_id || data.saloon_id || data.id || id,
          status: "active",
          type: "chairs"
        }
      })
      return res;
    } catch (error) {
      console.error("Error in getactivechairsubs:", error);
      throw Error.SomethingWentWrong();
    }
  },
  getdeviceId: async (id) => {
    try {
      const res = await userDbController.Models.User.findOne({
        where: {
          id: id
        },
        attributes: ['device_id']
      })
      return res;
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getnearbylocation: async () => {
    try {

    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getnotification: async (id) => {
    //console.log("🚀 ~ getnotification: ~ id:", id)
    try {
      return await userDbController.Models.NotificationLogs.findAll({
        where: {
          user_id: id
        },
        order: [['date', 'DESC']]
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  // Live banners for one place (user by default; the website sends "web").
  // This used to return every active banner, partner-app ones included.
  getbanner: async (place) => {
    try {
      return await userDbController.Models.Banner.findAll({
        where: liveBannerWhere(place, "user", true),
        order: BANNER_ORDER,
      })
    } catch (error) {
      console.log("🚀 ~ error:", error)
      throw Error.SomethingWentWrong();
    }
  },
  getcombos: async (data) => {
    try {
      return await userDbController.Models.Combo.findAll({
        where: {
          store_id: data.id,
          status: "active"
        }
      })

    } catch (error) {
      throw Error.SomethingWentWrong();

    }
  },
  getstore: async (id) => {
    try {
      const res = await userDbController.Models.Store.findOne({
        where: {
          id: id
        }
      });
      return res;
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  addnotificationlogs: async (notify, userId, store) => {
    try {
      return await userDbController.Models.NotificationLogs.create({
        user_id: userId,
        title: notify.eventTitle,
        description: notify.eventDescription,
        image: store.images,
        status: "active",
        date: new Date()

      })
    } catch (error) {
      ////console.log("🚀 ~ addnotificationlogs: ~ error:", error)
      throw Error.SomethingWentWrong();

    }
  },
  addnotificationlogs_1: async (newdata) => {
    try {
      const sanitizedData = newdata.map(item => {
        // Convert image array to a string if it's an array
        let imageValue = item.image;
        // if (Array.isArray(imageValue)) {
        //   imageValue = imageValue[0]; 
        // }
        return {
          user_id: item.user_id,
          title: item.title,
          description: item.description,
          image: JSON.stringify(imageValue),
          status: item.status,
          date: item.date,
          notification_id: item.notification_id
        };
      });

      return await userDbController.Models.NotificationLogs.bulkCreate(sanitizedData);
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  addnotificationlogspartner: async (notify, userId, user, store) => {
    try {
      return await userDbController.Models.PartnerNotificationLogs.create({
        partner_id: store.id,
        title: notify.eventTitle,
        description: notify.eventDescription,
        image: user.profilePic,
        status: "active",
        date: new Date()

      })
    } catch (error) {
      throw Error.SomethingWentWrong();

    }
  },
  addnotificationlogspartner_1: async (newdata) => {
    try {
      // Ensure image field is a single string value for each item
      const sanitizedData = newdata.map(item => ({
        partner_id: item.partner_id,
        title: item.title,
        description: item.description,
        image: item.image,
        status: item.status,
        date: item.date
      }));

      return await userDbController.Models.PartnerNotificationLogs.bulkCreate(sanitizedData);
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getordredetails: async (id) => {
    try {
      const res = await userDbController.Models.appointments.findOne({
        where: {
          razorpay_id: id
        }
      });
      return res;
    } catch (error) {
      throw Error.InternalError()
    }
  },
  getnearbystores: async (latitude, longitude, minLat, maxLat, minLng, maxLng) => {
    try {
      const sql = `
         SELECT
          s.id AS store_id,
          s.name,
          s.images,
          s.category_id,
          s.store_type,

          p.id,
          p.addressLine1,
          p.addressLine2,
          p.district,
          p.city,
          p.zipcode,
          p.latitude,
          p.longitude,

          ST_Distance_Sphere(
            p.location,
            ST_GeomFromText(CONCAT('POINT(', :user_lng, ' ', :user_lat, ')'))
          ) AS distance_m,
          500000 AS allowed_m

        FROM Store s
        LEFT JOIN (
            SELECT *
            FROM PartnerAddress pa
            WHERE pa.id = (
                SELECT pa2.id
                FROM PartnerAddress pa2
                WHERE pa2.store_id = pa.store_id
                  AND pa2.status = 'active'
                ORDER BY pa2.id DESC
                LIMIT 1
            )
        ) p ON p.store_id = s.id

        WHERE
          p.location IS NOT NULL
          AND s.status = 'active'
          AND s.completion_status = 'completed'

          AND ST_X(p.location) BETWEEN :min_lng AND :max_lng
          AND ST_Y(p.location) BETWEEN :min_lat AND :max_lat

          AND ST_Distance_Sphere(
            p.location,
            ST_GeomFromText(CONCAT('POINT(', :user_lng, ' ', :user_lat, ')'))
          ) <= 500000

        ORDER BY distance_m ASC;
              `;

      const replacements = {
        user_lat: latitude,
        user_lng: longitude,
        min_lat: minLat,
        max_lat: maxLat,
        min_lng: minLng,
        max_lng: maxLng
      };

      const result = await connection.query(sql, {
        replacements,
        type: Sequelize.QueryTypes.SELECT
      });

      return result;
    } catch (error) {
      console.error(error);
      throw Error.SomethingWentWrong();
    }
  },
  //   getnearbystores: async (latitude, longitude, minLat, maxLat, minLng, maxLng) => {
  //   try {
  //     const sql = `
  //       SELECT
  //         s.id          AS store_id,
  //         s.name,
  //         s.images,
  //         s.category_id,
  //         s.store_type,
  //         p.addressLine1,
  //         p.addressLine2,
  //         p.district,
  //         p.city,
  //         p.zipcode,
  //         p.latitude,
  //         p.longitude
  //       FROM PartnerAddress AS p
  //       LEFT JOIN Store AS s
  //         ON p.store_id = s.id
  //       WHERE p.status = 'active'
  //         AND s.status = 'active' 
  //         AND s.completion_status = 'completed'
  //       ORDER BY
  //         s.id DESC
  //     `;

  //     const result = await connection.query(sql, {
  //       type: Sequelize.QueryTypes.SELECT
  //     });

  //     return result;
  //   } catch (error) {
  //     console.error(error);
  //     throw Error.SomethingWentWrong();
  //   }
  // },
  getmaxradius: async (id) => {
    try {
      return await userDbController.Models.PartnerAddress.max('radius', {
        where: {
          status: "active"
        }
      });
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getnearbystorebyserach: async (latitude, longitude, minLat, maxLat, minLng, maxLng, search) => {
    console.log("🚀 ~ search:", search)
    try {
      const sql = `
  SELECT
    s.id AS store_id,
    s.name,
    s.images,
    s.category_id,
    s.store_type,
    p.addressLine1,
    p.addressLine2,
    p.district,
    p.city,
    p.zipcode,
    p.latitude,
    p.longitude,
    ST_Distance_Sphere(
      p.location,
      ST_GeomFromText(CONCAT('POINT(', :user_lng, ' ', :user_lat, ')'))
    ) AS distance_m,
    COALESCE(500000, 500000) AS allowed_m
  FROM PartnerAddress AS p
  LEFT JOIN Store AS s
    ON p.store_id = s.id
  WHERE
    p.location IS NOT NULL AND p.status = 'active'
    AND s.status = 'active' AND s.completion_status = 'completed'
    AND s.name LIKE CONCAT('%', :search_term, '%') ESCAPE '!'
    AND ST_X(p.location) BETWEEN :min_lng AND :max_lng
    AND ST_Y(p.location) BETWEEN :min_lat AND :max_lat
    AND ST_Distance_Sphere(
          p.location,
          ST_GeomFromText(CONCAT('POINT(', :user_lng, ' ', :user_lat, ')'))
        ) <= COALESCE(500000, 500000)
  ORDER BY
    (s.id IS NOT NULL) DESC,
    distance_m ASC
`;

      const replacements = {
        user_lat: latitude,
        user_lng: longitude,
        min_lat: minLat,
        max_lat: maxLat,
        min_lng: minLng,
        max_lng: maxLng,
        search_term: escapeLikePattern(search)
      };

      const result = await connection.query(sql, {
        replacements,
        type: Sequelize.QueryTypes.SELECT
      });

      return result;
    } catch (error) {
      console.error(error);
      throw Error.SomethingWentWrong();
    }
  },
  getnearbystoreservice: async (latitude, longitude, minLat, maxLat, minLng, maxLng, service) => {
    try {
      const sql = `
  SELECT
    s.id AS store_id,
    s.name,
    s.images,
    s.category_id,
    s.store_type,
    p.addressLine1,
    p.addressLine2,
    p.district,
    p.city,
    p.zipcode,
    p.latitude,
    p.longitude,
    ss.service_name AS service_name,
    ST_Distance_Sphere(
      p.location,
      ST_GeomFromText(CONCAT('POINT(', :user_lng, ' ', :user_lat, ')'))
    ) AS distance_m,
    COALESCE(p.radius, 500000) AS allowed_m
  FROM PartnerAddress AS p
  JOIN StoreServices AS ss
  ON p.store_id = ss.store_id AND ss.status = 'active'
  LEFT JOIN Store AS s
    ON p.store_id = s.id
  WHERE
    p.location IS NOT NULL AND p.status = 'active'
    AND s.status = 'active' AND s.completion_status = 'completed'
    AND ss.service_name LIKE CONCAT('%', :service, '%') ESCAPE '!'
    AND ST_X(p.location) BETWEEN :min_lng AND :max_lng
    AND ST_Y(p.location) BETWEEN :min_lat AND :max_lat
    AND ST_Distance_Sphere(
          p.location,
          ST_GeomFromText(CONCAT('POINT(', :user_lng, ' ', :user_lat, ')'))
        ) <= COALESCE(p.radius, 500000)
  ORDER BY
    (s.id IS NOT NULL) DESC,
    distance_m ASC
`;

      const replacements = {
        user_lat: latitude,
        user_lng: longitude,
        min_lat: minLat,
        max_lat: maxLat,
        min_lng: minLng,
        max_lng: maxLng,
        service: escapeLikePattern(service)
      };

      const result = await connection.query(sql, {
        replacements,
        type: Sequelize.QueryTypes.SELECT
      });

      return result;
    } catch (error) {
      console.error(error);
      throw Error.SomethingWentWrong();
    }
  },
  getmaxradius: async (id) => {
    try {
      return await userDbController.Models.PartnerAddress.max('radius', {
        where: {
          status: "active"
        }
      });
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getallstores: async () => {
    try {

      let sql = `SELECT S.id as store_id,S.store_type, S.name, S.images, S.category_id, S.createdAt, a.addressline1 as addressLine1 , a.addressLine2, a.district, a.city, a.zipcode,a.latitude,a.longitude,c.name AS category_name
          FROM Store S
          JOIN PartnerAddress a ON S.address_id = a.id 
          JOIN category c ON S.category_id = c.id
    WHERE S.status = 'active' AND a.status = 'active' AND S.completion_status = 'completed'`;
      const result = await connection.query(sql, { type: Sequelize.QueryTypes.SELECT });
      return result;
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },

  getstorereviews: async (data) => {
    try {
      const sql = `
        SELECT r.id, r.rating, r.review_description, r.cretaed_at, r.updated_at,
               u.firstname, u.lastname, u.profilePic
        FROM Reviews r
        JOIN User u ON r.user_id = u.id
        WHERE r.store_id = :store_id AND r.status = 'active'
        ORDER BY r.cretaed_at DESC
      `;
      const results = await connection.query(sql, {
        replacements: { store_id: data.store_id ?? data.id },
        type: Sequelize.QueryTypes.SELECT,
      });
      return results;
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  addfavourites: async (store_id, id) => {
    try {
      return await userDbController.Models.Favourites.create({
        store_id: store_id,
        user_id: id,
        status: "active"
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getfavourites: async (storeId, userId) => {
    try {
      return await userDbController.Models.Favourites.findAll({
        where: {
          user_id: userId,
          store_id: storeId,
          status: "active"
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  getfavourites_1: async (userId) => {
    try {
      return await userDbController.Models.Favourites.findAll({
        where: {
          user_id: userId,
          status: "active"
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  getstores: async (id) => {
    try {
      let sql = `SELECT S.id as store_id , S.name ,S.images, S.category_id , a.addressline1, a.addressLine2, a.district, a.city, a.zipcode, a.latitude, a.longitude
FROM Store S JOIN PartnerAddress a ON S.address_id = a.id WHERE S.status = 'active' AND a.status = 'active' AND S.id = :id`;
      const result = await connection.query(sql, { replacements: { id: id }, type: Sequelize.QueryTypes.SELECT });

      return result
    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  deletefavourites: async (data, id) => {
    try {
      return await userDbController.Models.Favourites.update({
        status: "inactive",
      }, {
        where: {
          id: data.id
        }
      })
    } catch (error) {
      throw Error.InternalError();
    }
  },
  deletefavourites_1: async (store_id, user_id) => {
    try {
      return await userDbController.Models.Favourites.update({
        status: "inactive",
      }, {
        where: {
          store_id: store_id,
          user_id: user_id
        }
      })
    } catch (error) {
      throw Error.InternalError();
    }
  },
  getstorebyid: async (data) => {
    try {
      let sql = `SELECT S.name, S.images,S.store_type,S.description,S.store_type, w.from, w.to FROM Store S LEFT JOIN WorkingHours w ON S.id = w.store_id WHERE S.id = :id`;
      const result = await connection.query(sql, { replacements: { id: data.id }, type: Sequelize.QueryTypes.SELECT });
      return result;
    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  addreview: async (data, id) => {
    try {
      const numericRating = Math.min(5, Math.max(1, Math.round(Number(data.rating) || 1)));
      const rawDesc = typeof data.description === "string" ? data.description.trim() : "";
      const rawTags = Array.isArray(data.tags)
        ? data.tags.map((t) => String(t).trim()).filter(Boolean)
        : [];
      const tagSummary = rawTags.length > 0 ? rawTags.join(" · ") : "";
      const combinedDesc = rawDesc
        ? (tagSummary && !rawDesc.includes(tagSummary)
            ? `${tagSummary} — ${rawDesc}`
            : rawDesc)
        : tagSummary;

      return await userDbController.Models.Reviews.create({
        user_id: id,
        rating: numericRating,
        store_id: data.store_id,
        cretaed_at: new Date(),
        updated_at: new Date(),
        review_description: combinedDesc.slice(0, 255),
        status: "active"
      })
    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  gettransactions: async (data, id) => {
    try {
      return await userDbController.Models.user_transaction_logs.findAll({
        where: {
          user_id: id
        },
        order: [['date', 'DESC']]
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getservicecategory: async (data, id) => {
    try {
      return await userDbController.Models.Servicecategory.findAll()
    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  getaminities: async (data) => {
    try {
      // return await userDbController.Models.StoreAminities.findAll({
      //   where: {
      //     store_id: data.id
      //   }
      // }); 

      let sql = `SELECT a.id AS aminity_id , a.name AS aminity_name , a.icon AS icon FROM Aminities a JOIN  StoreAminities sa ON a.id = sa.aminities_id WHERE sa.store_id = :store_id `;
      const result = await connection.query(sql, { replacements: { store_id: data.id }, type: Sequelize.QueryTypes.SELECT });
      return result;
    } catch (error) {
      //////console.log("🚀 ~ getaminities: ~ error:", error)
      throw Error.SomethingWentWrong()
    }
  },
  getservices: async (data) => {
    try {
      return await userDbController.Models.StoreServices.findAll({
        where: {
          store_id: data.id,
          status: "active"
        }
      });
    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  getallprofessionals: async (data) => {
    try {
      return await userDbController.Models.Stylist.findAll({
        where: {
          store_id: data.id
        }
      });
    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  getallstoreratings: async (data) => {
    console.log("🚀 ~ data:", data)
    try {
      //  return await userDbController.Models.Reviews.findAll({
      //   where:{
      //     store_id:data.id
      //   }
      //  }) 
      let slq = `SELECT  r.rating, r.review_description, r.cretaed_at ,r.updated_at , u.firstname, u.lastname, u.profilePic FROM Reviews r JOIN User u ON r.user_id = u.id WHERE r.store_id = :store_id AND r.status = 'active'`;
      const result = await connection.query(slq, { replacements: { store_id: data.id }, type: Sequelize.QueryTypes.SELECT });
      return result;
    } catch (error) {
      console.log("🚀 ~ error:", error);
      return [];
      // throw Error.InternalError("could not get ratings")
    }
  },
  getpartneraddress: async (data) => {
    console.log("🚀 ~ data:", data)
    try {
      return await userDbController.Models.PartnerAddress.findOne({
        where: {
          store_id: data.id,
          status: "active"
        }
      })
    } catch (error) {
      console.log("🚀 ~ error:", error)
      throw Error.InternalError("could not get Address")
    }
  },
  getstoresnearstorses: async (long, lat, id) => {
    try {
      let sql = ` SELECT
          s.id          AS store_id,
          s.name,
          s.images,
          s.category_id,
          p.addressLine1 ,
          p.addressLine2,
          p.district,
          p.city,
          p.zipcode,
          p.latitude,
          p.longitude,
          ST_Distance_Sphere(
            p.location,
            ST_GeomFromText(CONCAT('POINT(', :long, ' ', :lat, ')'))
          ) AS distance_m
          FROM PartnerAddress  p
          JOIN Store s  
          ON p.store_id = s.id
           WHERE  ST_Distance_Sphere(
                p.location,
                ST_GeomFromText(CONCAT('POINT(', :long, ' ', :lat, ')'))
              ) <= COALESCE(3000)
        AND p.status = 'active' AND s.status = 'active' AND s.id != :store_id AND s.completion_status = 'completed'
  
        ORDER BY
          (s.id IS NOT NULL) DESC,
          distance_m ASC
          `

      const result = await connection.query(sql, { replacements: { long: long, lat: lat, store_id: id }, type: Sequelize.QueryTypes.SELECT });

      return result;
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getfreeslots: async (data, quantity) => {
    try {
      let sql = `SELECT s.id, s.from, s.to, COUNT(a.id) as total_count 
             FROM Slots s 
             LEFT JOIN appointments a ON a.slot_id = s.id 
             AND DATE(a.booking_date) = :date 
             AND a.store_id = :store_id 
             AND ${SLOT_OCCUPANCY_SQL_ALIASED}
             WHERE s.status = 'active' AND s.store_id = :store_id
             GROUP BY s.id, s.from, s.to
             HAVING COUNT(a.id) < :quantity`;
      const result = await connection.query(sql, { replacements: { date: data.date, store_id: data.store_id, quantity: quantity }, type: Sequelize.QueryTypes.SELECT });
      return result;
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getbookedslots: async (data, quantity) => {
    try {
      let sql = `SELECT s.id, s.from, s.to, COUNT(a.id) as total_count 
             FROM Slots s 
             LEFT JOIN appointments a ON a.slot_id = s.id 
             AND DATE(a.booking_date) = :date 
             AND a.store_id = :store_id 
             AND ${SLOT_OCCUPANCY_SQL_ALIASED}
             WHERE s.status = 'active' AND s.store_id = :store_id
             GROUP BY s.id, s.from, s.to
             HAVING COUNT(a.id) >= :quantity`;
      const result = await connection.query(sql, { replacements: { date: data.date, store_id: data.store_id, quantity: quantity }, type: Sequelize.QueryTypes.SELECT });
      return result;
    } catch (error) {
      console.log("🚀 ~ error:", error)
      throw Error.SomethingWentWrong();
    }
  },
  getSlotStatusData: async (store_id, date) => {
    try {
      const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      const dayName = days[new Date(date).getDay()];

      const sql = `
        SELECT 
          s.id, 
          s.from, 
          s.to, 
          COALESCE(sub.appointment_count, 0) AS appointment_count,
          CASE 
            WHEN b.id IS NOT NULL THEN 1 
            ELSE 0 
          END AS is_blocked
        FROM Slots s
        LEFT JOIN (
          SELECT slot_id, COUNT(id) AS appointment_count
          FROM appointments
          WHERE store_id = :store_id 
            AND DATE(booking_date) = :date 
            AND ${SLOT_OCCUPANCY_SQL}
          GROUP BY slot_id
        ) sub ON s.id = sub.slot_id
        LEFT JOIN SlotBlockedDates b ON s.id = b.slot_id AND b.blocked_date = :date
        WHERE s.store_id = :store_id 
          AND s.status = 'active'
          AND (s.day = :dayName OR s.day IS NULL)
        ORDER BY s.from ASC;
      `;
      return await connection.query(sql, {
        replacements: { store_id, date, dayName },
        type: Sequelize.QueryTypes.SELECT
      });
    } catch (error) {
      console.log("Error in getSlotStatusData:", error);
      throw Error.SomethingWentWrong();
    }
  },

  getStoreHolidayForDate: async (store_id, date) => {
    try {
      const holidayDate = assertDateOnly(date, "date");
      const [oneOff, weekly] = await Promise.all([
        userDbController.Models.StoreHolidays.findOne({
          where: { store_id, holiday_date: holidayDate },
          raw: true,
        }),
        userDbController.Models.StoreWeeklyHolidays.findAll({
          where: { store_id },
          raw: true,
        }),
      ]);
      const info = findClosureReason(oneOff, weekly, holidayDate);
      if (!info) return null;
      return {
        holiday_date: holidayDate,
        reason: info.reason,
        type: info.type,
        weekday: info.weekday ?? null,
        weekday_name: info.weekday_name ?? null,
      };
    } catch (error) {
      if (error.status) throw error;
      console.log("Error in getStoreHolidayForDate:", error);
      throw Error.SomethingWentWrong("Failed to fetch store holiday");
    }
  },

  listStoreHolidaysForRange: async (store_id, from, to) => {
    try {
      const fromD = from ? assertDateOnly(from, "from") : toDateOnly(new Date());
      const toD = to
        ? assertDateOnly(to, "to")
        : (() => {
            const d = new Date();
            d.setMonth(d.getMonth() + 2);
            return toDateOnly(d);
          })();
      assertDateRange(fromD, toD, { maxDays: 400 });

      const [oneOff, weekly] = await Promise.all([
        userDbController.Models.StoreHolidays.findAll({
          where: {
            store_id,
            holiday_date: { [Op.gte]: fromD, [Op.lte]: toD },
          },
          attributes: ["holiday_date", "reason"],
          order: [["holiday_date", "ASC"]],
          raw: true,
        }),
        userDbController.Models.StoreWeeklyHolidays.findAll({
          where: { store_id },
          attributes: ["weekday", "reason"],
          order: [["weekday", "ASC"]],
          raw: true,
        }),
      ]);

      const dates = mergeClosedDates(oneOff, weekly, fromD, toD);
      return {
        dates,
        holidays: oneOff.map((h) => ({
          date: String(h.holiday_date).slice(0, 10),
          reason: h.reason || null,
          type: "one_off",
        })),
        weekly: weekly.map((w) => ({
          weekday: w.weekday,
          weekday_name: weekdayName(w.weekday),
          reason: w.reason || null,
        })),
        from: fromD,
        to: toD,
      };
    } catch (error) {
      if (error.status) throw error;
      console.log("Error in listStoreHolidaysForRange:", error);
      throw Error.SomethingWentWrong("Failed to list store holidays");
    }
  },

  isSlotBlockedOnDate: async (store_id, slot_id, date) => {
    try {
      const blocked = await userDbController.Models.SlotBlockedDates.findOne({
        where: {
          store_id,
          slot_id,
          blocked_date: String(date).slice(0, 10),
        },
        raw: true,
      });
      return !!blocked;
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to check slot block");
    }
  },

  countOccupyingAppointmentsForSlot: async (store_id, slot_id, date, transaction) => {
    try {
      const rows = await connection.query(
        `SELECT COUNT(id) AS cnt
         FROM appointments
         WHERE store_id = :store_id
           AND slot_id = :slot_id
           AND DATE(booking_date) = :date
           AND ${SLOT_OCCUPANCY_SQL}`,
        {
          replacements: {
            store_id,
            slot_id,
            date: String(date).slice(0, 10),
          },
          type: Sequelize.QueryTypes.SELECT,
          transaction,
        }
      );
      return parseInt(rows?.[0]?.cnt || 0, 10);
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to check slot occupancy");
    }
  },
  gettotal: async (data, bookingCount = null) => {
    try {
      const row = await userDbController.Models.StoreServices.findOne({
        where: {
          id: data
        },
        attributes: ["amount", "discounted_amount", "tier_discounts", "service_category"]
      });
      if (!row) return row;
      const categoryDiscounts = await getActiveCategoryDiscountsMap();
      return {
        amount: row.amount,
        discounted_amount: resolveDiscountedAmount(row, bookingCount, categoryDiscounts.get(row.service_category)),
      };
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  gettotal_combo: async (data) => {
    try {
      return await userDbController.Models.Combo.findOne({
        where: {
          id: data
        },
        attributes: ["amount"]
      });
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  createorder: async (data, id, transaction, razorpay_id, is_combo, total, final_total) => {
    try {
      const location = await bookingLocationSnapshot(id, data.store_id);
      const appointment = await userDbController.Models.appointments.create({
        ...location,
        store_id: data.store_id,
        booking_date: data.booking_date,
        amount: final_total,
        created_at: new Date(),
        updated_at: new Date(),
        is_combo: is_combo,
        status: "booked",
        slot_id: data.slot_id,
        razorpay_id: data.razorpay_order_id || null,
        user_id: id,
        payment_status: "sucssess",
        is_wallet: data.is_wallet,
        discount_id: data?.coupon_id || null,
        discounted_amount: total,
        is_discounted: data?.is_discounted || false,
        gst: 5,
        // The legacy flow charges no platform fee (amount = subtotal + GST).
        platform_fee: 0

      }, { transaction: transaction });

      // This function always books the appointment as immediately paid
      // (payment_status: "sucssess" above), so it's always a real paid
      // booking for tier-discount counting purposes.
      await userDbController.Models.User.increment(
        "paid_booking_count",
        { by: 1, where: { id }, transaction }
      );
      await syncUserLoyaltyStatus(id, transaction);

      // Same paid-booking event also counts toward the partner's lifetime
      // total, used for the free-15-bookings subscription threshold.
      await userDbController.Models.Store.increment(
        "total_booking_count",
        { by: 1, where: { id: data.store_id }, transaction }
      );

      return appointment;
    } catch (error) {
      throw Error.InternalError();
    }
  },
  // list_amount / is_important snapshot the list price at booking time (CAC).
  addserviceitems: async (data, id, item, amount, appointment_id, transaction) => {
    try {
      const service = await userDbController.Models.StoreServices.findOne({
        where: { id: item },
        attributes: ["amount", "important"],
        transaction
      });
      return await userDbController.Models.appointment_items.create({
        appointment_id: appointment_id,
        service_id: item,
        service_amount: amount,
        list_amount: service ? service.amount : null,
        is_important: service ? !!service.important : null
      }, { transaction: transaction })
    } catch (error) {
      throw Error.InternalError()
    }
  },
  addcomboitems: async (data, id, item, amount, appointment_id, transaction) => {
    try {
      const combo = await userDbController.Models.Combo.findOne({
        where: { id: item },
        attributes: ["amount"],
        transaction
      });
      return await userDbController.Models.appointment_items.create({
        appointment_id: appointment_id,
        combo_id: item,
        service_amount: amount,
        list_amount: combo ? combo.amount : null
      }, { transaction: transaction })
    } catch (error) {
      throw Error.InternalError()
    }
  },
  getservicebyid: async (itemId) => {
    try {
      return await userDbController.Models.StoreServices.findOne({
        where: {
          id: itemId
        },
        attributes: ['id', 'service_name', 'amount', 'discounted_amount', 'duration', 'images']
      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to get service by ID");
    }
  },
  getcombobyid: async (itemId) => {
    try {
      return await userDbController.Models.Combo.findOne({
        where: {
          id: itemId
        },
        attributes: ['id', 'combo', 'amount', 'duration', 'images']
      })
    } catch (error) {
      throw Error.SomethingWentWrong("Failed to get combo by ID");
    }
  },
  updatewallet: async (data, id) => {
    try {
      return await userDbController.Models.User.update({
        wallet: parseInt(data)
      }, {
        where: {
          id: id
        }
      })


    } catch (error) {
      throw Error.InternalError()

    }
  },
  getallapoinments: async (data, id) => {
    try {
      let sql = `SELECT 
  a.id,
  a.booking_date,
  a.created_at,
  a.updated_at,
  a.amount AS total_amount,
  a.discounted_amount as discounted_amount,
  a.gst,
  a.platform_fee,
  a.is_wallet,
  a.wallet_used,
  a.is_discounted,
  c.code AS coupon_code,
  a.payment_id,
  a.refund_amount,
  a.refund_method,
  a.status AS appointment_status,
  s.from AS slot_from,
  s.to AS slot_to,
  s.id AS slot_id,
  st.id as store_id,
  st.name,
  st.phone AS store_phone,
  st.images,
  ad.addressLine1,
  ad.addressLine2,
  ad.district,
  ad.city,
  ad.zipcode,
  ad.latitude,
  ad.longitude,
  COALESCE(ROUND(AVG(r.rating), 2), 0) AS averagerating,
  COALESCE((SELECT r2.rating FROM Reviews r2 WHERE r2.store_id = st.id AND r2.user_id = :user_id AND r2.status = 'active' ORDER BY r2.id DESC LIMIT 1), 0) AS user_rating,
  (SELECT rr.status FROM refund_requests rr WHERE rr.appointment_id = a.id ORDER BY rr.id DESC LIMIT 1) AS refund_status,
  (SELECT rr.reason FROM refund_requests rr WHERE rr.appointment_id = a.id ORDER BY rr.id DESC LIMIT 1) AS cancel_reason,
  (SELECT rr.is_wallet FROM refund_requests rr WHERE rr.appointment_id = a.id ORDER BY rr.id DESC LIMIT 1) AS refund_to_wallet
  FROM appointments a
JOIN Slots s ON a.slot_id = s.id
JOIN Store st ON a.store_id = st.id
JOIN PartnerAddress ad ON st.address_id = ad.id
LEFT JOIN Coupons c ON a.discount_id = c.id
LEFT JOIN Reviews r ON st.id = r.store_id AND r.status = 'active'
WHERE a.user_id = :user_id
  AND ad.status = 'active'
  AND a.payment_status in ('sucssess','success')
GROUP BY a.id, a.booking_date, a.created_at, a.updated_at, a.amount, a.discounted_amount,
         a.gst, a.platform_fee, a.is_wallet, a.wallet_used, a.is_discounted, c.code,
         a.payment_id, a.refund_amount, a.refund_method,
         a.status, s.from, s.to, s.id, st.id, st.name, st.phone, st.images,
         ad.addressLine1, ad.addressLine2, ad.district, ad.city, ad.zipcode, ad.latitude, ad.longitude
ORDER BY a.booking_date DESC;`;

      const result = await connection.query(sql, { replacements: { user_id: id }, type: Sequelize.QueryTypes.SELECT });

      return result;
    } catch (error) {
      throw Error.InternalError("could not get appointments")
    }
  },
  getservicebyappoinment: async (id) => {
    try {
      let sql = `SELECT 
  ai.service_amount AS amount, 
  ai.list_amount AS list_amount,
  ai.service_id AS service_id,
  s.service_name AS service_name,
  s.duration AS service_duration,
  s.service_for AS service_for,
  ai.combo_id AS combo_id,
  c.combo AS combo_name,
  c.duration AS combo_duration,
  c.amount as combo_amount
FROM appointment_items ai
LEFT JOIN StoreServices s ON ai.service_id = s.id
LEFT JOIN Combo c ON ai.combo_id = c.id
WHERE ai.appointment_id = :id  ; `
      const result = await connection.query(sql, { replacements: { id: id }, type: Sequelize.QueryTypes.SELECT });
      return result;

    } catch (error) {
      throw Error.InternalError("could not get services by appointment")
    }
  },
  getallstoresbycategory: async (data) => {
    try {
      let sql = `
      SELECT 
  S.id AS store_id, 
  S.name, 
  S.store_type, 
  S.images, 
  S.category_id,
  S.createdAt, 
  A.addressLine1, 
  A.addressLine2, 
  A.district, 
  A.city, 
  A.zipcode, 
  A.latitude, 
  A.longitude
FROM Store S
JOIN PartnerAddress A ON S.address_id = A.id 
JOIN CategoryTable CT ON CT.store_id = S.id
WHERE S.status = 'active' 
  AND A.status = 'active'
  AND CT.category_id = :category_id
    `;

      const replacements = {
        category_id: data.category_id,
        latitude: data.latitude,
        longitude: data.longitude,
      };

      const result = await connection.query(sql, {
        replacements,
        type: Sequelize.QueryTypes.SELECT
      });

      return result;
    } catch (error) {
      console.log("🚀 ~ error:", error)
      throw Error.SomethingWentWrong();
    }
  },
  getallreview: async (data, id) => {
    try {
      let sql = `SELECT u.profilePic, r.rating, r.review_description, r.id as review_id,r.cretaed_at, r.updated_at, s.name AS store_name, s.images AS store_images , a.* FROM Reviews r
         JOIN Store s ON r.store_id = s.id
         JOIN PartnerAddress a ON s.address_id = a.id
         JOIN User u ON r.user_id = u.id
         WHERE r.user_id = :user_id AND r.status = 'active' AND a.status = 'active'`;


      const result = await connection.query(sql, { replacements: { user_id: id }, type: Sequelize.QueryTypes.SELECT });
      return result;
    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  addlogs: async (amount, id, type, description) => {
    try {
      return await userDbController.Models.user_transaction_logs.create({
        user_id: id,
        transaction_amount: amount,
        type: type,
        description: description,
        date: new Date(),
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },

  addwallet: async (data, id) => {
    try {
      return await userDbController.Models.User.increment({
        wallet: data.amount
      }, { where: { id: id } })

    } catch (error) {
      throw Error.SomethingWentWrong()

    }
  },
  addwallet_1: async (data, id) => {
    try {
      return await userDbController.Models.User.increment({
        wallet: data
      }, { where: { id: id } })

    } catch (error) {
      throw Error.SomethingWentWrong()

    }
  },
  getorder: async (data, id) => {
    try {
      return await userDbController.Models.appointments.findOne({
        where: {
          id: data.id,
          user_id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  cancelorder: async (data, id) => {
    try {
      return await userDbController.Models.appointments.update({
        status: "cancelled"
      }, {
        where: {
          id: data.id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  releasePendingAppointment: async ({ appointmentId, userId }) => {
    try {
      const appointment = await userDbController.Models.appointments.findOne({
        where: {
          id: appointmentId,
          user_id: userId,
        },
      });

      if (!appointment) {
        return null;
      }

      if (appointment.payment_status !== "pending") {
        return null;
      }

      const releasableStatuses = ["pending", "booked"];
      if (!releasableStatuses.includes(appointment.status)) {
        return null;
      }

      await userDbController.Models.appointments.update(
        {
          status: "cancelled",
          payment_status: "failed",
          updated_at: new Date(),
        },
        {
          where: {
            id: appointmentId,
            user_id: userId,
            payment_status: "pending",
          },
        }
      );

      if (appointment.is_discounted && appointment.discount_id) {
        await userDbController.Models.UsedCoupons.destroy({
          where: {
            coupon_id: appointment.discount_id,
            user_id: userId,
          },
        });
      }

      return appointment;
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  expirePendingAppointments: async () => {
    try {
      return await expirePendingAppointmentsJob();
    } catch (error) {
      console.error("expirePendingAppointments error:", error);
      throw Error.SomethingWentWrong();
    }
  },
  initiaterefund: async (get_order, data, id) => {
    try {
      const toWallet =
        data.refund_to === "wallet"
          ? true
          : data.refund_to === "original"
            ? false
            : Boolean(get_order.is_wallet);
      return await userDbController.Models.refund_requests.create({
        user_id: id,
        appointment_id: data.id,
        status: "pending",
        created_at: new Date(),
        reason: data.reason,
        is_wallet: toWallet,
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  deleteuser: async (data, id) => {
    try {
      return await userDbController.Models.User.update({
        status: "inactive"
      }, {
        where: {
          id: id
        }
      })
    } catch (error) {
    }
  },
  getallcategory: async (data) => {
    try {
      return await userDbController.Models.category.findAll({
        where: {
          status: "active"
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  getwalletamount: async (data, id) => {
    try {
      return await userDbController.Models.User.findOne({
        attributes: ['wallet'],
        where: {
          id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  updaterating: async (data, id) => {
    try {
      const reviewId = data.id ?? data.review_id;
      if (!reviewId) {
        throw Error.BadRequest("Review id is required");
      }
      return await userDbController.Models.Reviews.update({
        rating: data.rating,
        review_description: data.description,
        updated_at: new Date()
      }, {
        where: {
          id: reviewId,
          user_id: id,
          status: "active",
        }
      })
    } catch (error) {
      //////console.log("🚀 ~ updaterating: ~ error:", error)
      throw Error.SomethingWentWrong()
    }
  },
  deletereview: async (data, id) => {
    try {
      return await userDbController.Models.Reviews.update({
        status: "inactive"
      }, {
        where: {
          id: data.id
        }
      })

    } catch (error) {
      throw Error.SomethingWentWrong()
    }
  },
  getinvitecode: async (data, id) => {
    try {
      return await userDbController.Models.User.findOne({
        attributes: ['invited_code'],
        where: {
          id: id
        }
      });

    } catch (error) {
      throw Error.InternalError("could not get invite code");

    }
  },
  verifyinvitecode: async (data, id) => {
    try {
      return await userDbController.Models.User.findOne({
        where: {
          invited_code: data.invite_code,
          status: "active"
        }
      })
    } catch (error) {
      throw Error.InternalError("could not verify invite code")
    }
  },
  updatebooking: async (id, payment_id, razorpaysignature, userId = null, storeId = null) => {
    try {
      const [rowsAffected] = await userDbController.Models.appointments.update({
        payment_status: "success",
        status: "booked",
        payment_id: payment_id || null,
        razorpay_signature: razorpaysignature || null
      }, {
        where: {
          razorpay_id: id,
          payment_status: {
            [Op.notIn]: ["success", "sucssess"],
          },
        }
      })
      console.log(rowsAffected);

      // Only the caller that actually flipped the row (webhook vs. client
      // /paymentsucssess can race on the same order) counts it — the
      // WHERE guard above ensures rowsAffected is 1 for exactly one of them.
      if (rowsAffected > 0 && userId) {
        await userDbController.Models.User.increment(
          "paid_booking_count",
          { by: 1, where: { id: userId } }
        );
        await syncUserLoyaltyStatus(userId);
      }
      if (rowsAffected > 0 && storeId) {
        await userDbController.Models.Store.increment(
          "total_booking_count",
          { by: 1, where: { id: storeId } }
        );
      }

      return rowsAffected;
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },
  updatebookingdate: async (data, id) => {
    try {
      return await userDbController.Models.appointments.update({
        booking_date: data.booking_date,
        slot_id: data.slot_id
      }, {
        where: {
          id: data.id
        }
      })
    } catch (error) {
      ////console.log("🚀 ~ updatebookingdate: ~ error:", error)
      throw Error.SomethingWentWrong();
    }
  },
  getbooking: async (data, id) => {
    try {
      return await userDbController.Models.appointments.findOne({
        where: {
          id: data.id,
          user_id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }

  },
  getbooking_1: async (data, id) => {
    try {
      return await userDbController.Models.appointments.findOne({
        where: {
          razorpay_id: id,
          user_id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }

  },
  getbooking_2: async (data, id) => {
    try {
      return await userDbController.Models.appointments.findOne({
        where: {
          razorpay_id: data,
          user_id: id
        }
      })
    } catch (error) {
      throw Error.SomethingWentWrong();
    }
  },

  getReviewsV2: async ({ userId, offset, limit }) => {
    try {
      const sql = `
        SELECT 
          r.id,
          r.rating,
          r.review_description,
          r.cretaed_at,
          r.updated_at,
          s.id AS store_id,
          s.name AS store_name,
          s.images AS store_images,
          pa.addressLine1,
          pa.city,
          pa.zipcode
        FROM Reviews r
        INNER JOIN Store s ON r.store_id = s.id
        INNER JOIN PartnerAddress pa ON s.address_id = pa.id
        WHERE r.user_id = :userId 
          AND r.status = 'active'
        ORDER BY r.cretaed_at DESC
        LIMIT :limit OFFSET :offset
      `;

      const countSql = `
        SELECT COUNT(*) as total
        FROM Reviews
        WHERE user_id = :userId AND status = 'active'
      `;

      const [reviews, totalResult] = await Promise.all([
        connection.query(sql, {
          replacements: { userId, limit, offset },
          type: Sequelize.QueryTypes.SELECT
        }),
        connection.query(countSql, {
          replacements: { userId },
          type: Sequelize.QueryTypes.SELECT
        })
      ]);

      return {
        reviews,
        total: totalResult[0].total
      };
    } catch (error) {
      console.error("Error in getReviewsV2:", error);
      throw Error.InternalError("Failed to fetch reviews");
    }
  },

  getPendingReviews: async (userId) => {
    try {
      // Completed visits with no review yet. Client persists "Not Now" per appointment
      // so the home prompt does not repeat after dismiss.
      const sql = `
        SELECT a.store_id, a.id as appointment_id, a.booking_date,
               sl.from as slot_from, sl.to as slot_to,
               s.name as store_name, s.images as store_images
        FROM appointments a
        JOIN Store s ON a.store_id = s.id
        LEFT JOIN Slots sl ON a.slot_id = sl.id
        LEFT JOIN Reviews r ON r.store_id = a.store_id AND r.user_id = a.user_id AND r.status = 'active'
        WHERE a.user_id = :userId
          AND a.status = 'completed'
          AND r.id IS NULL
        ORDER BY COALESCE(a.updated_at, a.booking_date) DESC
        LIMIT 10
      `;
      const results = await connection.query(sql, {
        replacements: { userId },
        type: Sequelize.QueryTypes.SELECT,
      });

      const itemsByAppointment = new Map();
      if (results.length > 0) {
        const appointmentIds = results.map((row) => row.appointment_id);
        const itemsSql = `
          SELECT ai.appointment_id,
                 ai.service_id,
                 ai.service_amount AS amount,
                 COALESCE(ss.service_name, c.combo, 'Salon Service') AS service_name,
                 COALESCE(ss.duration, c.duration, '00:30:00') AS service_duration,
                 COALESCE(ss.service_for, 'unisex') AS service_for
          FROM appointment_items ai
          LEFT JOIN StoreServices ss ON ai.service_id = ss.id
          LEFT JOIN Combo c ON ai.combo_id = c.id
          WHERE ai.appointment_id IN (:appointmentIds)
          ORDER BY ai.id ASC
        `;
        const itemRows = await connection.query(itemsSql, {
          replacements: { appointmentIds },
          type: Sequelize.QueryTypes.SELECT,
        });
        for (const item of itemRows) {
          const list = itemsByAppointment.get(item.appointment_id) || [];
          list.push({
            service_id: item.service_id != null ? Number(item.service_id) : 0,
            service_name: item.service_name,
            amount: Number(item.amount ?? 0),
            service_duration: item.service_duration,
            service_for: item.service_for,
          });
          itemsByAppointment.set(item.appointment_id, list);
        }
      }

      return results.map((row) => {
        let storeImages = null;
        if (row.store_images) {
          if (Array.isArray(row.store_images)) {
            storeImages = row.store_images;
          } else {
            try {
              storeImages = JSON.parse(row.store_images);
            } catch {
              storeImages = null;
            }
          }
        }
        const items = itemsByAppointment.get(row.appointment_id) || [];
        return {
          store_id: Number(row.store_id),
          appointment_id: Number(row.appointment_id),
          booking_date: row.booking_date,
          slot_from: row.slot_from || null,
          slot_to: row.slot_to || null,
          store_name: row.store_name,
          store_images: storeImages,
          service_count: items.length,
          items,
        };
      });
    } catch (error) {
      console.error("Error in getPendingReviews:", error);
      throw Error.InternalError("Failed to fetch pending reviews");
    }
  },

  updateReviewV2: async ({ reviewId, userId, rating, description }) => {
    try {
      const [affectedRows] = await userDbController.Models.Reviews.update({
        rating: rating,
        review_description: description,
        updated_at: new Date()
      }, {
        where: {
          id: reviewId,
          user_id: userId,
          status: 'active'
        }
      });
      return affectedRows;
    } catch (error) {
      console.error("Error in updateReviewV2:", error);
      throw Error.InternalError("Failed to update review");
    }
  },

  deleteReviewV2: async ({ reviewId, userId }) => {
    try {
      const [affectedRows] = await userDbController.Models.Reviews.update({
        status: 'inactive',
        updated_at: new Date()
      }, {
        where: {
          id: reviewId,
          user_id: userId,
          status: 'active'

        }
      });
      return affectedRows;
    } catch (error) {
      console.error("Error in deleteReviewV2:", error);
      throw Error.InternalError("Failed to delete review");
    }
  },

  getNearbyStoresv2: async ({
    latitude,
    longitude,
    gender,
    radius = 10,
    user_id = null,
    limit = 10,
    page = 1,
    sort = 'distance',
    minRating = null,
    minPrice = null,
    maxPrice = null,
    hasOffers = false,
    openNow = false,
    premium = false,
    serviceIds = []
  }) => {
    const normServiceIds = Array.isArray(serviceIds)
      ? serviceIds.map((v) => String(v).trim()).filter(Boolean).sort()
      : [];
    const filterKey = `${sort}_${minRating ?? ''}_${minPrice ?? ''}_${maxPrice ?? ''}_${hasOffers ? 1 : 0}_${openNow ? 1 : 0}_${premium ? 1 : 0}_${normServiceIds.join('-')}`;
    const cacheKey = `nearby_v9_${parseFloat(latitude).toFixed(3)}_${parseFloat(longitude).toFixed(3)}_${gender||'all'}_${radius}_${limit}_${page}_${filterKey}`;

    // The cached value is shared by everyone near this spot: it holds no
    // per-user data. `isFavorite` is overlaid for the caller below.
    const shared = await cacheAside(cacheKey, 120, async () => {
      const offset = (page - 1) * limit;
      const earthRadiusKm = 6371;

      const lat = parseFloat(latitude);
      const lng = parseFloat(longitude);
      const radiusKm = parseFloat(radius);
      const radiusInMeters = radiusKm * 1000;

      // Latitude delta
      const latDelta = (radiusKm / earthRadiusKm) * (180 / Math.PI);

      // Longitude delta (adjusted by latitude)
      const lngDelta =
        (radiusKm / earthRadiusKm) *
        (180 / Math.PI) /
        Math.cos((lat * Math.PI) / 180);

      const minLat = lat - latDelta;
      const maxLat = lat + latDelta;
      const minLng = lng - lngDelta;
      const maxLng = lng + lngDelta;

      const replacements = {
        latitude: lat,
        longitude: lng,
        user_id,
        minLat,
        maxLat,
        minLng,
        maxLng,
        radiusInMeters,
        limit,
        offset
      };

      const genderCondition = storeGenderWhereSql("S.store_type", gender);

      // Optional filters (Figma 06 "Filters and sorting"). Each is a no-op when unset.
      let filterSql = "";
      if (minRating != null && !isNaN(Number(minRating))) {
        filterSql += " AND IFNULL(R.rating_avg, 0) >= :minRating";
        replacements.minRating = Number(minRating);
      }
      if (minPrice != null && !isNaN(Number(minPrice))) {
        filterSql += " AND SS.servicePrice >= :minPrice";
        replacements.minPrice = Number(minPrice);
      }
      if (maxPrice != null && !isNaN(Number(maxPrice))) {
        filterSql += " AND SS.servicePrice <= :maxPrice";
        replacements.maxPrice = Number(maxPrice);
      }
      if (hasOffers) {
        filterSql += " AND SS.hasOffer = 1";
      }
      if (openNow) {
        filterSql += ` AND ${OPEN_NOW_EXISTS_SQL}`;
      }
      if (premium) {
        filterSql += " AND S.is_premium = 1";
      }
      const filterCatIds = await resolveFilterServiceCategoryIds(normServiceIds);
      if (filterCatIds.length > 0) {
        filterSql += ` AND EXISTS (
          SELECT 1 FROM StoreServices ss_sf
          WHERE ss_sf.store_id = S.id
            AND ss_sf.status = 'active'
            AND ss_sf.service_category IN (:filterCatIds)
        )`;
        replacements.filterCatIds = filterCatIds;
      }
      const orderSql = {
        rating: "rating DESC, distance ASC",
        price_asc: "SS.servicePrice IS NULL, SS.servicePrice <= 0, SS.servicePrice ASC, distance ASC",
        price_desc: "SS.servicePrice IS NULL, SS.servicePrice <= 0, SS.servicePrice DESC, distance ASC",
        earliest_slot: "SL.nextSlotToday IS NULL, SL.nextSlotToday ASC, SL.nextSlotTomorrow IS NULL, SL.nextSlotTomorrow ASC, distance ASC",
        distance: "distance ASC",
      }[sort] || "distance ASC";

      const sql = `
  SELECT 
      S.id,
      S.name,
      S.images,
      S.logo,
      S.salon_image,
      S.is_premium,
      S.store_type,
      S.services_provided_for,

      PA.latitude,
      PA.longitude,

      ST_Distance_Sphere(
          PA.location,
          POINT(:longitude, :latitude)
      ) / 1000 AS distance,

      IFNULL(R.rating_avg, 0) AS rating,
      IFNULL(R.review_count, 0) AS reviewCount,

      SS.servicePrice,
      SS.serviceName,
      SS.categories,
      SS.servicesList,

      L.languageCodes,

      PA.addressLine1,
      PA.addressLine2,
      PA.district,
      PA.city,
      PA.area,
      PA.zipcode,

      SL.nextSlotToday,
      SL.nextSlotTomorrow,
      ${OPEN_NOW_EXISTS_SQL} AS isOpen,

      0 AS isFavorite

  FROM Store S

  JOIN PartnerAddress PA 
      ON PA.store_id = S.id
      AND PA.status = 'active'

  LEFT JOIN (
      SELECT store_id, AVG(rating) AS rating_avg, COUNT(id) AS review_count 
      FROM Reviews WHERE status = 'active' GROUP BY store_id
  ) R ON R.store_id = S.id

  LEFT JOIN (
      SELECT ss.store_id, 
             COALESCE(
               MIN(CASE WHEN ss.important = 1 THEN ss.discounted_amount END),
               MIN(ss.discounted_amount)
             ) AS servicePrice, 
             COALESCE(
               SUBSTRING_INDEX(
                 GROUP_CONCAT(
                   CASE WHEN ss.important = 1 THEN ss.service_name END
                   ORDER BY ss.discounted_amount ASC SEPARATOR '||'
                 ), '||', 1
               ),
               SUBSTRING_INDEX(
                 GROUP_CONCAT(
                   ss.service_name
                   ORDER BY ss.discounted_amount ASC SEPARATOR '||'
                 ), '||', 1
               )
             ) AS serviceName,
             GROUP_CONCAT(DISTINCT sc.name) AS categories,
             MAX(ss.amount > ss.discounted_amount) AS hasOffer,
             CONCAT(
               '[',
               GROUP_CONCAT(
                 JSON_OBJECT(
                   'name', ss.service_name,
                   'price', ss.amount,
                   'discountedPrice', ss.discounted_amount,
                   'fakePrice', ss.fake_price,
                   'important', ss.important,
                   'tierDiscounts', ss.tier_discounts,
                   'serviceCategory', ss.service_category
                 )
                 ORDER BY ss.important DESC, ss.priority DESC, ss.discounted_amount ASC
               ),
               ']'
             ) AS servicesList
      FROM StoreServices ss
      LEFT JOIN Servicecategory sc ON sc.id = ss.service_category
      WHERE ss.status = 'active'
      GROUP BY ss.store_id
  ) SS ON SS.store_id = S.id

  LEFT JOIN (
      SELECT sl.store_id, GROUP_CONCAT(DISTINCT l.code) AS languageCodes
      FROM StoreLanguages sl
      JOIN Languages l ON l.id = sl.language_id AND l.status = 'active'
      GROUP BY sl.store_id
  ) L ON L.store_id = S.id

  ${NEXT_SLOT_JOIN_SQL}

  WHERE 
      S.status = 'active'
      AND S.completion_status = 'completed'
      ${genderCondition}
      ${filterSql}

      -- 1️⃣ Bounding box filter (fast)
      AND PA.latitude BETWEEN :minLat AND :maxLat
      AND PA.longitude BETWEEN :minLng AND :maxLng

      -- 2️⃣ Exact geo filter (precise)
      AND ST_Distance_Sphere(
          PA.location,
          POINT(:longitude, :latitude)
      ) <= :radiusInMeters

      -- 3️⃣ One row per salon: a salon with several active addresses is listed once, at its
      --    nearest address (ties broken by the lowest address id).
      AND NOT EXISTS (
          SELECT 1 FROM PartnerAddress PA2
          WHERE PA2.store_id = PA.store_id
            AND PA2.status = 'active'
            AND PA2.id <> PA.id
            AND PA2.latitude BETWEEN :minLat AND :maxLat
            AND PA2.longitude BETWEEN :minLng AND :maxLng
            AND ST_Distance_Sphere(PA2.location, POINT(:longitude, :latitude)) <= :radiusInMeters
            AND (
                ST_Distance_Sphere(PA2.location, POINT(:longitude, :latitude))
                    < ST_Distance_Sphere(PA.location, POINT(:longitude, :latitude))
                OR (
                    ST_Distance_Sphere(PA2.location, POINT(:longitude, :latitude))
                        = ST_Distance_Sphere(PA.location, POINT(:longitude, :latitude))
                    AND PA2.id < PA.id
                )
            )
      )

  ORDER BY ${orderSql}

  LIMIT :limit OFFSET :offset
  `;

      const countSql = `
  SELECT COUNT(DISTINCT S.id) as total
  FROM Store S
  JOIN PartnerAddress PA ON PA.store_id = S.id AND PA.status = 'active'
  LEFT JOIN (
      SELECT store_id, AVG(rating) AS rating_avg FROM Reviews WHERE status = 'active' GROUP BY store_id
  ) R ON R.store_id = S.id
  LEFT JOIN (
      SELECT ss.store_id,
             COALESCE(
               MIN(CASE WHEN ss.important = 1 THEN ss.discounted_amount END),
               MIN(ss.discounted_amount)
             ) AS servicePrice,
             MAX(ss.amount > ss.discounted_amount) AS hasOffer
      FROM StoreServices ss
      WHERE ss.status = 'active'
      GROUP BY ss.store_id
  ) SS ON SS.store_id = S.id
  WHERE S.status = 'active'
  AND S.completion_status = 'completed'
  ${genderCondition}
  ${filterSql}
  AND PA.latitude BETWEEN :minLat AND :maxLat
  AND PA.longitude BETWEEN :minLng AND :maxLng
  AND ST_Distance_Sphere(PA.location, POINT(:longitude, :latitude)) <= :radiusInMeters
  `;

      const [stores, totalResult] = await Promise.all([
        runRead(sql, { replacements, type: Sequelize.QueryTypes.SELECT }),
        runRead(countSql, { replacements, type: Sequelize.QueryTypes.SELECT })
      ]);

      return { rawData: stores, totalRecords: totalResult[0]?.total || 0 };
    });

    return { ...shared, rawData: await overlayFavourites(shared.rawData, user_id) };
  },
  getAllSalons: async ({
    page = 1,
    limit = 10,
    gender,
    category,
    lat,
    lng,
    search,
    userId = null,
    sort = null,
    minRating = null,
    minPrice = null,
    maxPrice = null,
    hasOffers = false,
    maxDistance = null,
    openNow = false,
    serviceIds = []
  }) => {
    const normServiceIds = Array.isArray(serviceIds)
      ? serviceIds.map((v) => String(v).trim()).filter(Boolean).sort()
      : [];
    const filterKey = `${sort ?? ''}_${minRating ?? ''}_${minPrice ?? ''}_${maxPrice ?? ''}_${hasOffers ? 1 : 0}_${maxDistance ?? ''}_${openNow ? 1 : 0}_${normServiceIds.join('-')}`;
    const cacheKey = `salons_v17_${page}_${limit}_${gender||''}_${category||''}_${filterKey}_${lat ? parseFloat(lat).toFixed(3) : ''}_${lng ? parseFloat(lng).toFixed(3) : ''}`;

    // Shared cache without per-user data (see getNearbyStoresv2). Free-text
    // search keys are unbounded, so they bypass the cache instead of filling Redis.
    const shared = await cacheAside(cacheKey, 120, async () => {
      const offset = (page - 1) * limit;

      const replacements = { limit, offset, userId };

      const conditions = ["S.status = 'active'", "S.completion_status = 'completed'"];

      const genderCondition = storeGenderCondition("S.store_type", gender);
      if (genderCondition) {
        conditions.push(genderCondition);
      }

      // ✅ Search filter (supports salon name, area, city, service name, and "saloon" typo)
      const searchTokens = tokenizeSearchTerms(search);
      if (searchTokens.length > 0) {
        // Every word must be found, and the service words in the SAME service:
        // "hair spa" used to match a salon with a "Hair Piece" and, separately,
        // a "SPA MANICURE". A word may also be found in the salon name, area or city.
        const tokenCond = (tok, withService) => {
          const param = `searchTok_${tok}`;
          return `(
            S.name LIKE :${param} ESCAPE '!'
            OR PA.area LIKE :${param} ESCAPE '!'
            OR PA.city LIKE :${param} ESCAPE '!'
            ${withService ? `OR ssm.service_name LIKE :${param} ESCAPE '!'` : ""}
          )`;
        };
        searchTokens.forEach((tok, idx) => {
          replacements[`searchTok_${idx}`] = `%${escapeLikePattern(tok)}%`;
        });
        const idxs = searchTokens.map((_, idx) => idx);
        conditions.push(`(
          (${idxs.map((i) => tokenCond(i, false)).join(" AND ")})
          OR EXISTS (
            SELECT 1 FROM StoreServices ssm
            WHERE ssm.store_id = S.id AND ssm.status = 'active'
              AND ${idxs.map((i) => tokenCond(i, true)).join(" AND ")}
          )
        )`);
      }

      // ✅ Category filter ('all' means unfiltered; resolves home `category` IDs to `Servicecategory` IDs)
      const resolvedCatIds = await resolveServiceCategoryIds(category);
      if (resolvedCatIds.length > 0) {
        conditions.push(`EXISTS (
          SELECT 1 FROM StoreServices ss_filter 
          WHERE ss_filter.store_id = S.id 
            AND ss_filter.service_category IN (:categoryIds)
            AND ss_filter.status = 'active'
        )`);
        replacements.categoryIds = resolvedCatIds;
      }

      // ✅ ALWAYS JOIN address (important), deduplicating multi-branch stores
      let addressJoin = `
      LEFT JOIN PartnerAddress PA 
      ON PA.store_id = S.id AND PA.status = 'active'
    `;

      if (lat && lng) {
        conditions.push(`(
          PA.id IS NULL OR NOT EXISTS (
            SELECT 1 FROM PartnerAddress PA2
            WHERE PA2.store_id = PA.store_id
              AND PA2.status = 'active'
              AND PA2.id <> PA.id
              AND (
                ST_Distance_Sphere(PA2.location, POINT(:longitude, :latitude))
                  < ST_Distance_Sphere(PA.location, POINT(:longitude, :latitude))
                OR (
                  ST_Distance_Sphere(PA2.location, POINT(:longitude, :latitude))
                    = ST_Distance_Sphere(PA.location, POINT(:longitude, :latitude))
                  AND PA2.id < PA.id
                )
              )
          )
        )`);
      } else {
        conditions.push(`(
          PA.id IS NULL OR NOT EXISTS (
            SELECT 1 FROM PartnerAddress PA2
            WHERE PA2.store_id = PA.store_id
              AND PA2.status = 'active'
              AND PA2.id < PA.id
          )
        )`);
      }

      let distanceSelect = 'NULL AS distance';

      // ✅ GEO LOGIC (NO FILTER — ONLY SORTING)
      if (lat && lng) {
        replacements.latitude = lat;
        replacements.longitude = lng;

        distanceSelect = `
        ST_Distance_Sphere(
          PA.location,
          POINT(:longitude, :latitude)
        ) / 1000 AS distance
      `;
      }

      if (minRating != null && !isNaN(Number(minRating))) {
        conditions.push("IFNULL(R.rating_avg, 0) >= :minRating");
        replacements.minRating = Number(minRating);
      }
      if (minPrice != null && !isNaN(Number(minPrice))) {
        conditions.push("SS.servicePrice >= :minPrice");
        replacements.minPrice = Number(minPrice);
      }
      if (maxPrice != null && !isNaN(Number(maxPrice))) {
        conditions.push("SS.servicePrice <= :maxPrice");
        replacements.maxPrice = Number(maxPrice);
      }
      if (hasOffers) {
        conditions.push("SS.hasOffer = 1");
      }
      // Radius filter needs a reference point; ignored without lat/lng.
      if (maxDistance != null && !isNaN(Number(maxDistance)) && lat && lng) {
        conditions.push("ST_Distance_Sphere(PA.location, POINT(:longitude, :latitude)) / 1000 <= :maxDistance");
        replacements.maxDistance = Number(maxDistance);
      }
      if (openNow) {
        conditions.push(OPEN_NOW_EXISTS_SQL);
      }
      const filterCatIds = await resolveFilterServiceCategoryIds(normServiceIds);
      if (filterCatIds.length > 0) {
        conditions.push(`EXISTS (
          SELECT 1 FROM StoreServices ss_sf
          WHERE ss_sf.store_id = S.id
            AND ss_sf.status = 'active'
            AND ss_sf.service_category IN (:filterCatIds)
        )`);
        replacements.filterCatIds = filterCatIds;
      }
      const hasListFilters = conditions.some((c) => /R\.rating_avg|SS\.|Slots/.test(c));

      const whereClause = `WHERE ${conditions.join(" AND ")}`;
      const distanceOrder = lat && lng ? 'distance IS NULL, distance ASC' : 'S.id DESC';
      const orderSql = {
        rating: `rating DESC, ${distanceOrder}`,
        price_asc: `SS.servicePrice IS NULL, SS.servicePrice <= 0, SS.servicePrice ASC, ${distanceOrder}`,
        price_desc: `SS.servicePrice IS NULL, SS.servicePrice <= 0, SS.servicePrice DESC, ${distanceOrder}`,
        earliest_slot: `SL.nextSlotToday IS NULL, SL.nextSlotToday ASC, SL.nextSlotTomorrow IS NULL, SL.nextSlotTomorrow ASC, ${distanceOrder}`,
        distance: distanceOrder,
      }[sort] || distanceOrder;

      // A salon whose own name matches the search ("flash" -> Flash Salon) comes
      // first, whatever its distance; then the chosen order.
      let finalOrder = orderSql;
      if (searchTokens.length > 0 && (!sort || sort === "distance" || sort === "relevance")) {
        replacements.searchPhrase = `%${escapeLikePattern(searchTokens.join(" "))}%`;
        const allInName = searchTokens
          .map((_, idx) => `S.name LIKE :searchTok_${idx} ESCAPE '!'`)
          .join(" AND ");
        finalOrder = `CASE WHEN S.name LIKE :searchPhrase ESCAPE '!' THEN 0 WHEN (${allInName}) THEN 1 ELSE 2 END, ${orderSql}`;
      }

      const ratingJoin = `
    LEFT JOIN (
      SELECT store_id, AVG(rating) AS rating_avg, COUNT(id) AS review_count 
      FROM Reviews WHERE status = 'active' GROUP BY store_id
    ) R ON R.store_id = S.id
    `;
      const searchServiceCond = searchTokens.length > 0
        ? `(${searchTokens.map((_, idx) => `ss.service_name LIKE :searchTok_${idx} ESCAPE '!'`).join(" AND ")})`
        : "";
      const categoryServiceCond = resolvedCatIds.length > 0
        ? "ss.service_category IN (:categoryIds)"
        : "";
      const activeMatchCond = searchServiceCond && categoryServiceCond
        ? `(${searchServiceCond} AND ${categoryServiceCond})`
        : (searchServiceCond || categoryServiceCond);
      const matchedExpr = activeMatchCond ? `CASE WHEN ${activeMatchCond} THEN 1 ELSE 0 END` : "0";
      const matchedNameExpr = activeMatchCond
        ? `SUBSTRING_INDEX(GROUP_CONCAT(CASE WHEN ${activeMatchCond} THEN ss.service_name END ORDER BY ss.discounted_amount ASC SEPARATOR '||'), '||', 1),`
        : "";
      const matchedPriceExpr = activeMatchCond
        ? `MIN(CASE WHEN ${activeMatchCond} THEN ss.discounted_amount END),`
        : "";
      const servicesOrder = activeMatchCond
        ? `${matchedExpr} DESC, ss.discounted_amount ASC, ss.important DESC, ss.priority DESC`
        : `ss.important DESC, ss.priority DESC, ss.discounted_amount ASC`;

      const servicesJoin = `
    LEFT JOIN (
      SELECT ss.store_id, 
             COALESCE(
               ${matchedPriceExpr}
               MIN(CASE WHEN ss.important = 1 THEN ss.discounted_amount END),
               MIN(ss.discounted_amount)
             ) AS servicePrice, 
             COALESCE(
               ${matchedNameExpr}
               SUBSTRING_INDEX(
                 GROUP_CONCAT(
                   CASE WHEN ss.important = 1 THEN ss.service_name END
                   ORDER BY ss.discounted_amount ASC SEPARATOR '||'
                 ), '||', 1
               ),
               SUBSTRING_INDEX(
                 GROUP_CONCAT(
                   ss.service_name
                   ORDER BY ss.discounted_amount ASC SEPARATOR '||'
                 ), '||', 1
               )
             ) AS serviceName,
             GROUP_CONCAT(DISTINCT sc.name) AS categories,
             CONCAT(
               '[',
               GROUP_CONCAT(
                 JSON_OBJECT(
                   'id', ss.id,
                   'name', ss.service_name,
                   'price', ss.amount,
                   'discountedPrice', ss.discounted_amount,
                   'fakePrice', ss.fake_price,
                   'duration', ss.duration,
                   'serviceFor', ss.service_for,
                   'important', ss.important,
                   'matched', ${matchedExpr},
                   'tierDiscounts', ss.tier_discounts,
                   'serviceCategory', ss.service_category,
                   'categoryName', sc.name,
                   'categoryImage', CASE
                     WHEN COALESCE(NULLIF(ss.image, ''), sc.imageKey) LIKE 'http%' THEN COALESCE(NULLIF(ss.image, ''), sc.imageKey)
                     WHEN COALESCE(NULLIF(ss.image, ''), sc.imageKey) IS NOT NULL AND COALESCE(NULLIF(ss.image, ''), sc.imageKey) != '' THEN CONCAT('https://storage.googleapis.com/gloup-images/', TRIM(LEADING '/' FROM COALESCE(NULLIF(ss.image, ''), sc.imageKey)))
                     ELSE NULL
                   END
                 )
                 ORDER BY ${servicesOrder}
               ),
               ']'
             ) AS servicesList,
             MAX(ss.amount > ss.discounted_amount) AS hasOffer
      FROM StoreServices ss
      LEFT JOIN Servicecategory sc ON sc.id = ss.service_category
      WHERE ss.status = 'active'
      GROUP BY ss.store_id
    ) SS ON SS.store_id = S.id
    `;

      const sql = `
    SELECT 
      S.id,
      S.name,
      S.images,
      S.logo,
      S.salon_image,
      S.is_premium,
      S.store_type,
      S.services_provided_for,

      IFNULL(R.rating_avg, 0) AS rating,
      IFNULL(R.review_count, 0) AS reviewCount,

      SS.servicePrice,
      SS.serviceName,
      SS.categories,
      SS.servicesList,

      L.languageCodes,

      SL.nextSlotToday,
      SL.nextSlotTomorrow,
      ${OPEN_NOW_EXISTS_SQL} AS isOpen,

      0 AS isFavorite,

      PA.latitude,
      PA.longitude,
      PA.addressLine1,
      PA.city,
      PA.area,

      ${distanceSelect}

    FROM Store S

    ${addressJoin}

    ${ratingJoin}

    ${servicesJoin}

    LEFT JOIN (
      SELECT sl.store_id, GROUP_CONCAT(DISTINCT l.code) AS languageCodes
      FROM StoreLanguages sl
      JOIN Languages l ON l.id = sl.language_id AND l.status = 'active'
      GROUP BY sl.store_id
    ) L ON L.store_id = S.id

    ${NEXT_SLOT_JOIN_SQL}

    ${whereClause}

    ORDER BY ${finalOrder}

    LIMIT :limit OFFSET :offset
    `;

      const countQuery = `
    SELECT COUNT(DISTINCT S.id) AS total
    FROM Store S

    ${addressJoin}

    ${hasListFilters ? ratingJoin + servicesJoin : ''}

    ${whereClause}
    `;

      const [stores, totalResult] = await Promise.all([
        runRead(sql, {
          replacements,
          type: Sequelize.QueryTypes.SELECT
        }),
        runRead(countQuery, {
          replacements,
          type: Sequelize.QueryTypes.SELECT
        })
      ]);

      return { rawData: stores, totalRecords: totalResult[0].total };
    }, { bypass: Boolean(search) });

    return { ...shared, rawData: await overlayFavourites(shared.rawData, userId) };
  },
  // getTopSalons: async ({ limit, page, gender, userId, lat, lng }) => {
  //   const offset = (page - 1) * limit;

  //   let genderCondition = "";
  //   const replacements = { limit, offset, userId };

  //   if (gender) {
  //     if (gender === 'male') {
  //       genderCondition = "AND LOWER(S.store_type) = 'male'";
  //     } else if (gender === 'female') {
  //       genderCondition = "AND LOWER(S.store_type) = 'female'";
  //     } else if (gender === 'unisex') {
  //       genderCondition = "AND LOWER(S.store_type) IN ('male', 'female', 'unisex')";
  //     }
  //   }

  //   // Add lat/lng to replacements for distance calculation
  //   let distanceSelect = 'NULL AS distance';
  //   let addressFields = '';
  //   let addressJoin = '';

  //   if (lat && lng) {
  //     replacements.latitude = parseFloat(lat);
  //     replacements.longitude = parseFloat(lng);

  //     distanceSelect = `ST_Distance_Sphere(
  //       PA.location,
  //       POINT(:longitude, :latitude)
  //     ) / 1000 AS distance`;

  //     addressFields = `
  //       PA.latitude,
  //       PA.longitude,
  //       PA.addressLine1,
  //       PA.area,
  //       PA.city,
  //       PA.zipcode,`;

  //     addressJoin = `LEFT JOIN PartnerAddress PA 
  //       ON PA.store_id = S.id 
  //       AND PA.status = 'active'`;
  //   }

  //   const sql = `
  //   SELECT 
  //       S.id,
  //       S.name,
  //       S.images,
  //       S.salon_image,
  //       S.is_premium,
  //       S.store_type,

  //       IFNULL(AVG(R.rating), 0) AS rating,
  //       COUNT(DISTINCT R.id) AS reviewCount,

  //       MIN(SS.discounted_amount) AS servicePrice,
  //       MIN(SS.service_name) AS serviceName,

  //       GROUP_CONCAT(DISTINCT SC.name) AS categories,
  //       GROUP_CONCAT(DISTINCT L.code) AS languageCodes,

  //       IF(F.store_id IS NULL, 0, 1) AS isFavorite,
  //       ${addressFields}
  //       ${distanceSelect}

  //   FROM Store S

  //   ${addressJoin}

  //   LEFT JOIN Reviews R 
  //       ON R.store_id = S.id 
  //       AND R.status = 'active'

  //   LEFT JOIN StoreServices SS 
  //       ON SS.store_id = S.id 
  //       AND SS.status = 'active'

  //   LEFT JOIN Servicecategory SC 
  //       ON SC.id = SS.service_category

  //   LEFT JOIN StoreLanguages SL 
  //       ON SL.store_id = S.id

  //   LEFT JOIN Languages L 
  //       ON L.id = SL.language_id 
  //       AND L.status = 'active'

  //   LEFT JOIN Favourites F
  //       ON F.store_id = S.id
  //       AND F.user_id = :userId

  //   WHERE S.status = 'active'
  //   ${genderCondition}

  //   GROUP BY S.id

  //   ORDER BY 
  //       rating DESC,
  //       reviewCount DESC,
  //       S.is_premium DESC

  //   LIMIT :limit OFFSET :offset
  // `;

  //   const countQuery = `
  //   SELECT COUNT(DISTINCT S.id) AS total
  //   FROM Store S
  //   WHERE S.status = 'active'
  //   ${genderCondition}
  // `;

  //   const [stores, totalResult] = await Promise.all([
  //     connection.query(sql, { replacements, type: Sequelize.QueryTypes.SELECT }),
  //     connection.query(countQuery, { replacements, type: Sequelize.QueryTypes.SELECT })
  //   ]);

  //   return {
  //     rawData: stores,
  //     totalRecords: totalResult[0].total
  //   };
  // },

  getMapMarkers: async ({ bounds, filters, userId = null }) => {
    const { northEast, southWest } = bounds;
    const { gender, categoryId, isPremium } = filters;

    let whereConditions = [];
    let replacements = { userId };

    // Bounds filtering
    whereConditions.push(`
      PA.latitude BETWEEN :swLat AND :neLat
      AND PA.longitude BETWEEN :swLng AND :neLng
    `);
    replacements.swLat = southWest.lat;
    replacements.neLat = northEast.lat;
    replacements.swLng = southWest.lng;
    replacements.neLng = northEast.lng;

    // Gender filter
    if (gender && gender !== "all") {
      const genderCondition = storeGenderCondition("S.store_type", gender);
      if (genderCondition) {
        whereConditions.push(genderCondition);
      }
    }

    // Category filter
    if (categoryId) {
      whereConditions.push(`EXISTS (
        SELECT 1 FROM StoreServices SS 
        WHERE SS.store_id = S.id 
        AND SS.service_category = :categoryId 
        AND SS.status = 'active'
      )`);
      replacements.categoryId = categoryId;
    }

    // Premium filter
    if (isPremium === true) {
      whereConditions.push(`S.is_premium = 1`);
    }

    const whereClause = whereConditions.length > 0
      ? `AND ${whereConditions.join(' AND ')}`
      : '';

    const sql = `
      SELECT 
        S.id,
        S.name,
        S.is_premium AS isPremium,
        PA.latitude AS lat,
        PA.longitude AS lng,
        IFNULL(AVG(R.rating), 0) AS rating,
        IF(F.store_id IS NULL, 0, 1) AS isFavorite
      FROM Store S
      INNER JOIN PartnerAddress PA ON PA.store_id = S.id AND PA.status = 'active'
      LEFT JOIN Reviews R ON R.store_id = S.id AND R.status = 'active'
      LEFT JOIN Favourites F ON F.store_id = S.id AND F.user_id = :userId AND F.status = 'active'
      WHERE S.status = 'active'
        AND PA.latitude IS NOT NULL
        AND PA.longitude IS NOT NULL
        ${whereClause}
      GROUP BY S.id, PA.latitude, PA.longitude
      ORDER BY S.is_premium DESC, rating DESC
    `;

    return await connection.query(sql, {
      replacements,
      type: Sequelize.QueryTypes.SELECT
    });
  },

  getTopSalons: async (filters) => {

    const {
      limit,
      offset,
      gender,
      lat,
      lng,
      minRating,
      minPrice,
      maxPrice,
      search,
      sort,
      userId,
      minLat,
      maxLat,
      minLng,
      maxLng
    } = filters;

    const replacements = {
      limit,
      offset,
      gender: gender || null,
      lat: lat ?? null,
      lng: lng ?? null,
      minRating: minRating ?? null,
      minPrice: minPrice ?? null,
      maxPrice: maxPrice ?? null,
      search: search ?? null,
      userId: userId ?? null,

      // ALWAYS define geo boundaries
      minLat: minLat ?? null,
      maxLat: maxLat ?? null,
      minLng: minLng ?? null,
      maxLng: maxLng ?? null
    };

    let orderBy = `
    R.rating_avg DESC,
    R.review_count DESC,
    S.is_premium DESC
  `;

    if (sort === "distance" && lat && lng) {
      orderBy = `distance ASC`;
    } else if (sort === "price_asc") {
      orderBy = `SS.min_price ASC`;
    } else if (sort === "price_desc") {
      orderBy = `SS.min_price DESC`;
    } else if (sort === "review") {
      orderBy = `R.review_count DESC`;
    }

    const sql = `
  SELECT
    S.id,
    S.name,
    S.images,
    S.logo,
    S.salon_image,
    S.store_type,
    S.is_premium,

    IFNULL(R.rating_avg, 0) AS rating,
    IFNULL(R.review_count, 0) AS reviewCount,
    COALESCE(SS.servicePrice, SS.min_price) AS servicePrice,
    SS.serviceName,
    SS.servicesList,
    C.categories,

    IF(F.store_id IS NULL, 0, 1) AS isFavorite,

    PA.latitude,
    PA.longitude,
    PA.addressLine1,
    PA.area,
    PA.city,
    PA.zipcode,

    CASE
  WHEN :lat IS NOT NULL AND :lng IS NOT NULL THEN
    ST_Distance_Sphere(
      POINT(PA.longitude, PA.latitude),
      POINT(:lng, :lat)
    ) / 1000
  ELSE NULL
END AS distance

  FROM Store S

  LEFT JOIN PartnerAddress PA
    ON PA.store_id = S.id
    AND PA.status = 'active'

  LEFT JOIN (
    SELECT store_id,
           AVG(rating) AS rating_avg,
           COUNT(id) AS review_count
    FROM Reviews
    WHERE status = 'active'
    GROUP BY store_id
  ) R ON R.store_id = S.id

  LEFT JOIN (
    SELECT store_id,
           MIN(discounted_amount) AS min_price,
           MIN(CASE WHEN important = 1 THEN discounted_amount END) AS servicePrice,
           SUBSTRING_INDEX(
             GROUP_CONCAT(
               CASE WHEN important = 1 THEN service_name END
               ORDER BY discounted_amount ASC SEPARATOR '||'
             ), '||', 1
           ) AS serviceName,
           CONCAT(
             '[',
             GROUP_CONCAT(
               JSON_OBJECT(
                 'name', service_name,
                 'price', amount,
                 'discountedPrice', discounted_amount,
                 'important', important
               )
               ORDER BY important DESC, priority DESC, discounted_amount ASC
             ),
             ']'
           ) AS servicesList
    FROM StoreServices
    WHERE status = 'active'
    GROUP BY store_id
  ) SS ON SS.store_id = S.id

  LEFT JOIN (
    SELECT SS.store_id,
           GROUP_CONCAT(DISTINCT SC.name) AS categories
    FROM StoreServices SS
    JOIN Servicecategory SC
      ON SC.id = SS.service_category
    WHERE SS.status = 'active'
    GROUP BY SS.store_id
  ) C ON C.store_id = S.id

  LEFT JOIN Favourites F
    ON F.store_id = S.id
    AND F.user_id = :userId
    AND F.status = 'active'

  WHERE S.status = 'active'
  and S.completion_status = 'completed'

  ${storeGenderWhereSql("S.store_type", gender)}

  AND (
  :lat IS NULL
  OR (
    PA.latitude BETWEEN :minLat AND :maxLat
    AND PA.longitude BETWEEN :minLng AND :maxLng
  )
)

  AND (:minRating IS NULL OR R.rating_avg >= :minRating)
  AND (:minPrice IS NULL OR SS.min_price >= :minPrice)
  AND (:maxPrice IS NULL OR SS.min_price <= :maxPrice)

  AND (
    :search IS NULL
    OR (
      S.name LIKE :search
      OR C.categories LIKE :search
    )
  )

  ORDER BY ${orderBy}

  LIMIT :limit OFFSET :offset
  `;

    const countSql = `
  SELECT COUNT(DISTINCT S.id) AS total
  FROM Store S
  LEFT JOIN PartnerAddress PA
    ON PA.store_id = S.id
    AND PA.status = 'active'
  LEFT JOIN (
    SELECT store_id,
           AVG(rating) AS rating_avg,
           COUNT(id) AS review_count
    FROM Reviews
    WHERE status = 'active'
    GROUP BY store_id
  ) R ON R.store_id = S.id
  LEFT JOIN (
    SELECT store_id,
           MIN(discounted_amount) AS min_price,
           MIN(CASE WHEN important = 1 THEN discounted_amount END) AS servicePrice,
           SUBSTRING_INDEX(
             GROUP_CONCAT(
               CASE WHEN important = 1 THEN service_name END
               ORDER BY discounted_amount ASC SEPARATOR '||'
             ), '||', 1
           ) AS serviceName,
           CONCAT(
             '[',
             GROUP_CONCAT(
               JSON_OBJECT(
                 'name', service_name,
                 'price', amount,
                 'discountedPrice', discounted_amount,
                 'important', important
               )
               ORDER BY important DESC, priority DESC, discounted_amount ASC
             ),
             ']'
           ) AS servicesList
    FROM StoreServices
    WHERE status = 'active'
    GROUP BY store_id
  ) SS ON SS.store_id = S.id
  LEFT JOIN (
    SELECT SS.store_id,
           GROUP_CONCAT(DISTINCT SC.name) AS categories
    FROM StoreServices SS
    JOIN Servicecategory SC
      ON SC.id = SS.service_category
    WHERE SS.status = 'active'
    GROUP BY SS.store_id
  ) C ON C.store_id = S.id
  WHERE S.status = 'active'
  AND S.completion_status = 'completed'
  ${storeGenderWhereSql("S.store_type", gender)}
  AND (
    :lat IS NULL
    OR (
      PA.latitude BETWEEN :minLat AND :maxLat
      AND PA.longitude BETWEEN :minLng AND :maxLng
    )
  )
  AND (:minRating IS NULL OR R.rating_avg >= :minRating)
  AND (:minPrice IS NULL OR SS.min_price >= :minPrice)
  AND (:maxPrice IS NULL OR SS.min_price <= :maxPrice)
  AND (
    :search IS NULL
    OR (
      S.name LIKE :search
      OR C.categories LIKE :search
    )
  )
  `;

    const [stores, totalResult] = await Promise.all([
      connection.query(sql, { replacements, type: Sequelize.QueryTypes.SELECT }),
      connection.query(countSql, { replacements, type: Sequelize.QueryTypes.SELECT })
    ]);

    return {
      rawData: stores,
      totalRecords: totalResult[0].total
    };
  },
  validateStore: async (storeId) => {
    return await userDbController.Models.Store.findOne({
      where: {
        id: storeId,
        status: "active"
      }
    });
  },

  findByStoreAndUser: async (storeId, userId) => {
    return await userDbController.Models.Favourites.findOne({
      where: { store_id: storeId, user_id: userId }
    });
  },

  findActive: async (storeId, userId) => {
    return await userDbController.Models.Favourites.findOne({
      where: {
        store_id: storeId,
        user_id: userId,
        status: "active"
      }
    });
  },

  create: async (storeId, userId) => {
    return await userDbController.Models.Favourites.create({
      store_id: storeId,
      user_id: userId,
      status: "active"
    });
  },

  updateStatus: async (storeId, userId, status) => {
    return await userDbController.Models.Favourites.update(
      { status },
      {
        where: {
          store_id: storeId,
          user_id: userId
        }
      }
    );
  },
  getUserFavourites: async (userId, { lat = null, lng = null } = {}) => {
    const hasCoords = lat != null && lng != null && !isNaN(Number(lat)) && !isNaN(Number(lng));
    const replacements = { userId };
    let favDistanceSelect = "NULL AS distance";
    if (hasCoords) {
      replacements.latitude = Number(lat);
      replacements.longitude = Number(lng);
      favDistanceSelect = `
        ST_Distance_Sphere(
          PA.location,
          POINT(:longitude, :latitude)
        ) / 1000 AS distance`;
    }

    // Aggregates are pre-grouped per store so joins cannot multiply rows
    // (the old flat join skewed the rating average).
    return await connection.query(
      `
    SELECT 
      S.id,
      S.name,
      S.images,
      S.logo,
      S.salon_image,
      S.is_premium,
      S.store_type,
      S.services_provided_for,

      IFNULL(R.rating_avg, 0) AS rating,
      IFNULL(R.review_count, 0) AS reviewCount,

      SS.servicePrice,
      SS.serviceName,
      SS.categories,
      SS.servicesList,

      L.languageCodes,

      PA.addressLine1,
      PA.area,
      PA.city,
      PA.zipcode,
      PA.latitude,
      PA.longitude,
      ${favDistanceSelect},

      SL.nextSlotToday,
      SL.nextSlotTomorrow,
      ${OPEN_NOW_EXISTS_SQL} AS isOpen,

      1 AS isFavorite

    FROM Favourites F
    INNER JOIN Store S ON S.id = F.store_id
    LEFT JOIN PartnerAddress PA ON PA.store_id = S.id AND PA.status = 'active'
    ${NEXT_SLOT_JOIN_SQL}

    LEFT JOIN (
      SELECT store_id, AVG(rating) AS rating_avg, COUNT(id) AS review_count
      FROM Reviews WHERE status = 'active' GROUP BY store_id
    ) R ON R.store_id = S.id

    LEFT JOIN (
      SELECT ss.store_id,
             COALESCE(
               MIN(CASE WHEN ss.important = 1 THEN ss.discounted_amount END),
               MIN(ss.discounted_amount)
             ) AS servicePrice,
             COALESCE(
               SUBSTRING_INDEX(
                 GROUP_CONCAT(
                   CASE WHEN ss.important = 1 THEN ss.service_name END
                   ORDER BY ss.discounted_amount ASC SEPARATOR '||'
                 ), '||', 1
               ),
               SUBSTRING_INDEX(
                 GROUP_CONCAT(
                   ss.service_name
                   ORDER BY ss.discounted_amount ASC SEPARATOR '||'
                 ), '||', 1
               )
             ) AS serviceName,
             GROUP_CONCAT(DISTINCT sc.name) AS categories,
             CONCAT(
               '[',
               GROUP_CONCAT(
                 JSON_OBJECT(
                   'name', ss.service_name,
                   'price', ss.amount,
                   'discountedPrice', ss.discounted_amount,
                   'important', ss.important
                 )
                 ORDER BY ss.important DESC, ss.priority DESC, ss.discounted_amount ASC
               ),
               ']'
             ) AS servicesList
      FROM StoreServices ss
      LEFT JOIN Servicecategory sc ON sc.id = ss.service_category
      WHERE ss.status = 'active'
      GROUP BY ss.store_id
    ) SS ON SS.store_id = S.id

    LEFT JOIN (
      SELECT sl.store_id, GROUP_CONCAT(DISTINCT l.code) AS languageCodes
      FROM StoreLanguages sl
      JOIN Languages l ON l.id = sl.language_id AND l.status = 'active'
      GROUP BY sl.store_id
    ) L ON L.store_id = S.id

    WHERE F.user_id = :userId
      AND F.status = 'active'
      AND S.status = 'active'

    ORDER BY S.id DESC
    `,
      {
        replacements,
        type: Sequelize.QueryTypes.SELECT
      }
    );
  },
  getStoreBasicDetailsv2: async (id) => {
    const sql = `
    SELECT S.*,
           A.addressLine1,
           A.area,
           A.city,
           A.state,
           A.zipcode,
           A.latitude,
           A.longitude
    FROM Store S
    LEFT JOIN PartnerAddress A
      ON A.store_id = S.id
     AND A.status = 'active'
    WHERE S.id = :store_id
      AND S.status = 'active'
      AND S.completion_status = 'completed'
  `;

    const result = await connection.query(sql, {
      replacements: { store_id: id },
      type: Sequelize.QueryTypes.SELECT
    });

    return result[0] || null;
  },
  
  getStoreServicesv2: async (store_id, sex = "unisex") => {

    let genderCondition = "";

    // Male user
    if (sex === "male") {
      genderCondition = `
        AND S.service_for IN ('male', 'unisex')
      `;
    }

    // Female user
    else if (sex === "female") {
      genderCondition = `
        AND S.service_for IN ('female', 'unisex')
      `;
    }

    // Unisex -> show all
    else {
      genderCondition = `
        AND S.service_for IN ('male', 'female', 'unisex')
      `;
    }

    const query = `
      SELECT 
          S.id,
          S.service_name,
          S.store_id,
          S.amount,
          S.discounted_amount,
          S.fake_price,
          S.tier_discounts,
          S.duration,
          S.status,
          S.priority,
          S.important,
          S.service_for,
          S.service_category,
          C.name AS category_name,
          -- the service's own picture wins; otherwise its category picture
          COALESCE(NULLIF(S.image, ''), C.imageKey) AS category_image,

          -- Popular status (only curated important/featured services, not every priority > 0)
          CASE
              WHEN S.important = 1 THEN true
              ELSE false
          END AS is_popular,

          -- Popular rank
          CASE
              WHEN S.important = 1 OR S.priority > 0 THEN S.priority
              ELSE null
          END AS popular_rank

      FROM StoreServices S

      LEFT JOIN Servicecategory C
          ON C.id = S.service_category

      WHERE S.store_id = :store_id
        AND S.status = 'active'
        ${genderCondition}

      ORDER BY
        CASE
          WHEN S.priority > 0 THEN 0
          ELSE 1
        END,
        S.priority ASC,
        S.id DESC
    `;

    const services = await connection.query(query, {
      replacements: { store_id },
      type: Sequelize.QueryTypes.SELECT,
    });

    return services.map(service => ({
      ...service,
      duration: formatDuration(service.duration),
    }));
  },

  getPopularServices: async (store_id, sex = "unisex") => {

    let genderCondition = "";

    // Male user
    if (sex === "male") {
      genderCondition = `
        AND S.service_for IN ('male', 'unisex')
      `;
    }

    // Female user
    else if (sex === "female") {
      genderCondition = `
        AND S.service_for IN ('female', 'unisex')
      `;
    }

    // Unisex -> return all
    else {
      genderCondition = `
        AND S.service_for IN ('male', 'female', 'unisex')
      `;
    }

    const query = `
      SELECT 
          S.id,
          S.service_name,
          S.store_id,
          S.amount,
          S.discounted_amount,
          S.duration,
          S.status,
          S.priority,
          S.service_for,
          S.service_category,

          C.name AS category_name,

          true AS is_popular,
          S.priority AS popular_rank

      FROM StoreServices S

      LEFT JOIN Servicecategory C
        ON C.id = S.service_category

      WHERE S.store_id = :store_id
        AND S.status = 'active'
        AND S.priority > 0
        ${genderCondition}

      ORDER BY S.priority ASC
    `;

    const services = await connection.query(query, {
      replacements: { store_id },
      type: Sequelize.QueryTypes.SELECT,
    });

    return services;
  },

  getTopCategoryServicesBySex: async (sex = "male") => {

    let categorySuffix = "";

    if (sex === "male") {
      categorySuffix = "-M";
    } 
    else if (sex === "female") {
      categorySuffix = "-F";
    }

    let customOrder = "";

    if (sex === "male") {
      customOrder = `
        CASE
          WHEN ranked.search_category = 'Hair cut -M' THEN 1
          WHEN ranked.search_category = 'Head massage -M' THEN 2
          WHEN ranked.search_category = 'Cleanup -M' THEN 3
          WHEN ranked.search_category = 'Shave -M' THEN 4
          WHEN ranked.search_category = 'Trim -M' THEN 5
          WHEN ranked.search_category = 'De-tan -M' THEN 6
          WHEN ranked.search_category = 'Bleach -M' THEN 7
          ELSE 999
        END
      `;
    }

    if (sex === "female") {
      customOrder = `
        CASE
          WHEN ranked.search_category = 'Eye Brow -F' THEN 1
          WHEN ranked.search_category = 'Facial -F' THEN 2
          WHEN ranked.search_category = 'Clean-Up -F' THEN 3
          WHEN ranked.search_category = 'Head massage -F' THEN 4
          WHEN ranked.search_category = 'Hair Cut V -F' THEN 5
          WHEN ranked.search_category = 'Hair Cut U -F' THEN 6
          ELSE 999
        END
      `;
    }

    const query = `
      SELECT
        ranked.category_id,
        ranked.category_name,
        ranked.search_category,
        ranked.discounted_amount,
        ranked.amount,
        CASE
          WHEN ranked.imageKey LIKE 'http%' THEN ranked.imageKey
          ELSE CONCAT('https://storage.googleapis.com/gloup-images/', ranked.imageKey)
        END AS image

      FROM (
        SELECT
          S.discounted_amount,
          S.amount,

          -- Category ID
          C.id AS category_id,

          -- Original category
          C.name AS search_category,
          C.imageKey AS imageKey,

          -- Clean category
          TRIM(
            REPLACE(
              REPLACE(C.name, '-M', ''),
              '-F',
              ''
            )
          ) AS category_name,

          ROW_NUMBER() OVER (
            PARTITION BY C.id
            ORDER BY
              S.priority ASC,
              S.discounted_amount ASC
          ) AS row_num

        FROM StoreServices S

        INNER JOIN Store ST
          ON ST.id = S.store_id

        INNER JOIN Servicecategory C
          ON C.id = S.service_category

        WHERE
          ST.status = 'active'
          AND S.status = 'active'
          AND S.priority > 0

          ${
            sex === "unisex"
              ? ""
              : `AND C.name LIKE '%${categorySuffix}'`
          }

      ) ranked

      WHERE ranked.row_num = 1

      ORDER BY ${customOrder}
    `;

    const services = await connection.query(query, {
      type: Sequelize.QueryTypes.SELECT,
    });

    return services;
  },

  getStoresByServiceCategory: async ({
  categoryId = null,
  sex = null,
  budget = null,
  rating = null,
  lat = null,
  lng = null,
}) => {

  const replacements = {
    latitude: lat,
    longitude: lng,
  };

  const hasGeo = lat != null && lng != null && !isNaN(lat) && !isNaN(lng);

  const distanceSelect = hasGeo
    ? `
      CASE
        WHEN PA.latitude IS NOT NULL AND PA.longitude IS NOT NULL THEN
          ST_Distance_Sphere(
            PA.location,
            POINT(:longitude, :latitude)
          ) / 1000
        ELSE NULL
      END AS distance,`
    : `NULL AS distance,`;

  let whereConditions = `
    ST.status = 'active'
    AND ST.completion_status = 'completed'
    AND S.status = 'active'
  `;


  // Category Filter
  const resolvedCatIds = await resolveServiceCategoryIds(categoryId);
  if (resolvedCatIds.length > 0) {
    whereConditions += `
      AND S.service_category IN (:categoryIds)
    `;
    replacements.categoryIds = resolvedCatIds;
  } else if (!categoryId) {
    whereConditions += `
      AND (
        C.name LIKE '%-M'
        OR C.name LIKE '%-F'
      )
    `;
  }

  // Gender Filter
  if (sex === "male") {
    whereConditions += `
      AND (
        C.name LIKE '%-M'
        OR S.service_for = 'male'
      )
    `;
  }

  if (sex === "female") {
    whereConditions += `
      AND (
        C.name LIKE '%-F'
        OR S.service_for = 'female'
      )
    `;
  }

  // Budget Filter
  if (budget) {
    const [minBudget, maxBudget] =
      budget.split("-").map(Number);

    whereConditions += `
      AND S.discounted_amount
      BETWEEN :minBudget AND :maxBudget
    `;

    replacements.minBudget = minBudget;
    replacements.maxBudget = maxBudget;
  }

  // Rating Filter
  if (rating) {
    whereConditions += `
      AND COALESCE(R.avg_rating,0) >= :rating
    `;

    replacements.rating = rating;
  }

  const query = `
  SELECT *
  FROM (
    SELECT

      -- Store
      ST.id,
      ST.name,
      ST.store_type,
      ST.website,
      ST.images,
      ST.team_size,
      ST.email,
      ST.phone,
      ST.description,
      ST.about,
      ST.salon_image,
      ST.logo,
      ST.is_premium,
      ST.services_provided_for,
      ST.languages,
      ST.referral_id,
      ST.createdAt,
      ST.updatedAt,

      -- Ratings
      COALESCE(R.avg_rating,0) AS rating,
      COALESCE(R.review_count,0) AS review_count,

      -- Address
      PA.id AS address_id,
      PA.addressLine1,
      PA.addressLine2,
      PA.state,
      PA.district,
      PA.city,
      PA.area,
      PA.zipcode,
      PA.landmark,
      PA.latitude,
      PA.longitude,
      PA.radius,

      ${distanceSelect}

      -- Service
      S.id AS service_id,
      S.service_name AS serviceName,
      S.discounted_amount AS servicePrice,
      S.service_category,
      C.name AS category_name,

      ROW_NUMBER() OVER (
        PARTITION BY ST.id
        ORDER BY
          S.priority ASC,
          S.discounted_amount ASC
      ) AS rn

    FROM StoreServices S

    INNER JOIN Store ST
      ON ST.id = S.store_id

    INNER JOIN Servicecategory C
      ON C.id = S.service_category

    LEFT JOIN PartnerAddress PA
      ON PA.store_id = ST.id
      AND PA.status = 'active'

    LEFT JOIN (
      SELECT
        store_id,
        ROUND(AVG(rating),1) AS avg_rating,
        COUNT(*) AS review_count
      FROM Reviews
      WHERE status = 'active'
      GROUP BY store_id
    ) R
      ON R.store_id = ST.id

    WHERE ${whereConditions}

  ) ranked

  WHERE ranked.rn = 1

  ORDER BY
    ${hasGeo ? "ranked.distance IS NULL, ranked.distance ASC," : ""}
    ranked.is_premium DESC,
    ranked.rating DESC,
    ranked.id DESC
`;

  const result = await connection.query(query, {
    replacements,
    type: Sequelize.QueryTypes.SELECT,
  });

  return result;
},

  getStylistsv2: async (store_id) => {
    return await Stylist.findAll({
      where: { store_id, status: 'active' },
      raw: true
    });
  },
  getReviewsv2: async (store_id) => {
    const sql = `
      SELECT r.id, r.rating, r.review_description, r.cretaed_at,
             u.firstname, u.lastname, u.profilePic, u.phone
      FROM Reviews r
      JOIN User u ON r.user_id = u.id
      WHERE r.store_id = :store_id AND r.status = 'active'
      ORDER BY r.cretaed_at DESC
    `;
    const [results] = await connection.query(sql, {
      replacements: { store_id },
    });
    return results;
  },
  getRatingSummaryv2: async (store_id) => {
    const sql = `
    SELECT 
      AVG(rating) as avg_rating,
      COUNT(*) as reviewCount
    FROM Reviews
    WHERE store_id = :store_id
      AND status = 'active'
  `;

    const result = await connection.query(sql, {
      replacements: { store_id },
      type: Sequelize.QueryTypes.SELECT
    });

    return result[0];
  },
  getSlotsv2: async (store_id) => {
    return await Models.Slots.findAll({
      where: { store_id, status: 'active' },
      raw: true
    });
  },

  getAmenitiesv2: async (store_id) => {
    const sql = `
      SELECT a.id,
             a.name,
             a.icon
      FROM Aminities a
      JOIN StoreAminities sa
        ON a.id = sa.aminities_id
      WHERE sa.store_id = :store_id
    `;
    return await connection.query(sql, {
      replacements: { store_id },
      type: Sequelize.QueryTypes.SELECT
    });
  },
  getStoreLanguagesv2: async (store_id) => {
    const sql = `
    SELECT L.id,
           L.name,
           L.code
    FROM StoreLanguages SL
    JOIN Languages L
      ON L.id = SL.language_id
    WHERE SL.store_id = :store_id
      AND L.status = 'active'
  `;

    return await connection.query(sql, {
      replacements: { store_id },
      type: Sequelize.QueryTypes.SELECT
    });
  },
  getWorkingHoursv2: async (store_id) => {
    return await Models.WorkingHours.findAll({
      attributes: ["from", "to"],
      where: {
        store_id: store_id
      },
      raw: true
    });
  },

  addGuestDetails: async (data, user_id) => {
    try {
      return await userDbController.Models.GuestDetails.create({
        user_id,
        name: data.name,
        gender: data.gender,
        age: data.age,
        phone: data.phone,
        status: 'active'
      });
    } catch (error) {
      console.error("addGuestDetails Error:", error);
      throw Error.InternalError();
    }
  },

  getGuestDetails: async (user_id) => {
    try {
      return await userDbController.Models.GuestDetails.findAll({
        where: {
          user_id,
          status: 'active'
        },
        attributes: [
          'id', 'name', 'age', 'gender', 'phone', 'status'
        ]
      });
    } catch (error) {
      console.error("getGuestDetails Error:", error);
      throw Error.InternalError();
    }
  },
  updateGuestDetails: async (guestId, data, userId) => {
    try {

      console.log("guestId:", guestId);
      console.log("userId:", userId);

      const guest = await userDbController.Models.GuestDetails.findOne({
        where: {
          id: guestId,
          user_id: userId
        }
      });

      if (!guest) {
        throw Error.NotFound("Guest not found");
      }

      await guest.update({
        name: data.name ?? guest.name,
        gender: data.gender ?? guest.gender,
        age: data.age ?? guest.age,
        phone: data.phone ?? guest.phone,
        status: data.status ?? guest.status
      });

      return { message: "Guest details updated successfully" };

    } catch (error) {
      console.error("updateGuestDetails Error:", error);
      if (error.status) throw error;
      throw Error.InternalError();
    }
  },

  getProfileV2: async (userId) => {
    try {
      return await userDbController.Models.User.findOne({
        where: { id: userId, status: 'active' },
        attributes: [
          'id', 'firstname', 'lastname', 'email', 'phone',
          'profilePic', 'gender', 'age', 'date_of_birth', 'city', 'country',
          'wallet', 'invited_code', 'status'
        ],
        raw: true
      });
    } catch (error) {
      console.error("getProfileV2 error:", error);
      throw Error.InternalError("Failed to fetch user profile");
    }
  },
  updateProfileV2: async (userId, updateData) => {
    try {
      const { firstname, lastname, email, phone, age, gender, dob, city, country, profilePic } = updateData;

      const payload = {};
      if (firstname !== undefined) payload.firstname = firstname;
      if (lastname !== undefined) payload.lastname = lastname;
      if (email !== undefined) payload.email = email;
      if (phone !== undefined) payload.phone = (phone === "" || phone === "null") ? null : phone;
      if (age !== undefined) payload.age = (age === "" || age === "null") ? null : age;
      if (gender !== undefined) payload.gender = gender;
      if (dob !== undefined) payload.date_of_birth = dob;
      if (city !== undefined) payload.city = city;
      if (country !== undefined) payload.country = country;
      if (profilePic !== undefined) payload.profilePic = profilePic;
      console.log(payload);

      if (Object.keys(payload).length > 0) {
        try {
          await userDbController.Models.User.update(payload, {
            where: { id: userId, status: 'active' }
          });
        } catch (error) {
          if (error.name !== 'SequelizeUniqueConstraintError') throw error;
          // One taken email/phone must not throw away the rest of the form: gender is
          // required to book, and the app sends it together with the contact details.
          const taken = Object.keys(error.fields || {}).filter((f) => f === 'email' || f === 'phone');
          const rest = { ...payload };
          taken.forEach((f) => delete rest[f]);
          if (taken.length > 0 && Object.keys(rest).length > 0) {
            await userDbController.Models.User.update(rest, {
              where: { id: userId, status: 'active' }
            });
          }
          throw { duplicateField: taken[0] || 'email' };
        }
      }

      return true;
    } catch (error) {
      console.error("updateProfileV2 error:", error);
      if (error.duplicateField === 'phone') {
        throw Error.BadRequest("Phone number is already in use by another account");
      }
      if (error.duplicateField || error.name === 'SequelizeUniqueConstraintError') {
        throw Error.BadRequest("Email is already in use by another account");
      }
      throw Error.InternalError("Failed to update user profile");
    }
  },
  deleteUserV2: async (userId) => {
    try {
      // Production grade: Soft delete by updating status
      const [affectedRows] = await userDbController.Models.User.update(
        { status: 'deleted' },
        { where: { id: userId } }
      );

      // Log the deletion
      if (affectedRows > 0) {
        await userDbController.Models.AccountLogs.create({
          user_id: userId,
          action: "ACCOUNT_DELETED",
          date: new Date(),
          description: "User account soft-deleted by user",
        });
      }

      return affectedRows > 0;
    } catch (error) {
      console.error("deleteUserV2 error:", error);
      throw Error.InternalError("Failed to delete user account");
    }
  },
  getCouponUsageCountv2: async (couponId, userId) => {
    try {
      return await userDbController.Models.UsedCoupons.count({
        where: {
          coupon_id: couponId,
          user_id: userId
        }
      });
    } catch (error) {
      console.error("getCouponUsageCount ERROR:", error);
      throw error;   // don't hide during debugging
    }
  },

  getStoreServicesByIdsV2: async (serviceIds, storeId = null) => {
    try {
      const where = {
        id: { [Sequelize.Op.in]: serviceIds },
        status: "active"
      };
      if (storeId != null && storeId !== "") {
        where.store_id = storeId;
      }
      return await userDbController.Models.StoreServices.findAll({
        where,
        attributes: ["id", "service_name", "amount", "discounted_amount", "tier_discounts", "duration", "service_category", "store_id", "fake_price", "important"]
      });
    } catch (error) {
      console.error("getStoreServices ERROR:", error);
      throw Error.SomethingWentWrong("Failed to fetch services");
    }
  },

  getCombosByIdsV2: async (comboIds) => {
    try {
      return await userDbController.Models.Combo.findAll({
        where: {
          id: { [Sequelize.Op.in]: comboIds },
          status: "active"
        },
        attributes: ["id", "combo", "amount", "duration", "service_category"]
      });
    } catch (error) {
      console.error("getCombos ERROR:", error);
      throw Error.SomethingWentWrong("Failed to fetch combos");
    }
  },

  // Resolved separately so the booking transaction (and its slot lock) is not
  // held open while this extra lookup runs.
  getBookingLocationSnapshot: async (userId, storeId) => bookingLocationSnapshot(userId, storeId),

  createOrderV2: async (orderData, transaction, location = undefined) => {
    try {
      const snapshot = location !== undefined ? location : await bookingLocationSnapshot(orderData.user_id, orderData.store_id);
      return await userDbController.Models.appointments.create({ ...orderData, ...snapshot }, { transaction });
    } catch (error) {
      console.error("createOrderV2 Error:", error);
      throw Error.InternalError("Failed to create order: " + (error.message || error));
    }
  },

  addAppointmentItemsV2: async (items, transaction) => {
    try {
      return await userDbController.Models.appointment_items.bulkCreate(items, { transaction });
    } catch (error) {
      console.error("addAppointmentItems Error:", error);
      throw Error.InternalError("Failed to add appointment items");
    }
  },

  /**
   * Search individual services by name and return them with their store info.
   * Query params: q, lat, lng, gender, category, page, limit
   */
  searchServices: async ({ q, lat, lng, gender, category, page = 1, limit = 20 }) => {
    try {
      const offset = (page - 1) * limit;
      const hasLocation = lat != null && lng != null;

      let distanceSelect = `NULL AS distance_m`;
      let distanceOrder = ``;
      if (hasLocation) {
        distanceSelect = `
          ST_Distance_Sphere(
            pa.location,
            ST_GeomFromText(CONCAT('POINT(', :lng, ' ', :lat, ')'))
          ) AS distance_m`;
        distanceOrder = `distance_m ASC,`;
      }

      let genderClause = ``;
      if (gender && gender !== 'unisex') {
        genderClause = `AND (ss.service_for = :gender OR ss.service_for = 'unisex' OR ss.service_for IS NULL)`;
      }

      let categoryClause = ``;
      if (category) {
        categoryClause = `AND sc.name = :category`;
      }

      const paDedupClause = hasLocation
        ? `AND (
          pa.id IS NULL OR NOT EXISTS (
            SELECT 1 FROM PartnerAddress pa2
            WHERE pa2.store_id = pa.store_id
              AND pa2.status = 'active'
              AND pa2.id <> pa.id
              AND (
                ST_Distance_Sphere(pa2.location, ST_GeomFromText(CONCAT('POINT(', :lng, ' ', :lat, ')')))
                  < ST_Distance_Sphere(pa.location, ST_GeomFromText(CONCAT('POINT(', :lng, ' ', :lat, ')')))
                OR (
                  ST_Distance_Sphere(pa2.location, ST_GeomFromText(CONCAT('POINT(', :lng, ' ', :lat, ')')))
                    = ST_Distance_Sphere(pa.location, ST_GeomFromText(CONCAT('POINT(', :lng, ' ', :lat, ')')))
                  AND pa2.id < pa.id
                )
              )
          )
        )`
        : `AND (
          pa.id IS NULL OR NOT EXISTS (
            SELECT 1 FROM PartnerAddress pa2
            WHERE pa2.store_id = pa.store_id
              AND pa2.status = 'active'
              AND pa2.id < pa.id
          )
        )`;

      const searchTokens = tokenizeSearchTerms(q);
      const replacements = { limit, offset };
      let searchWhereSql = "1=1";
      if (searchTokens.length > 0) {
        searchWhereSql = searchTokens
          .map((tok, idx) => {
            const param = `qTok_${idx}`;
            replacements[param] = `%${escapeLikePattern(tok)}%`;
            return `(ss.service_name LIKE :${param} ESCAPE '!' OR s.name LIKE :${param} ESCAPE '!' OR sc.name LIKE :${param} ESCAPE '!')`;
          })
          .join(" AND ");
      }

      // Services whose own name has the whole phrase ("hair spa") come before
      // ones that only share a word or sit in a matching category.
      let nameRank = "";
      if (searchTokens.length > 0) {
        replacements.qPhrase = `%${escapeLikePattern(searchTokens.join(" "))}%`;
        const allInName = searchTokens.map((_, idx) => `ss.service_name LIKE :qTok_${idx} ESCAPE '!'`).join(" AND ");
        nameRank = `CASE WHEN ss.service_name LIKE :qPhrase ESCAPE '!' THEN 0 WHEN (${allInName}) THEN 1 ELSE 2 END,`;
      }

      const sql = `
        SELECT
          ss.id AS service_id,
          ss.service_name,
          ss.amount,
          ss.discounted_amount,
          ss.fake_price,
          ss.tier_discounts,
          ss.service_category,
          ss.duration,
          ss.service_for,
          s.id AS store_id,
          s.name AS store_name,
          s.images AS store_images,
          sc.name AS category_name,
          CASE
            WHEN COALESCE(NULLIF(ss.image, ''), sc.imageKey) LIKE 'http%' THEN COALESCE(NULLIF(ss.image, ''), sc.imageKey)
            WHEN COALESCE(NULLIF(ss.image, ''), sc.imageKey) IS NOT NULL AND COALESCE(NULLIF(ss.image, ''), sc.imageKey) != '' THEN CONCAT('https://storage.googleapis.com/gloup-images/', TRIM(LEADING '/' FROM COALESCE(NULLIF(ss.image, ''), sc.imageKey)))
            ELSE NULL
          END AS category_image,
          COALESCE(
            (SELECT AVG(r.rating) FROM Reviews r WHERE r.store_id = s.id AND r.status = 'active'),
            0
          ) AS store_rating,
          ${distanceSelect}
        FROM StoreServices ss
        JOIN Store s ON ss.store_id = s.id
        LEFT JOIN PartnerAddress pa ON pa.store_id = s.id AND pa.status = 'active'
        LEFT JOIN Servicecategory sc ON sc.id = ss.service_category
        WHERE ss.status = 'active'
          AND s.status = 'active'
          AND s.completion_status = 'completed'
          AND ${searchWhereSql}
          ${paDedupClause}
          ${genderClause}
          ${categoryClause}
        ORDER BY ${nameRank} ${distanceOrder} ss.priority DESC, ss.amount ASC
        LIMIT :limit OFFSET :offset
      `;

      const countSql = `
        SELECT COUNT(DISTINCT ss.id) AS total
        FROM StoreServices ss
        JOIN Store s ON ss.store_id = s.id
        LEFT JOIN PartnerAddress pa ON pa.store_id = s.id AND pa.status = 'active'
        LEFT JOIN Servicecategory sc ON sc.id = ss.service_category
        WHERE ss.status = 'active'
          AND s.status = 'active'
          AND s.completion_status = 'completed'
          AND ${searchWhereSql}
          ${genderClause}
          ${categoryClause}
      `;

      if (hasLocation) { replacements.lat = lat; replacements.lng = lng; }
      if (gender && gender !== 'unisex') replacements.gender = gender;
      if (category) replacements.category = category;

      const [rows, [countRow]] = await Promise.all([
        connection.query(sql, {
          replacements,
          type: Sequelize.QueryTypes.SELECT,
        }),
        connection.query(countSql, {
          replacements,
          type: Sequelize.QueryTypes.SELECT,
        }),
      ]);

      // How many salons offer each service on this page. One grouped query over the page's
      // names (a per-row subquery runs for every match before LIMIT and is far too slow).
      const names = [...new Set(rows.map((r) => r.service_name).filter(Boolean))];
      if (names.length > 0) {
        const counts = await connection.query(
          `SELECT ss.service_name, COUNT(DISTINCT ss.store_id) AS salon_count
           FROM StoreServices ss
           JOIN Store s ON s.id = ss.store_id
           WHERE ss.service_name IN (:names)
             AND ss.status = 'active'
             AND s.status = 'active'
             AND s.completion_status = 'completed'
           GROUP BY ss.service_name`,
          { replacements: { names }, type: Sequelize.QueryTypes.SELECT }
        );
        const byName = new Map(counts.map((c) => [c.service_name, Number(c.salon_count) || 0]));
        rows.forEach((r) => { r.salon_count = byName.get(r.service_name) || 0; });
      }

      return { services: rows, total: countRow?.total || 0, page, limit };
    } catch (error) {
      console.error('searchServices error:', error);
      throw Error.InternalError('Failed to search services');
    }
  },

  /**
   * Multi-day slot availability summary for date strip badges ("N left", "Full", "Closed")
   * and "Next available" recommendation when a day is full/closed.
   */
  getStoreSlotSummary: async ({ store_id, from, days = 14, quantity = 1 }) => {
    try {
      const safeDays = Math.min(Math.max(parseInt(days, 10) || 14, 1), 31);
      const start = from ? new Date(`${assertDateOnly(from, "from")}T00:00:00Z`) : new Date();
      const fromD = toDateOnly(start);
      const endDate = new Date(start);
      endDate.setUTCDate(endDate.getUTCDate() + safeDays - 1);
      const toD = toDateOnly(endDate);

      const [holidayBundle, allSlots, blockedRows, bookedRows] = await Promise.all([
        userDbController.app.listStoreHolidaysForRange(store_id, fromD, toD),
        connection.query(
          `SELECT id, \`from\`, day FROM Slots WHERE store_id = :store_id AND status = 'active' ORDER BY \`from\` ASC`,
          { replacements: { store_id }, type: Sequelize.QueryTypes.SELECT }
        ),
        connection.query(
          `SELECT slot_id, DATE_FORMAT(blocked_date, '%Y-%m-%d') AS d FROM SlotBlockedDates WHERE store_id = :store_id AND blocked_date BETWEEN :fromD AND :toD`,
          { replacements: { store_id, fromD, toD }, type: Sequelize.QueryTypes.SELECT }
        ),
        connection.query(
          `SELECT slot_id, DATE_FORMAT(booking_date, '%Y-%m-%d') AS d, COUNT(id) AS cnt FROM appointments WHERE store_id = :store_id AND DATE(booking_date) BETWEEN :fromD AND :toD AND ${SLOT_OCCUPANCY_SQL} GROUP BY slot_id, DATE_FORMAT(booking_date, '%Y-%m-%d')`,
          { replacements: { store_id, fromD, toD }, type: Sequelize.QueryTypes.SELECT }
        ),
      ]);

      const closedSet = new Set(holidayBundle?.dates || []);
      const blockedSet = new Set(blockedRows.map((r) => `${r.d}:${r.slot_id}`));
      const bookedMap = new Map(bookedRows.map((r) => [`${r.d}:${r.slot_id}`, parseInt(r.cnt, 10) || 0]));
      const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

      const now = new Date();
      const summary = [];
      let nextAvailable = null;

      for (let i = 0; i < safeDays; i++) {
        const cur = new Date(start);
        cur.setUTCDate(cur.getUTCDate() + i);
        const ymd = toDateOnly(cur);
        const dayName = dayNames[cur.getUTCDay()];
        const isClosed = closedSet.has(ymd);

        if (isClosed) {
          summary.push({ date: ymd, available_count: 0, is_closed: true });
          continue;
        }

        const daySlots = allSlots.filter((s) => !s.day || s.day === dayName);
        let availableCount = 0;
        for (const slot of daySlots) {
          if (blockedSet.has(`${ymd}:${slot.id}`)) continue;
          const cnt = bookedMap.get(`${ymd}:${slot.id}`) || 0;
          if (cnt >= quantity) continue;

          // Skip elapsed times for today (IST approximate check using server local time)
          if (ymd === toDateOnly(now) && slot.from) {
            const [hh, mm] = String(slot.from).split(":").map(Number);
            if (!isNaN(hh) && !isNaN(mm)) {
              const slotDt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm);
              if (slotDt <= now) continue;
            }
          }

          availableCount++;
          if (!nextAvailable) {
            nextAvailable = { date: ymd, time: slot.from };
          }
        }

        summary.push({ date: ymd, available_count: availableCount, is_closed: false });
      }

      return { days: summary, next_available: nextAvailable };
    } catch (error) {
      console.error("getStoreSlotSummary error:", error);
      throw Error.InternalError("Failed to fetch slot summary");
    }
  },

  /**
   * Clusters active, completed partner stores into normalized (city, area)
   * localities around (latitude, longitude), computing weighted locality
   * centroids, exact spherical distance, and live salon counts.
   */
  getNearbyLocalitiesV2: async ({
    latitude,
    longitude,
    radiusKm = 25,
    limit = 8,
    q = null,
  }) => {
    const lat = Number(latitude);
    const lng = Number(longitude);
    const safeRadiusKm = Math.min(100, Math.max(1, Number(radiusKm) || 25));
    const safeLimit = Math.min(25, Math.max(1, Number(limit) || 8));
    const trimmedQuery = typeof q === "string" ? q.trim() : "";

    const cacheKey = `nearby_localities_v1_${lat.toFixed(2)}_${lng.toFixed(2)}_${safeRadiusKm}_${safeLimit}_${trimmedQuery.toLowerCase()}`;

    return cacheAside(cacheKey, 180, async () => {
      const queryWithinRadius = async (rKm) => {
        const earthRadiusKm = 6371;
        const latDelta = (rKm / earthRadiusKm) * (180 / Math.PI);
        const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
        const lngDelta = ((rKm / earthRadiusKm) * (180 / Math.PI)) / cosLat;

        const replacements = {
          latitude: lat,
          longitude: lng,
          minLat: lat - latDelta,
          maxLat: lat + latDelta,
          minLng: lng - lngDelta,
          maxLng: lng + lngDelta,
          radiusInMeters: rKm * 1000,
          fetchLimit: safeLimit * 3,
        };

        let searchSql = "";
        if (trimmedQuery) {
          searchSql = " AND (LOWER(TRIM(PA.area)) LIKE :qLike OR LOWER(TRIM(PA.city)) LIKE :qLike)";
          replacements.qLike = `%${trimmedQuery.toLowerCase()}%`;
        }

        const sql = `
          SELECT
            MAX(TRIM(PA.area)) AS area,
            MAX(TRIM(PA.city)) AS city,
            COUNT(DISTINCT S.id) AS salonCount,
            AVG(CAST(PA.latitude AS DECIMAL(10,6))) AS centroidLat,
            AVG(CAST(PA.longitude AS DECIMAL(10,6))) AS centroidLng,
            MIN(ST_Distance_Sphere(PA.location, POINT(:longitude, :latitude))) / 1000 AS minDistanceKm
          FROM Store S
          JOIN PartnerAddress PA
            ON PA.store_id = S.id
            AND PA.status = 'active'
          WHERE
            S.status = 'active'
            AND S.completion_status = 'completed'
            AND NULLIF(TRIM(PA.area), '') IS NOT NULL
            AND NULLIF(TRIM(PA.city), '') IS NOT NULL
            AND PA.latitude REGEXP '^-?[0-9]+(\\.[0-9]+)?$'
            AND PA.longitude REGEXP '^-?[0-9]+(\\.[0-9]+)?$'
            AND CAST(PA.latitude AS DECIMAL(10,6)) BETWEEN :minLat AND :maxLat
            AND CAST(PA.longitude AS DECIMAL(10,6)) BETWEEN :minLng AND :maxLng
            AND ST_Distance_Sphere(PA.location, POINT(:longitude, :latitude)) <= :radiusInMeters
            ${searchSql}
          GROUP BY TRIM(LOWER(PA.city)), TRIM(LOWER(PA.area))
          HAVING salonCount > 0
          ORDER BY minDistanceKm ASC, salonCount DESC, area ASC
          LIMIT :fetchLimit
        `;

        return runRead(sql, {
          replacements,
          type: Sequelize.QueryTypes.SELECT,
        });
      };

      let rows = await queryWithinRadius(safeRadiusKm);
      if (rows.length === 0 && safeRadiusKm < 100) {
        rows = await queryWithinRadius(100);
      }

      const haversineKm = (lat1, lon1, lat2, lon2) => {
        const toRad = (deg) => (deg * Math.PI) / 180;
        const dLat = toRad(lat2 - lat1);
        const dLon = toRad(lon2 - lon1);
        const a =
          Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(toRad(lat1)) *
            Math.cos(toRad(lat2)) *
            Math.sin(dLon / 2) *
            Math.sin(dLon / 2);
        return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      };

      const normalizeLabel = (raw) =>
        String(raw || "")
          .trim()
          .replace(/\s+/g, " ");

      const qLower = trimmedQuery.toLowerCase();

      return rows
        .map((row) => {
          const area = normalizeLabel(row.area);
          const city = normalizeLabel(row.city);
          const cLat = Number(row.centroidLat);
          const cLng = Number(row.centroidLng);
          const distKm = Number.isFinite(cLat) && Number.isFinite(cLng)
            ? haversineKm(lat, lng, cLat, cLng)
            : Number(row.minDistanceKm) || 0;
          const roundedDist = Math.round(distKm * 10) / 10;
          const prefixScore = qLower
            ? area.toLowerCase().startsWith(qLower)
              ? 2
              : city.toLowerCase().startsWith(qLower)
                ? 1
                : 0
            : 0;

          return {
            area,
            city,
            displayName: area,
            latitude: Number.isFinite(cLat) ? Number(cLat.toFixed(6)) : lat,
            longitude: Number.isFinite(cLng) ? Number(cLng.toFixed(6)) : lng,
            distanceKm: roundedDist,
            salonCount: Number(row.salonCount) || 0,
            _prefixScore: prefixScore,
          };
        })
        .sort((a, b) => {
          if (b._prefixScore !== a._prefixScore) {
            return b._prefixScore - a._prefixScore;
          }
          if (a.distanceKm !== b.distanceKm) {
            return a.distanceKm - b.distanceKm;
          }
          if (b.salonCount !== a.salonCount) {
            return b.salonCount - a.salonCount;
          }
          return a.area.localeCompare(b.area);
        })
        .slice(0, safeLimit)
        .map(({ _prefixScore, ...item }) => item);
    });
  }
}
