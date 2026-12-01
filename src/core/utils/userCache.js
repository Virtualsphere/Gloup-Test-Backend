import { cacheDel } from "./cache.js";

/**
 * Authenticated-user cache. `verifyuser` used to read the whole User row from
 * MySQL on every API call; the row is now cached briefly in Redis.
 *
 * Staleness is bounded by the TTL and by explicit invalidation: Sequelize hooks
 * on the User model plus every raw/increment write site call
 * `invalidateUserCache`. Money-sensitive code must never read the wallet from
 * this cache (it reads under a row lock instead).
 */
export const USER_CACHE_PREFIX = "user:auth:v1:";

export const userCacheKey = (userId) => `${USER_CACHE_PREFIX}${userId}`;

export async function invalidateUserCache(...userIds) {
    const keys = userIds.filter((id) => id != null).map(userCacheKey);
    if (keys.length) await cacheDel(...keys);
}
