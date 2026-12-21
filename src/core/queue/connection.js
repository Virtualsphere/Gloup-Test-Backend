import IORedis from "ioredis";

/**
 * BullMQ connection options derived from the same REDIS_URL / REDIS_HOST the rest of the
 * app uses. BullMQ needs `maxRetriesPerRequest: null` for blocking worker commands.
 */
export function bullConnectionOptions() {
    const url = new URL(process.env.REDIS_URL || `redis://${process.env.REDIS_HOST || "gloup-redis"}:6379`);
    return {
        host: url.hostname,
        port: Number(url.port) || 6379,
        username: url.username ? decodeURIComponent(url.username) : undefined,
        password: url.password ? decodeURIComponent(url.password) : undefined,
        db: url.pathname && url.pathname.length > 1 ? Number(url.pathname.slice(1)) || 0 : 0,
        maxRetriesPerRequest: null,
    };
}

/**
 * BullMQ 6 cannot load ioredis by itself under native ESM, so we hand it a constructed client.
 * Callers own the instance and must `quit()` it when they are done (workers/queues share none).
 */
export function createBullConnection({ producer = false } = {}) {
    if (!producer) return new IORedis(bullConnectionOptions());
    // API-side producers must fail fast when Redis is down: with the defaults ioredis buffers
    // commands and retries forever, so `queue.add()` would hang the request that enqueues.
    return new IORedis({
        ...bullConnectionOptions(),
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        retryStrategy: (times) => Math.min(times * 500, 5000),
    });
}
