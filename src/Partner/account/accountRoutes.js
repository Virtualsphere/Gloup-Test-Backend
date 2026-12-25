import { Router } from "express";
import { partnerauthenticate } from "../controller/partnerauthcontroller.js";
import * as account from "./accountService.js";

/**
 * Partner app 10 More · Profile, Settings & Help. Every route is scoped to
 * the logged-in store (req.user.id).
 */
export const accountRoutes = Router();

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

accountRoutes.get("/more", partnerauthenticate, handle((req) => account.getMore(storeId(req))));
accountRoutes.get("/profile", partnerauthenticate, handle((req) => account.getProfile(storeId(req))));
accountRoutes.patch("/profile", partnerauthenticate, handle((req) => account.updateProfile(storeId(req), req.body)));
accountRoutes.get("/settings", partnerauthenticate, handle((req) => account.getSettings(storeId(req))));
accountRoutes.patch("/settings", partnerauthenticate, handle((req) => account.updateSettings(storeId(req), req.body)));
accountRoutes.get("/help", partnerauthenticate, handle((req) => account.getHelp(storeId(req))));
accountRoutes.get("/account", partnerauthenticate, handle((req) => account.getAccount(storeId(req))));
accountRoutes.post("/account/close-request", partnerauthenticate, handle((req) => account.requestAccountClose(storeId(req), req.body)));
accountRoutes.get("/see-as-customer", partnerauthenticate, handle((req) => account.seeAsCustomer(storeId(req))));
