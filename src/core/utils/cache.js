import redisClient from "../database/redisClient.js";

/**
 * Cache helpers shared by the hot read paths.
 *
 * - Fail-open: a Redis outage degrades to "no cache", it never fails a request.
 * - Single-flight: concurrent misses for the same key share one loader call
 *   (per process), so a cold key does not stampede the database.
 * - TTL jitter: spreads expiry so a burst of keys does not all expire together.
 */

const inflight = new Map();

const isReady = () => Boolean(redisClient?.isOpen);

export async function cacheGet(key) {
    if (!isReady()) return null;
    try {
        const raw = await redisClient.get(key);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.warn(`[cache] get ${key} failed:`, error?.message || error);
        return null;
    }
}

export async function cacheSet(key, value, ttlSeconds) {
    if (!isReady() || !(ttlSeconds > 0)) return false;
    try {
        await redisClient.setEx(key, ttlSeconds, JSON.stringify(value));
        return true;
    } catch (error) {
        console.warn(`[cache] set ${key} failed:`, error?.message || error);
        return false;
    }
}

export async function cacheDel(...keys) {
    if (!isReady() || keys.length === 0) return;
    try {
        await redisClient.del(keys);
    } catch (error) {
        console.warn(`[cache] del failed:`, error?.message || error);
    }
}

/** ttl +/- up to `ratio` (default 10%). */
export function jitterTtl(ttlSeconds, ratio = 0.1, random = Math.random) {
    const spread = ttlSeconds * ratio;
    return Math.max(1, Math.round(ttlSeconds - spread + random() * spread * 2));
}

/**
 * Read-through cache. `loader` runs on a miss; its result is cached unless
 * `shouldCache(result)` returns false. `bypass: true` skips the cache entirely
 * (used for high-cardinality keys such as free-text search).
 */
export async function cacheAside(key, ttlSeconds, loader, { bypass = false, shouldCache = () => true } = {}) {
    if (bypass) return loader();

    const hit = await cacheGet(key);
    if (hit !== null) return hit;

    if (inflight.has(key)) return inflight.get(key);

    const pending = (async () => {
        try {
            const value = await loader();
            if (shouldCache(value)) await cacheSet(key, value, jitterTtl(ttlSeconds));
            return value;
        } finally {
            inflight.delete(key);
        }
    })();
    inflight.set(key, pending);
    return pending;
}
