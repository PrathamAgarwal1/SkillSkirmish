// utils/blocked.js — is this account blocked?
//
// A sign-in token is valid for hours and can't be taken back, so every request has to ask. The list
// of blocked accounts is short, so each server keeps it in memory instead of asking the database
// every time. A block works at once on the server that made it, and within 10 seconds on the others.
const User = require('../models/User');

const MAX_AGE = 10 * 1000;

let reasons = new Map(); // user id -> reason
let loadedAt = 0;        // 0 = never
let loading = null;

const load = async () => {
    const users = await User.find({ 'blocked.at': { $exists: true } }).select('+blocked').lean();
    reasons = new Map(users.map(u => [String(u._id), u.blocked.reason]));
    loadedAt = Date.now();
};

/** Reads the list again. Call it after changing it. */
const refresh = () => {
    // A load that already runs may have missed the change, so start after it
    const next = (loading || Promise.resolve()).catch(() => {}).then(load);
    loading = next;
    const done = () => { if (loading === next) loading = null; };
    next.then(done, done);
    return next;
};

/** Why the account is blocked, or null when it isn't. */
const blockReason = async (userId) => {
    if (Date.now() - loadedAt > MAX_AGE) {
        try {
            await (loading || refresh());
        } catch (err) {
            // Without any list nobody gets in. An old one is better than locking everybody out.
            if (!loadedAt) throw err;
            console.error('[blocked] Could not read the list, using the last one:', err.message);
            loadedAt = Date.now();
        }
    }
    return reasons.get(String(userId)) ?? null;
};

const blockedMessage = (reason) => `This account is blocked: ${reason}`;

module.exports = { blockReason, blockedMessage, refresh };
