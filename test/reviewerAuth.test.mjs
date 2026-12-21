import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewerCode, verifyReviewer } from "../src/core/utils/reviewerAuth.js";
const user = { id: 10, phone: "5555555555", status: "active" };
const env = { STORE_REVIEW_ENABLED: "true", STORE_REVIEW_ACCOUNTS: JSON.stringify([{...user, code:"0421", expiresAt:"2026-01-01T00:00:00Z"}]) };
test("review access requires enabled, matching active account and unexpired config", () => {
  assert.equal(reviewerCode(user,env,0),"0421");
  for (const changes of [{id:9},{phone:"5555555556"},{status:"inactive"}])
    assert.equal(reviewerCode({...user,...changes},env,0),null);
  assert.equal(reviewerCode(user,{},0),null);
  assert.equal(reviewerCode(user,{...env,STORE_REVIEW_ACCOUNTS:"bad"},0),null);
  assert.equal(reviewerCode(user,env,Date.parse("2026-01-01")),null);
});
test("review verification rejects wrong codes, missing Redis and excess attempts", async () => {
  let n=0;
  const redis={isReady:true,eval:async()=>++n};
  assert.equal(await verifyReviewer(null,10,"0421","0421"),false);
  assert.equal(await verifyReviewer(redis,10,"0421","1111"),false);
  assert.equal(await verifyReviewer(redis,10,"0421","0421"),true);
  n=5;
  assert.equal(await verifyReviewer(redis,10,"0421","0421"),false);
});
