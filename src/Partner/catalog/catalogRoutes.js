import { Router } from "express";
import { partnerauthenticate } from "../controller/partnerauthcontroller.js";
import * as catalog from "./catalogService.js";

/**
 * Partner app 06 Services · Add & manage. Every route is scoped to the
 * logged-in store (req.user.id); a service of another store is a 404.
 */
export const catalogRoutes = Router();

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
const serviceId = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new globalThis.Error("Valid service ID is required");
    err.status = 400;
    throw err;
  }
  return id;
};

catalogRoutes.get("/catalog", partnerauthenticate, handle((req) => catalog.listCatalog(storeId(req), req.query)));
catalogRoutes.get("/catalog/taxonomy", partnerauthenticate, handle(() => catalog.getTaxonomy()));
catalogRoutes.get("/catalog/photos", partnerauthenticate, handle((req) => catalog.listPhotos(storeId(req), req.query)));
catalogRoutes.post("/catalog/services", partnerauthenticate, handle((req) => catalog.createServices(storeId(req), req.body)));
catalogRoutes.get("/catalog/services/:id", partnerauthenticate, handle((req) => catalog.getService(storeId(req), serviceId(req))));
catalogRoutes.patch("/catalog/services/:id", partnerauthenticate, handle((req) => catalog.updateService(storeId(req), serviceId(req), req.body)));
catalogRoutes.get("/catalog/services/:id/remove-check", partnerauthenticate, handle((req) => catalog.removeCheck(storeId(req), serviceId(req))));
catalogRoutes.delete("/catalog/services/:id", partnerauthenticate, handle((req) => catalog.removeService(storeId(req), serviceId(req))));
