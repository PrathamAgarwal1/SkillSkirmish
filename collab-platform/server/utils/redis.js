// utils/redis.js — optional shared memory for several servers (REDIS_URL).
//
// One server doesn't need it: everything then stays in this process. With Redis, two things are
// shared: messages for people connected to another server, and the rate-limit counters.
const { createClient } = require('redis');

let client = null;

const getRedis = () => (client?.isReady ? client : null);

/** Connects { pub, sub }. Fails when Redis can't be reached at start-up; later drops are repaired. */
const connectRedis = async (url) => {
    // RESP 2: understood by every Redis version, and by Valkey and other replacements
    const pub = createClient({ url, RESP: 2, disableOfflineQueue: true });
    const sub = pub.duplicate({ disableOfflineQueue: false });
    let lastError = '';
    for (const c of [pub, sub]) {
        c.on('error', (err) => {
            const text = err.message || err.code || 'connection lost';
            if (text !== lastError) console.error('[redis]', text); // not once per retry
            lastError = text;
        });
        c.on('ready', () => { lastError = ''; });
    }
    await Promise.all([pub.connect(), sub.connect()]);
    client = pub;
    return { pub, sub };
};

const closeRedis = async ({ pub, sub }) => {
    client = null;
    await Promise.allSettled([pub.close(), sub.close()]);
};

module.exports = { connectRedis, closeRedis, getRedis };
