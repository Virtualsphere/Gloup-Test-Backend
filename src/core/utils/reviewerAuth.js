// Each entry binds a dedicated, pre-existing account to a temporary review code.
export function reviewerCode(user, env = process.env, now = Date.now()) {
  if (env.STORE_REVIEW_ENABLED !== "true" || !user || user.status !== "active") return null;
  let entries;
  try { entries = JSON.parse(env.STORE_REVIEW_ACCOUNTS); } catch { return null; }
  if (!Array.isArray(entries)) return null;
  const entry = entries.find(e => e && String(user.id) === String(e.id)
    && /^\d{10}$/.test(e.phone) && e.phone === String(user.phone));
  if (!entry || typeof entry.code !== "string" || !/^\d{4}$/.test(entry.code)) return null;
  return Date.parse(entry.expiresAt) > now ? entry.code : null;
}

export async function verifyReviewer(redis, id, expected, submitted) {
  if (!redis?.isReady || !expected) return false;
  const attempts = await redis.eval(
    "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],3600) end; return n",
    { keys: ["store-review:attempts:" + id], arguments: [] }
  );
  return attempts <= 5 && expected === String(submitted);
}
