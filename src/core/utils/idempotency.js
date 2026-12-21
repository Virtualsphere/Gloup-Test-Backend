import redisClient from "../database/redisClient.js";

/**
 * Optional `Idempotency-Key` support for requests that create something (an order). A client
 * that retries after a timeout sends the same key and gets the ORIGINAL response back instead
 * of a second order. Apps that do not send the header are unaffected.
 *
 * The first request claims the key (SET NX); concurrent duplicates wait for its result; a failed
 * request releases the key so the client can retry. Fail-open: Redis down = no idempotency, not an error.
 */

const KEY_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class IdempotencyConflictError extends Error {
    constructor() {
        super("A request with this Idempotency-Key is still being processed");
        this.name = "IdempotencyConflictError";
    }
}

export const isValidIdempotencyKey = (key) => typeof key === "string" && KEY_PATTERN.test(key);

export async function withIdempotency({ scope, key, ttlSeconds = 24 * 3600, waitMs = 10000 }, fn) {
    if (!isValidIdempotencyKey(key) || !redisClient?.isOpen) return fn();

    const redisKey = `idem:${scope}:${key}`;
    const claim = async () => {
        try {
            return (await redisClient.set(redisKey, JSON.stringify({ state: "pending" }), { NX: true, EX: 120 })) === "OK";
        } catch {
            return true; // Redis trouble: behave as if there were no key
        }
    };

    if (await claim()) {
        try {
            const result = await fn();
            await redisClient.setEx(redisKey, ttlSeconds, JSON.stringify({ state: "done", result })).catch(() => {});
            return result;
        } catch (error) {
            await redisClient.del(redisKey).catch(() => {});
            throw error;
        }
    }

    // Someone else owns the key: wait for their outcome.
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
        const raw = await redisClient.get(redisKey).catch(() => null);
        if (raw) {
            const entry = JSON.parse(raw);
            if (entry.state === "done") return entry.result;
        } else if (await claim()) {
            // Their request failed and released the key: this one takes over.
            try {
                const result = await fn();
                await redisClient.setEx(redisKey, ttlSeconds, JSON.stringify({ state: "done", result })).catch(() => {});
                return result;
            } catch (error) {
                await redisClient.del(redisKey).catch(() => {});
                throw error;
            }
        }
        await sleep(100);
    }
    throw new IdempotencyConflictError();
}
