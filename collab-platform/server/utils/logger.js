// utils/logger.js — logs that a machine can search.
//
// The code keeps using console.log. In production each line becomes one JSON object with the time,
// the level, this server's role and the request it belongs to. With several servers behind a proxy
// that is the only way to follow one request: search for its id.
const { AsyncLocalStorage } = require('async_hooks');
const { format } = require('util');
const { randomUUID } = require('crypto');

const LEVELS = { log: 'info', info: 'info', warn: 'warn', error: 'error' };
const MAX_LINE = 8000;

const context = new AsyncLocalStorage(); // follows a request through its promises and timers
const requestId = () => context.getStore()?.requestId;

const toJson = (level, args, role) => JSON.stringify({
    time: new Date().toISOString(),
    level,
    role,
    requestId: requestId(),
    msg: format(...args).slice(0, MAX_LINE)
});

/** LOG_FORMAT=json|text; by default json in production, and plain text while developing. */
const installLogger = ({ env = process.env, target = console, write = (line, level) => (level === 'info' ? process.stdout : process.stderr).write(`${line}\n`) } = {}) => {
    const json = env.LOG_FORMAT ? env.LOG_FORMAT === 'json' : env.NODE_ENV === 'production';
    if (!json) return;
    for (const [method, level] of Object.entries(LEVELS)) {
        target[method] = (...args) => write(toJson(level, args, env.SERVER_ROLE || 'all'), level);
    }
};

// An id from the proxy in front is kept, as long as it is only an id
const VALID_ID = /^[\w-]{8,64}$/;
const SLOW_MS = 2000;

/** Gives every request an id, and logs those that failed or were slow (all of them with LOG_REQUESTS=1). */
const requestLog = (req, res, next) => {
    if (req.path.startsWith('/api/health')) return next(); // asked every few seconds
    const given = req.get('x-request-id');
    const id = given && VALID_ID.test(given) ? given : randomUUID();
    req.id = id;
    res.set('X-Request-Id', id);
    const path = req.path; // without the query: it can hold search words and tokens
    const started = performance.now();
    context.run({ requestId: id }, () => {
        res.on('finish', AsyncLocalStorage.bind(() => {
            const ms = Math.round(performance.now() - started);
            const line = `[http] ${req.method} ${path} ${res.statusCode} ${ms} ms${req.user ? ` user=${req.user.id}` : ''}`;
            if (res.statusCode >= 500) console.error(line);
            else if (ms > SLOW_MS) console.warn(`${line} (slow)`);
            else if (process.env.LOG_REQUESTS === '1') console.log(line);
        }));
        next();
    });
};

module.exports = { installLogger, requestLog, requestId };
