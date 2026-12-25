import { Router } from "express";
import { partnerauthenticate } from "../controller/partnerauthcontroller.js";
import * as insights from "./insightsService.js";
import * as analytics from "./analyticsService.js";
import * as payouts from "./payoutService.js";

/**
 * Partner app 07 Insights, Customers & Payouts. Every route is scoped to the
 * logged-in store (req.user.id). Payouts also need the owner PIN (7.6).
 */
export const insightsRoutes = Router();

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
const userId = (req) => {
  const id = Number(req.params.userId);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new globalThis.Error("Valid customer ID is required");
    err.status = 400;
    throw err;
  }
  return id;
};

insightsRoutes.get("/insights/sales", partnerauthenticate, handle((req) => insights.getSales(storeId(req), req.query)));
insightsRoutes.get("/insights/sales/daily", partnerauthenticate, handle((req) => insights.getDailySales(storeId(req), req.query)));
insightsRoutes.get("/insights/customers", partnerauthenticate, handle((req) => insights.getCustomers(storeId(req))));
insightsRoutes.get("/insights/customers/:userId", partnerauthenticate, handle((req) => insights.getClient(storeId(req), userId(req))));
insightsRoutes.put("/insights/customers/:userId/note", partnerauthenticate, handle((req) => insights.saveClientNote(storeId(req), userId(req), req.body)));
insightsRoutes.get("/insights/analytics", partnerauthenticate, handle((req) => analytics.getAnalytics(storeId(req))));

// 7.6 Owner PIN
insightsRoutes.get("/owner-pin", partnerauthenticate, handle((req) => payouts.pinStatus(storeId(req))));
insightsRoutes.post("/owner-pin", partnerauthenticate, handle((req) => payouts.setPin(storeId(req), req.body)));
insightsRoutes.post("/owner-pin/verify", partnerauthenticate, handle((req) => payouts.verifyPin(storeId(req), req.body)));
insightsRoutes.post("/owner-pin/reset", partnerauthenticate, handle((req) => payouts.resetPin(storeId(req))));

// 7.7 Payouts - the PIN travels in a header so it is never in a URL or log.
insightsRoutes.get(
  "/payouts",
  partnerauthenticate,
  handle(async (req) => {
    const status = await payouts.pinStatus(storeId(req));
    if (status.is_set) {
      await payouts.verifyPin(storeId(req), { pin: req.headers["x-owner-pin"] });
    }
    return payouts.getPayouts(storeId(req));
  }),
);
