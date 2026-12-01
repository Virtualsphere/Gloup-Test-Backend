import crypto from "crypto";
import redisClient from "../database/redisClient.js";

/**
 * Run `fn` only if this process wins a short Redis lock. Used to keep cron
 * jobs from running once per instance when the API is scaled out.
 *
 * - SET NX PX gives mutual exclusion; the token makes the release safe (we
 *   never delete a lock that expired and was re-acquired by someone else).
 * - If Redis is unreachable we run anyway (fail-open): with a single instance
 *   that is exactly today's behaviour, and a missed cron is worse than a rare
 *   duplicate.
 *
 * `release` (default true) deletes the lock when the job finishes. Cron uses `release: false`:
 * instances' ticks are a few ms apart, so a lock freed the moment the first instance finishes
 * would let a slightly later instance run the same tick again. Held until its TTL, exactly one
 * instance runs per tick.
 *
 * @returns {Promise<{ran: boolean, result?: any}>}
 */
export async function withLeaderLock(name, ttlMs, fn, { release = true } = {}) {
    const key = `lock:cron:${name}`;
    const token = crypto.randomUUID();

    let acquired = true;
    if (redisClient?.isOpen) {
        try {
            const res = await redisClient.set(key, token, { NX: true, PX: ttlMs });
            acquired = res === "OK";
        } catch (error) {
            console.warn(`[leaderLock] ${name}: Redis error, running without lock:`, error?.message || error);
            acquired = true;
        }
    }
    if (!acquired) return { ran: false };

    try {
        const result = await fn();
        return { ran: true, result };
    } finally {
        if (release && redisClient?.isOpen) {
            try {
                // Compare-and-delete in one step.
                await redisClient.eval(
                    "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
                    { keys: [key], arguments: [token] }
                );
            } catch {
                /* lock expires on its own */
            }
        }
    }
}
