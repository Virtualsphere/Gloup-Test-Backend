import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let Models, middleware, connection;

before(async () => {
  ({ models: Models, connection } = await setupDatabase());
  ({ userappmiddleware: middleware } = await import("../src/User/middleware/appmiddleware.js"));
});
after(shutdown);
beforeEach(() => resetTables(["User", "Store", "PartnerAddress", "Slots", "appointments", "appointment_items"]));

async function seed(status, daysAhead) {
  const user = await Models.User.create({ firstname: "B", phone: "9000000010", status: "active" });
  const store = await Models.Store.create({ name: "Salon", status: "active", images: "[]" });
  const [addressId] = await connection.query(
    "INSERT INTO PartnerAddress (store_id, status, latitude, longitude, location, addressLine1, city, area, zipcode) VALUES (?, 'active', '22.7', '75.8', ST_GeomFromText('POINT(75.8 22.7)'), '1 Main Rd', 'Indore', 'Vijay Nagar', 452001)",
    { replacements: [store.id] }
  );
  await store.update({ address_id: addressId });
  const slot = await Models.Slots.create({ store_id: store.id, from: "20:00:00", to: "21:00:00", status: "active", day: "Monday" });
  const date = new Date(Date.now() + daysAhead * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const booking = await Models.appointments.create({
    user_id: user.id, store_id: store.id, slot_id: slot.id, status, payment_status: "success",
    booking_date: date, amount: 100, discounted_amount: 100, gst: 0, platform_fee: 3,
  });
  return { user, booking };
}

test("a booking marked completed is Completed even when its slot is still ahead", async () => {
  const { user, booking } = await seed("completed", 1);
  const lists = await middleware.user.getallappoinments({ body: {}, user: { id: user.id } });
  assert.deepEqual(lists.upcoming.map((b) => b.common_data.id), []);
  assert.deepEqual(lists.completed.map((b) => b.common_data.id), [booking.id]);
});

test("a normal future booking stays Upcoming", async () => {
  const { user, booking } = await seed("booked", 1);
  const lists = await middleware.user.getallappoinments({ body: {}, user: { id: user.id } });
  assert.deepEqual(lists.upcoming.map((b) => b.common_data.id), [booking.id]);
  assert.deepEqual(lists.completed, []);
});
