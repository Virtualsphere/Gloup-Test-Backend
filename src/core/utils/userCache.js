import redisClient from "../database/redisClient.js";
import { cacheDel } from "./cache.js";

/**
 * Authenticated-user cache. `verifyuser` used to read the whole User row from
 * MySQL on every API call (one query per request, for every request in the
 * app). The row is now cached briefly in Redis.
 *
 * Staleness is bounded two ways: a short TTL, and explicit invalidation (the
 * Sequelize hooks in models/User.js plus the wallet and payment services).
 * Money-sensitive code must never trust the wallet in this cached copy; it
 * reads under a row lock instead.
 *
 * USER_CACHE_TTL_SECONDS=0 disables the cache entirely.
 */
export const USER_CACHE_PREFIX = "user:auth:v1:";

export const userCacheKey = (userId) => `${USER_CACHE_PREFIX}${userId}`;

export const userCacheTtlSeconds = () => {
    const n = Number.parseInt(process.env.USER_CACHE_TTL_SECONDS ?? "20", 10);
    return Number.isFinite(n) && n >= 0 ? n : 20;
};

// Raw rows contain Date objects; JSON turns them into ISO strings. Turn them back
// so callers (which received Dates from MySQL before) see the same types.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const reviveDates = (_key, value) => (typeof value === "string" && ISO_DATE.test(value) ? new Date(value) : value);

const inflight = new Map();

/**
 * Cached `loader()` result for this user. Null/undefined results are never
 * cached, so a missing or disabled user is re-checked on the next request.
 */
export async function getCachedAuthUser(userId, loader) {
    const ttl = userCacheTtlSeconds();
    if (ttl === 0 || userId === null || userId === undefined || !redisClient?.isOpen) return loader();

    const key = userCacheKey(userId);
    try {
        const raw = await redisClient.get(key);
        if (raw) return JSON.parse(raw, reviveDates);
    } catch (error) {
        console.warn("[userCache] read failed:", error?.message || error);
    }

    if (inflight.has(key)) return inflight.get(key);
    const pending = (async () => {
        try {
            const user = await loader();
            if (user !== null && user !== undefined && Object.keys(user).length) {
                try {
                    await redisClient.setEx(key, ttl, JSON.stringify(user));
                } catch (error) {
                    console.warn("[userCache] write failed:", error?.message || error);
                }
            }
            return user;
        } finally {
            inflight.delete(key);
        }
    })();
    inflight.set(key, pending);
    return pending;
}

export async function invalidateUserCache(...userIds) {
    const keys = userIds.filter((id) => id !== null && id !== undefined).map(userCacheKey);
    if (keys.length) await cacheDel(...keys);
}

/**
 * Invalidate once the data is actually visible: inside a transaction the cache
 * is cleared after COMMIT (clearing it earlier lets a concurrent request re-cache
 * the old row before the write is committed).
 */
export async function invalidateUserCacheAfter(transaction, ...userIds) {
    if (transaction && typeof transaction.afterCommit === "function") {
        transaction.afterCommit(() => invalidateUserCache(...userIds));
        return;
    }
    await invalidateUserCache(...userIds);
}

/** Rare: bulk updates that do not name a single user id. */
export async function invalidateAllUserCache() {
    if (!redisClient?.isOpen) return;
    try {
        const keys = [];
        for await (const key of redisClient.scanIterator({ MATCH: `${USER_CACHE_PREFIX}*`, COUNT: 500 })) {
            keys.push(...(Array.isArray(key) ? key : [key]));
        }
        if (keys.length) await redisClient.del(keys);
    } catch (error) {
        console.warn("[userCache] flush failed:", error?.message || error);
    }
}
