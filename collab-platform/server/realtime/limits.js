// realtime/limits.js — how many events one socket may send.
//
// Each kind of event has a bucket of tokens. An event takes one, and tokens come back at a steady
// rate, so short bursts (pasting, moving the cursor) are fine and a constant flood is not.
const RULES = {
    chatMessage: { burst: 10, perSecond: 1 },
    default: { burst: 300, perSecond: 100 }
};
// Dropping an edit would leave people with different text. Reconnecting loads the file afresh instead.
const RECONNECT_AFTER = new Set(['collab:sync-update']);

const createBucket = ({ burst, perSecond }, now = Date.now()) => {
    let tokens = burst;
    let last = now;
    return (time = Date.now()) => {
        tokens = Math.min(burst, tokens + ((time - last) / 1000) * perSecond);
        last = time;
        if (tokens < 1) return false;
        tokens -= 1;
        return true;
    };
};

const limitEvents = (socket) => {
    const buckets = new Map();
    socket.use(([event, ...args], next) => {
        const kind = Object.hasOwn(RULES, event) ? event : 'default';
        if (!buckets.has(kind)) buckets.set(kind, createBucket(RULES[kind]));
        if (buckets.get(kind)()) return next();

        if (RECONNECT_AFTER.has(event)) return socket.disconnect(true);
        const callback = args[args.length - 1];
        const error = 'You are going too fast. Please wait a moment.';
        if (typeof callback === 'function') callback({ error });
        else socket.emit('rate-limited', { event, error });
    });
};

module.exports = { createBucket, limitEvents, RULES };
