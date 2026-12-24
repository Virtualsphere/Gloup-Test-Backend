import { Router } from "express";
import { partnerauthenticate } from "../controller/partnerauthcontroller.js";
import * as offers from "./offerService.js";

/**
 * Partner app 06B Offers · Create & manage. Every route is scoped to the
 * logged-in store (req.user.id); an offer of another store is a 404.
 */
export const offerRoutes = Router();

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
const offerId = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new globalThis.Error("Valid offer ID is required");
    err.status = 400;
    throw err;
  }
  return id;
};

offerRoutes.get("/offers", partnerauthenticate, handle((req) => offers.listOffers(storeId(req))));
offerRoutes.get("/offers/draft", partnerauthenticate, handle((req) => offers.offerDraftOptions(storeId(req), req.query)));
offerRoutes.post("/offers", partnerauthenticate, handle((req) => offers.createOffer(storeId(req), req.body)));
offerRoutes.get("/offers/:id", partnerauthenticate, handle((req) => offers.getOffer(storeId(req), offerId(req))));
offerRoutes.get("/offers/:id/pause-preview", partnerauthenticate, handle((req) => offers.pausePreview(storeId(req), offerId(req))));
offerRoutes.post("/offers/:id/pause", partnerauthenticate, handle((req) => offers.pauseOffer(storeId(req), offerId(req))));
offerRoutes.post("/offers/:id/resume", partnerauthenticate, handle((req) => offers.resumeOffer(storeId(req), offerId(req))));
offerRoutes.post("/offers/:id/end", partnerauthenticate, handle((req) => offers.endOffer(storeId(req), offerId(req))));
