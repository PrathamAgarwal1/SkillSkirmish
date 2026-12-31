// middleware/limitStore.js — counts requests for middleware/limits.js.
//
// With Redis the count is shared, so three servers don't allow three times as many password guesses.
// Without it, or while it is down, each server counts for itself: less strict, but still limited and
// nobody is locked out.
const { MemoryStore } = require('express-rate-limit');
const { getRedis } = require('../utils/redis');

class LimitStore {
    init(options) {
        this.windowMs = options.windowMs;
        this.local = new MemoryStore();
        this.local.init(options);
    }

    async withRedis(work, fallback) {
        const redis = getRedis();
        if (redis) {
            try {
                return await work(redis);
            } catch (err) {
                console.error('[limits] Redis failed, counting on this server only:', err.message);
            }
        }
        return fallback();
    }

    increment(key) {
        return this.withRedis(async (redis) => {
            // Together, in one step: the first request starts the window, and all of them count
            const [, totalHits, ttl] = await redis.multi()
                .set(`limit:${key}`, 0, { NX: true, PX: this.windowMs })
                .incr(`limit:${key}`)
                .pTTL(`limit:${key}`)
                .exec();
            return { totalHits, resetTime: new Date(Date.now() + Math.max(0, ttl)) };
        }, () => this.local.increment(key));
    }

    // Used to take back a request that shouldn't count (a successful login)
    decrement(key) {
        return this.withRedis(redis => redis.decr(`limit:${key}`), () => this.local.decrement(key));
    }

    resetKey(key) {
        return this.withRedis(redis => redis.del(`limit:${key}`), () => this.local.resetKey(key));
    }
}

module.exports = { LimitStore };
