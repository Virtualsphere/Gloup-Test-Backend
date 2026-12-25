import { Router } from "express";
import { partnerauthenticate } from "../controller/partnerauthcontroller.js";
import * as subscription from "./subscriptionService.js";

/**
 * Partner app 08 Subscription & Security Deposit. Reading only: the payment
 * itself still goes through the existing /v2/subscription/createorder,
 * /verifypayment and /create-recurring endpoints.
 */
export const subscriptionRoutes = Router();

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

subscriptionRoutes.get("/subscription/plans", partnerauthenticate, handle((req) => subscription.getPlans(storeId(req))));
subscriptionRoutes.get("/subscription/quote", partnerauthenticate, handle((req) => subscription.getQuote(storeId(req), req.query)));
subscriptionRoutes.get("/subscription/payment-status", partnerauthenticate, handle((req) => subscription.getPaymentStatus(storeId(req), req.query)));
subscriptionRoutes.get("/subscription/state", partnerauthenticate, handle((req) => subscription.getSubscription(storeId(req))));
