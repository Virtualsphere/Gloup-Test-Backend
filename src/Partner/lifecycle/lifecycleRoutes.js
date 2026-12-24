import { Router } from "express";
import { partnerauthenticate } from "../controller/partnerauthcontroller.js";
import * as lifecycle from "./lifecycleService.js";
import * as closures from "./closureService.js";
import * as cancels from "./cancelService.js";

/**
 * Partner app 04 Appointment Lifecycle. Every route is scoped to the logged-in
 * store (req.user.id); a booking id from another store is a 404.
 */
export const lifecycleRoutes = Router();

const handle = (fn, { raw = false } = {}) => async (req, res) => {
  try {
    const data = await fn(req);
    if (raw) return data(res);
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
const bookingId = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new globalThis.Error("Valid booking ID is required");
    err.status = 400;
    throw err;
  }
  return id;
};

lifecycleRoutes.get("/calendar", partnerauthenticate, handle((req) => lifecycle.getCalendar(storeId(req), req.query.date)));

// Static paths first so ":id" does not swallow them.
lifecycleRoutes.get("/bookings/history", partnerauthenticate, handle((req) => lifecycle.getHistory(storeId(req), req.query)));
lifecycleRoutes.get("/bookings/no-show-report", partnerauthenticate, handle((req) => lifecycle.getNoShowReport(storeId(req), req.query)));
lifecycleRoutes.get(
  "/bookings/export",
  partnerauthenticate,
  handle(
    async (req) => {
      const { filename, csv } = await lifecycle.exportHistoryCsv(storeId(req), req.query);
      return (res) => {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename=${filename}`);
        res.status(200).send(csv);
      };
    },
    { raw: true },
  ),
);

lifecycleRoutes.get("/bookings/:id", partnerauthenticate, handle((req) => lifecycle.getBooking(storeId(req), bookingId(req))));
lifecycleRoutes.post("/bookings/:id/check-in", partnerauthenticate, handle((req) => lifecycle.checkIn(storeId(req), bookingId(req), req.body?.otp)));
lifecycleRoutes.post("/bookings/:id/start", partnerauthenticate, handle((req) => lifecycle.startService(storeId(req), bookingId(req))));
lifecycleRoutes.post("/bookings/:id/undo-start", partnerauthenticate, handle((req) => lifecycle.undoStart(storeId(req), bookingId(req))));
lifecycleRoutes.post("/bookings/:id/complete", partnerauthenticate, handle((req) => lifecycle.completeService(storeId(req), bookingId(req))));
lifecycleRoutes.post("/bookings/:id/no-show", partnerauthenticate, handle((req) => lifecycle.markNoShow(storeId(req), bookingId(req))));
lifecycleRoutes.post("/bookings/:id/revert-no-show", partnerauthenticate, handle((req) => lifecycle.revertNoShow(storeId(req), bookingId(req), req.body?.to || "completed")));
// 05 Exits: salon cancels a booking (fee from the security deposit).
lifecycleRoutes.get("/bookings/:id/cancel-preview", partnerauthenticate, handle((req) => cancels.getCancelPreview(storeId(req), bookingId(req))));
lifecycleRoutes.post(
  "/bookings/:id/cancel",
  partnerauthenticate,
  handle(async (req) => {
    await cancels.cancelBooking(storeId(req), bookingId(req), req.body);
    // Same shape as the other booking actions: the updated booking (5.3).
    return lifecycle.getBooking(storeId(req), bookingId(req));
  }),
);
lifecycleRoutes.get("/cancel-options", partnerauthenticate, handle(() => cancels.cancelOptions()));

// 04A Close Salon: close some hours of today, reopen, change, emergency requests.
const closureId = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new globalThis.Error("Valid ID is required");
    err.status = 400;
    throw err;
  }
  return id;
};

lifecycleRoutes.get("/closures/today", partnerauthenticate, handle((req) => closures.listTodayClosures(storeId(req))));
lifecycleRoutes.get("/closures/options", partnerauthenticate, handle(() => closures.closeReasonOptions()));
lifecycleRoutes.post("/closures/check", partnerauthenticate, handle((req) => closures.checkClosure(storeId(req), req.body)));
lifecycleRoutes.post("/closures", partnerauthenticate, handle((req) => closures.createClosure(storeId(req), req.body)));
lifecycleRoutes.patch("/closures/:id", partnerauthenticate, handle((req) => closures.changeClosureHours(storeId(req), closureId(req), req.body)));
lifecycleRoutes.delete("/closures/:id", partnerauthenticate, handle((req) => closures.reopenClosure(storeId(req), closureId(req))));
lifecycleRoutes.post("/close-requests", partnerauthenticate, handle((req) => closures.createCloseRequest(storeId(req), req.body)));
lifecycleRoutes.get("/close-requests/:id", partnerauthenticate, handle((req) => closures.getCloseRequest(storeId(req), closureId(req))));
