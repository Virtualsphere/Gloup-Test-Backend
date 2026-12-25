import { Router } from "express";
import { partnerauthenticate } from "../controller/partnerauthcontroller.js";
import * as schedule from "./scheduleService.js";
import * as kyc from "../kyc/kycService.js";

/**
 * Partner app 10A Holidays, Weekly Off · KYC & Bank. Every route is scoped to
 * the logged-in store (req.user.id).
 */
export const scheduleRoutes = Router();

const handle = (fn) => async (req, res) => {
  try {
    const data = await fn(req);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.status || 500).json({
      success: false,
      message: error.message || "Something went wrong",
      code: error.description?.code ?? undefined,
    });
  }
};

const storeId = (req) => req.user.id;

// 10A.1 - 10A.3
scheduleRoutes.get("/schedule", partnerauthenticate, handle((req) => schedule.getSchedule(storeId(req))));
scheduleRoutes.get("/schedule/weekly-off", partnerauthenticate, handle((req) => schedule.getWeeklyOffOptions(storeId(req), req.query)));
scheduleRoutes.put("/schedule/weekly-off", partnerauthenticate, handle((req) => schedule.saveWeeklyOff(storeId(req), req.body)));
scheduleRoutes.get("/schedule/holidays/open-check", partnerauthenticate, handle((req) => schedule.getOpenHolidayPreview(storeId(req), req.query)));
scheduleRoutes.post("/schedule/holidays/open", partnerauthenticate, handle((req) => schedule.openHoliday(storeId(req), req.body)));

// 10A.4 - 10A.8
scheduleRoutes.get("/kyc", partnerauthenticate, handle((req) => kyc.getKyc(storeId(req))));
scheduleRoutes.get("/kyc/bank-form", partnerauthenticate, handle((req) => kyc.getBankForm(storeId(req))));
scheduleRoutes.post("/kyc/bank-change", partnerauthenticate, handle((req) => kyc.startBankChange(storeId(req), req.body)));
scheduleRoutes.get("/kyc/bank-change", partnerauthenticate, handle((req) => kyc.getBankChange(storeId(req))));
scheduleRoutes.post("/kyc/bank-change/retry", partnerauthenticate, handle((req) => kyc.retryBankChange(storeId(req))));
