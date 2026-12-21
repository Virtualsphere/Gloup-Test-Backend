import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupDatabase, resetTables, shutdown } from "./helpers/db.mjs";

let connection, Models, wallet;

before(async () => {
  ({ connection, models: Models } = await setupDatabase());
  wallet = await import("../src/core/services/walletService.js");
});
after(shutdown);
beforeEach(() => resetTables(["User", "Store", "user_transaction_logs"]));

const makeUser = (balance) =>
  Models.User.create({ firstname: "T", lastname: "U", phone: String(Date.now()).slice(-10), status: "active", wallet: balance });
const balanceOf = async (id) => Number((await Models.User.findByPk(id, { raw: true })).wallet);

test("toMoney rejects bad amounts and keeps paise", () => {
  assert.equal(wallet.toMoney("12.345"), 12.35);
  for (const bad of [0, -1, NaN, "abc", null, undefined, Infinity]) {
    assert.throws(() => wallet.toMoney(bad), RangeError, `should reject ${bad}`);
  }
});

test("30 concurrent debits of 10 on a balance of 100: exactly 10 succeed, never negative", async () => {
  const u = await makeUser(100);
  const results = await Promise.allSettled(
    Array.from({ length: 30 }, () => wallet.debitUserWallet({ userId: u.id, amount: 10, description: "t" }))
  );
  const ok = results.filter((r) => r.status === "fulfilled").length;
  const insufficient = results.filter((r) => r.reason instanceof wallet.InsufficientFundsError).length;
  assert.equal(ok, 10);
  assert.equal(insufficient, 20);
  assert.equal(await balanceOf(u.id), 0);
  const logs = await Models.user_transaction_logs.count({ where: { user_id: u.id, type: "debit" } });
  assert.equal(logs, 10, "one ledger row per successful debit, none for rejected ones");
});

test("50 concurrent credits of 1.25 add up exactly (no lost update, paise kept)", async () => {
  const u = await makeUser(0);
  await Promise.all(Array.from({ length: 50 }, () => wallet.creditUserWallet({ userId: u.id, amount: 1.25 })));
  assert.equal(await balanceOf(u.id), 62.5);
});

test("a mix of concurrent credits and debits ends at the exact expected balance", async () => {
  const u = await makeUser(500);
  const ops = [];
  for (let i = 0; i < 40; i++) ops.push(wallet.creditUserWallet({ userId: u.id, amount: 5 }));
  for (let i = 0; i < 40; i++) ops.push(wallet.debitUserWallet({ userId: u.id, amount: 3 }));
  await Promise.all(ops);
  assert.equal(await balanceOf(u.id), 500 + 200 - 120);
});

test("debit with a rolled-back transaction leaves balance and ledger untouched", async () => {
  const u = await makeUser(50);
  const t = await connection.transaction();
  await wallet.debitUserWallet({ userId: u.id, amount: 20, description: "x", transaction: t });
  await t.rollback();
  assert.equal(await balanceOf(u.id), 50);
  assert.equal(await Models.user_transaction_logs.count({ where: { user_id: u.id } }), 0);
});

test("debitUpTo takes min(balance, max) and never more", async () => {
  const u = await makeUser(30.5);
  assert.equal(await wallet.debitUpToUserWallet({ userId: u.id, maxAmount: 100, description: "p" }), 30.5);
  assert.equal(await balanceOf(u.id), 0);
  const u2 = await makeUser(80);
  assert.equal(await wallet.debitUpToUserWallet({ userId: u2.id, maxAmount: 25 }), 25);
  assert.equal(await balanceOf(u2.id), 55);
  const u3 = await makeUser(0);
  assert.equal(await wallet.debitUpToUserWallet({ userId: u3.id }), 0);
});

test("concurrent debitUpTo calls cannot take more than the balance in total", async () => {
  const u = await makeUser(100);
  const taken = await Promise.all(Array.from({ length: 10 }, () => wallet.debitUpToUserWallet({ userId: u.id, maxAmount: 30 })));
  assert.equal(taken.reduce((a, b) => a + b, 0), 100);
  assert.equal(await balanceOf(u.id), 0);
});

test("store wallet: guarded debit is never negative and reports before/after", async () => {
  const s = await Models.Store.create({ name: "S", status: "active", wallet_remaining: 100 });
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, () => wallet.debitStoreWallet({ storeId: s.id, amount: 30 }))
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 3);
  const row = await Models.Store.findByPk(s.id, { raw: true });
  assert.equal(Number(row.wallet_remaining), 10);
  const one = await wallet.debitStoreWallet({ storeId: s.id, amount: 10 });
  assert.deepEqual(one, { before: 10, after: 0 });
  await assert.rejects(() => wallet.debitStoreWallet({ storeId: s.id, amount: 0.01 }), wallet.InsufficientFundsError);
});

test("credits to a missing user fail loudly instead of silently doing nothing", async () => {
  await assert.rejects(() => wallet.creditUserWallet({ userId: 999999, amount: 5 }), /not found/);
});
