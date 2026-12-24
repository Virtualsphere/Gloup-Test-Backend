import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

// These tests import the real user DB controller, which initialises Firebase from
// config/firebase.json (git-ignored). Without that file they are skipped.
let M, connection, redis, controller, skipReason = null;

before(async () => {
  ({ models: M, connection, redisClient: redis } = await setupDatabase());
  try {
    ({ userDbController: controller } = await import("../src/core/database/Controller/userDbController.js"));
  } catch (error) {
    skipReason = `controller could not be imported (${error.code || error.message})`;
  }
});
after(shutdown);
beforeEach(async () => {
  await resetTables(["Store", "PartnerAddress", "StoreServices", "Favourites", "User", "Reviews", "Slots", "appointments"]);
  await redis.flushDb();
});

const mkStore = async (name, lat, lng) => {
  const s = await M.Store.create({ name, status: "active", completion_status: "completed", store_type: "unisex" });
  await connection.query(
    "INSERT INTO PartnerAddress (store_id, status, latitude, longitude, location, addressLine1, city, area) VALUES (?, 'active', ?, ?, ST_GeomFromText(?), 'a', 'Chennai', 'Adyar')",
    { replacements: [s.id, lat, lng, `POINT(${lng} ${lat})`] }
  );
  await M.StoreServices.create({ store_id: s.id, service_name: "Haircut", amount: 200, discounted_amount: 150, status: "active", priority: 1 });
  return s;
};
const mkUser = (n) => M.User.create({ firstname: n, phone: String(Math.random()).slice(2, 12), status: "active" });
const flags = (r) => Object.fromEntries(r.rawData.map((x) => [x.name, Number(x.isFavorite)]));
const nearbyArgs = (userId) => ({ latitude: 13.0827, longitude: 80.2707, gender: null, radius: 10, user_id: userId, limit: 10, page: 1 });

test("nearby: user B never sees user A's favourites, and the shared cache holds none", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const one = await mkStore("Near One", 13.0827, 80.2707);
  await mkStore("Near Two", 13.09, 80.28);
  const [a, b] = [await mkUser("A"), await mkUser("B")];
  await M.Favourites.create({ user_id: a.id, store_id: one.id, status: "active" });

  const ra = await controller.app.getNearbyStoresv2(nearbyArgs(a.id)); // fills the cache
  const rb = await controller.app.getNearbyStoresv2(nearbyArgs(b.id)); // served from the cache
  const anon = await controller.app.getNearbyStoresv2(nearbyArgs(null));

  assert.deepEqual(flags(ra), { "Near One": 1, "Near Two": 0 });
  assert.deepEqual(flags(rb), { "Near One": 0, "Near Two": 0 });
  assert.deepEqual(flags(anon), { "Near One": 0, "Near Two": 0 });

  const keys = await redis.keys("nearby_v9_*");
  assert.equal(keys.length, 1, "one shared entry for all users");
  assert.ok(!(await redis.get(keys[0])).includes('"isFavorite":1'));
});

test("nearby: stores outside the radius are excluded and the count matches the page", async (t) => {
  if (skipReason) return t.skip(skipReason);
  await mkStore("Near One", 13.0827, 80.2707);
  await mkStore("Far Away", 19.076, 72.8777);
  const r = await controller.app.getNearbyStoresv2(nearbyArgs(null));
  assert.deepEqual(r.rawData.map((x) => x.name), ["Near One"]);
  assert.equal(r.totalRecords, 1);
});

test("nearby: a salon with several active addresses is listed once (nearest) and counted once", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const multi = await mkStore("Multi Branch", 13.0827, 80.2707);
  await connection.query(
    "INSERT INTO PartnerAddress (store_id, status, latitude, longitude, location, addressLine1, city, area) VALUES (?, 'active', 13.09, 80.28, ST_GeomFromText('POINT(80.28 13.09)'), 'b', 'Chennai', 'T Nagar')",
    { replacements: [multi.id] }
  );
  await mkStore("Single", 13.095, 80.29);
  const r = await controller.app.getNearbyStoresv2(nearbyArgs(null));
  assert.equal(r.rawData.filter((x) => x.name === "Multi Branch").length, 1);
  assert.equal(r.rawData.find((x) => x.name === "Multi Branch").area, "Adyar"); // the nearer address
  assert.equal(r.rawData.length, 2);
  assert.equal(r.totalRecords, 2);
});

test("nearby: radius argument widens and narrows the result", async (t) => {
  if (skipReason) return t.skip(skipReason);
  await mkStore("Close", 13.0827, 80.2707);
  await mkStore("Twenty km", 13.2627, 80.2707); // ~20 km north
  const names = async (radius) => (await controller.app.getNearbyStoresv2({ ...nearbyArgs(null), radius })).rawData.map((x) => x.name);
  assert.deepEqual(await names(10), ["Close"]);
  assert.deepEqual((await names(30)).sort(), ["Close", "Twenty km"]);
});

test("nearby: the premium filter keeps only premium salons", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const gold = await mkStore("Gold Salon", 13.0827, 80.2707);
  await mkStore("Plain Salon", 13.09, 80.28);
  await M.Store.update({ is_premium: true }, { where: { id: gold.id } });
  const names = async (premium) => (await controller.app.getNearbyStoresv2({ ...nearbyArgs(null), premium })).rawData.map((x) => x.name).sort();
  assert.deepEqual(await names(false), ["Gold Salon", "Plain Salon"]);
  assert.deepEqual(await names(true), ["Gold Salon"]);
});

test("slot summary: returns 14 days under ONLY_FULL_GROUP_BY and counts booked slots", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const s = await mkStore("Slots Salon", 13.0827, 80.2707);
  const slot = await M.Slots.create({ store_id: s.id, status: "active", from: "23:58:00", to: "23:59:00" });
  const day = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
  await M.appointments.create({
    user_id: 1, store_id: s.id, slot_id: slot.id, booking_date: day, amount: 1,
    status: "booked", payment_status: "success", created_at: new Date(), updated_at: new Date(),
  });
  const r = await controller.app.getStoreSlotSummary({ store_id: s.id, days: 14, quantity: 1 });
  assert.equal(r.days.length, 14);
  assert.equal(r.days.find((d) => d.date === day).available_count, 0, "the booked chair is not counted as free");
  assert.ok(r.days.filter((d) => d.date !== day).every((d) => d.available_count === 1));
});

test("service search: each suggestion carries how many salons offer that service", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const a = await mkStore("Salon A", 13.0827, 80.2707);
  await mkStore("Salon B", 13.09, 80.28); // both create an active "Haircut"
  const r = await controller.app.searchServices({ q: "Haircut", lat: 13.0827, lng: 80.2707 });
  assert.ok(r.services.length >= 2);
  assert.ok(r.services.every((x) => Number(x.salon_count) === 2), "two salons offer Haircut");
  assert.ok(a.id);
});

test("profile update: a taken email is refused but gender and name are still saved", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const owner = await mkUser("Owner");
  await owner.update({ email: "taken@example.com" });
  const me = await mkUser("Me");
  await assert.rejects(
    controller.app.updateProfileV2(me.id, { firstname: "Mathan", email: "taken@example.com", gender: "Male" }),
    /Email is already in use/
  );
  const saved = await M.User.findByPk(me.id, { raw: true });
  assert.equal(saved.gender, "Male");
  assert.equal(saved.firstname, "Mathan");
  assert.ok(!saved.email, "the taken email was not applied");
  // A clean update still works.
  assert.equal(await controller.app.updateProfileV2(me.id, { email: "free@example.com" }), true);
});

test("all-salons: favourites are per user, search is never cached, maxDistance filters", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const one = await mkStore("Near One", 13.0827, 80.2707);
  await mkStore("Near Two", 13.09, 80.28);
  await mkStore("Far Away", 19.076, 72.8777);
  const [a, b] = [await mkUser("A"), await mkUser("B")];
  await M.Favourites.create({ user_id: a.id, store_id: one.id, status: "active" });

  const q = (userId, extra = {}) => controller.app.getAllSalons({ page: 1, limit: 10, lat: 13.0827, lng: 80.2707, userId, ...extra });
  const sa = await q(a.id);
  const sb = await q(b.id);
  assert.equal(Number(flags(sa)["Near One"]), 1);
  assert.equal(Number(flags(sb)["Near One"]), 0);
  assert.equal(sa.totalRecords, 3);
  const keys = await redis.keys("salons_v17_*");
  assert.equal(keys.length, 1);
  assert.ok(!(await redis.get(keys[0])).includes('"isFavorite":1'));

  await q(a.id, { search: "Near" });
  assert.equal((await redis.keys("salons_v17_*")).length, 1, "search results are not cached");

  const near = await q(a.id, { maxDistance: 5 });
  assert.equal(near.totalRecords, 2);
});

test("all-salons search: every word must be in one service, or in the salon name/area", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const split = await mkStore("Split Salon", 13.0827, 80.2707);
  const spa = await mkStore("Spa House", 13.09, 80.28);
  const named = await mkStore("Glamour", 13.095, 80.29);
  await M.StoreServices.create({ store_id: split.id, service_name: "Hair Piece", amount: 100, discounted_amount: 100, status: "active", priority: 1 });
  await M.StoreServices.create({ store_id: split.id, service_name: "SPA MANICURE", amount: 100, discounted_amount: 100, status: "active", priority: 1 });
  await M.StoreServices.create({ store_id: spa.id, service_name: "Hair Spa", amount: 100, discounted_amount: 100, status: "active", priority: 1 });

  const q = async (search) =>
    (await controller.app.getAllSalons({ page: 1, limit: 10, lat: 13.0827, lng: 80.2707, search })).rawData.map((x) => x.name).sort();
  assert.deepEqual(await q("hair spa"), ["Spa House"]);
  assert.deepEqual(await q("glamour haircut"), ["Glamour"], "a salon-name word plus a service word in one service");
  assert.deepEqual(await q("spa"), ["Spa House", "Split Salon"]);
  assert.ok(named.id);
});

test("all-salons search: a salon whose name matches comes first, however far", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const near = await mkStore("Bodycraft", 13.0827, 80.2707);
  const far = await mkStore("Flash Unisex Salon", 13.4, 80.6);
  await M.StoreServices.create({ store_id: near.id, service_name: "Creative Colour/Flashes", amount: 100, discounted_amount: 100, status: "active", priority: 1 });
  await M.StoreServices.create({ store_id: far.id, service_name: "Haircut", amount: 100, discounted_amount: 100, status: "active", priority: 1 });

  const names = async (search) =>
    (await controller.app.getAllSalons({ page: 1, limit: 10, lat: 13.0827, lng: 80.2707, search })).rawData.map((x) => x.name);
  assert.deepEqual(await names("flash"), ["Flash Unisex Salon", "Bodycraft"]);
});

test("service search: services named for the whole phrase come before ones that only share a word", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const a = await mkStore("Aaa", 13.0827, 80.2707);
  const b = await mkStore("Bbb", 13.5, 80.9);
  await M.StoreServices.create({ store_id: a.id, service_name: "Short Hair Reborn", amount: 1199, discounted_amount: 1199, status: "active", priority: 5 });
  await M.StoreServices.create({ store_id: b.id, service_name: "Hair Spa Premium", amount: 800, discounted_amount: 800, status: "active", priority: 1 });
  const r = await controller.app.searchServices({ q: "hair spa", lat: 13.0827, lng: 80.2707, page: 1, limit: 10 });
  assert.equal(r.services[0].service_name, "Hair Spa Premium");
});

test("gender filter: a store_type that names no gender (\"Salon & Spa\") is shown for Male, Female and Unisex", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const spa = await mkStore("Glamour", 13.0827, 80.2707);
  await spa.update({ store_type: "Salon & Spa" });
  const men = await mkStore("Barber", 13.09, 80.28);
  await men.update({ store_type: "Male only" });
  const women = await mkStore("Parlour", 13.095, 80.29);
  await women.update({ store_type: "Female only" });

  const q = async (gender) =>
    (await controller.app.getAllSalons({ page: 1, limit: 10, lat: 13.0827, lng: 80.2707, gender })).rawData.map((x) => x.name).sort();
  assert.deepEqual(await q("male"), ["Barber", "Glamour"]);
  assert.deepEqual(await q("female"), ["Glamour", "Parlour"]);
  assert.deepEqual(await q("unisex"), ["Glamour"]);
  assert.deepEqual(await q("male_only"), ["Barber"]);
});

test("review topics: counts reviews that mention hygiene, punctuality, staff, value", async (t) => {
  if (skipReason) return t.skip(skipReason);
  const s = await mkStore("Topics", 13.0827, 80.2707);
  const u = await mkUser("R");
  const texts = [
    "Clean studio, punctual slot start, and skilled stylists.",
    "Clean and hygienic. Worth every rupee!",
    "Okay haircut.",
  ];
  for (const review_description of texts) {
    await M.Reviews.create({ store_id: s.id, user_id: u.id, rating: 5, status: "active", review_description });
  }
  const topics = await controller.app.getReviewTopicCounts(s.id);
  const byKey = Object.fromEntries(topics.map((x) => [x.key, x.count]));
  assert.equal(byKey.hygiene, 2);
  assert.equal(byKey.on_time, 1);
  assert.equal(byKey.staff, 1);
  assert.equal(byKey.value, 1);
  assert.equal(byKey.ambience, undefined, "unmentioned topics are left out");
  assert.equal(topics[0].key, "hygiene", "most-mentioned first");
});

test("a concurrent burst on a cold key hits MySQL once (single-flight)", async (t) => {
  if (skipReason) return t.skip(skipReason);
  await mkStore("Near One", 13.0827, 80.2707);

  const original = connection.query.bind(connection);
  let listQueries = 0;
  connection.query = (sql, ...rest) => {
    if (typeof sql === "string" && sql.includes("ST_Distance_Sphere")) listQueries += 1;
    return original(sql, ...rest);
  };
  try {
    const results = await Promise.all(Array.from({ length: 25 }, () => controller.app.getNearbyStoresv2(nearbyArgs(null))));
    assert.ok(results.every((r) => r.totalRecords === 1));
    assert.equal(listQueries, 2, "one list query + one count query, not 25 of each");
  } finally {
    connection.query = original;
  }
});
