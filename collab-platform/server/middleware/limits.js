// middleware/limits.js — how often one person may do something.
//
// Signed-in actions are counted per user, not per address: a whole college can share one address.
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { LimitStore } = require('./limitStore');
const { limited } = require('../utils/metrics');

const MINUTE = 60 * 1000;
const byIp = (req) => ipKeyGenerator(req.ip);
const byUser = (req) => (req.user ? `user:${req.user.id}` : byIp(req));

/** `name` keeps the counters of different limits apart. */
const limit = ({ name, windowMs = MINUTE, max, key = byUser, message, ...rest }) => rateLimit({
    windowMs,
    limit: max,
    store: new LimitStore(),
    keyGenerator: (req) => `${name}:${key(req)}`,
    // `message` as well: the IDE shows that field for run and upload errors
    message: { success: false, msg: message, message },
    handler: (req, res, next, options) => {
        limited.inc({ limit: name });
        res.status(options.statusCode).json(options.message);
    },
    standardHeaders: true,
    legacyHeaders: false,
    ...rest
});

const email = (req) => String(req.body?.email || '').trim().toLowerCase().slice(0, 254);

// Guessing passwords: only failures count, so signing in normally never locks anyone out
const failuresOnly = { windowMs: 15 * MINUTE, skipSuccessfulRequests: true };
const loginPerAccount = limit({
    name: 'login-account', max: 10, key: email, ...failuresOnly,
    message: 'Too many wrong passwords for this account. Please try again in 15 minutes.'
});
const loginPerIp = limit({
    name: 'login-ip', max: 100, key: byIp, ...failuresOnly,
    message: 'Too many attempts. Please try again in a few minutes.'
});
const register = limit({
    name: 'register', windowMs: 60 * MINUTE, max: 60, key: byIp, skipFailedRequests: true,
    message: 'Too many new accounts from this network. Please try again later.'
});

// A flood of any kind of request, before any work is done
const everything = limit({
    name: 'all', max: Number(process.env.MAX_REQUESTS_PER_MINUTE) || 1500, key: byIp,
    message: 'Too many requests. Please slow down.'
});

// Work that costs CPU, disk or bandwidth
const run = limit({ name: 'run', max: 40, message: 'You are starting programs very quickly. Please wait a moment.' });
const search = limit({ name: 'search', max: 120, message: 'Too many searches. Please wait a moment.' });
const upload = limit({ name: 'upload', max: 60, message: 'Too many uploads. Please wait a moment.' });
const download = limit({ name: 'download', windowMs: 10 * MINUTE, max: 15, message: 'Too many large downloads. Please wait a few minutes.' });
const publish = limit({ name: 'publish', windowMs: 10 * MINUTE, max: 20, message: 'Too many deploys. Please wait a few minutes.' });
const aiChat = limit({ name: 'ai-chat', max: 30, message: 'Too many requests. Please wait a moment before trying again.' });
const aiComplete = limit({ name: 'ai-complete', max: 60, message: 'Autocomplete rate limit reached. Please slow down.' });
const report = limit({ name: 'report', windowMs: 60 * MINUTE, max: 10, message: 'Thank you, that is a lot of reports. Please try again in an hour.' });
const git = limit({ name: 'git', windowMs: 15 * MINUTE, max: 400, message: 'Too many git requests. Please wait a few minutes.' });

module.exports = { limit, byUser, byIp, loginPerAccount, loginPerIp, register, everything, run, search, upload, download, publish, aiChat, aiComplete, report, git };
