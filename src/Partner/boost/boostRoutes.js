import { Router } from "express";
import { partnerauthenticate } from "../controller/partnerauthcontroller.js";
import * as boost from "./boostService.js";

/**
 * Partner app 09 Marketing & Boost. Every route is scoped to the logged-in
 * store (req.user.id); paying for a boost also needs the owner PIN (9.3).
 */
export const boostRoutes = Router();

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
const boostId = (req) => {
  const id = Number(req.params.boostId);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new globalThis.Error("Valid boost ID is required");
    err.status = 400;
    throw err;
  }
  return id;
};

boostRoutes.get("/marketing/hub", partnerauthenticate, handle((req) => boost.getHub(storeId(req))));
boostRoutes.get("/boost/options", partnerauthenticate, handle((req) => boost.getBoostOptions(storeId(req), req.query)));
boostRoutes.post("/boost/quote", partnerauthenticate, handle((req) => boost.getQuote(storeId(req), req.body)));
boostRoutes.post("/boost", partnerauthenticate, handle((req) => boost.createBoost(storeId(req), req.body)));
boostRoutes.post("/boost/verify-payment", partnerauthenticate, handle((req) => boost.verifyBoostPayment(storeId(req), req.body)));
boostRoutes.get("/boost/live", partnerauthenticate, handle((req) => boost.getLiveBoost(storeId(req))));
boostRoutes.get("/boost/history", partnerauthenticate, handle((req) => boost.getHistory(storeId(req))));
boostRoutes.post("/boost/:boostId/end", partnerauthenticate, handle((req) => boost.endBoost(storeId(req), boostId(req))));
