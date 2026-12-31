// config/env.js — checks the settings at start-up, so a missing one stops the deploy with a clear
// message instead of failing later, when the first user signs in.
const { ROLES } = require('../utils/cluster');

const LOCAL_URL = /\/\/(localhost|127\.0\.0\.1)[:/]/;

/** Returns { errors, warnings } for an environment. Errors mean the server must not start. */
const checkEnv = (env = process.env) => {
    const production = env.NODE_ENV === 'production';
    const errors = [];
    const warnings = [];
    const required = production ? errors : warnings;

    if (!env.JWT_SECRET) errors.push('JWT_SECRET is not set. Nobody could sign in. Use a long random string.');
    else if (env.JWT_SECRET.length < 32) warnings.push('JWT_SECRET is shorter than 32 characters, so it could be guessed. Changing it signs everyone out.');

    if (!env.MONGO_URI) required.push('MONGO_URI is not set. There is no database to connect to.');
    else if (production && LOCAL_URL.test(env.MONGO_URI)) warnings.push('MONGO_URI points at this machine. Is that right for production?');

    if (production) {
        if (env.SANDBOX_DRIVER === 'local') {
            errors.push('SANDBOX_DRIVER=local runs users\' code directly on this server. Use docker or browser in production.');
        }
        if (!env.CLIENT_URL && !env.FRONTEND_URL) warnings.push('CLIENT_URL is not set. A website on another address will be blocked by CORS.');
        if (!env.SECRETS_KEY) warnings.push('SECRETS_KEY is not set, so projects\' environment variables are encrypted with JWT_SECRET. Changing JWT_SECRET would make them unreadable.');
        for (const key of ['ADMIN_KEY', 'METRICS_TOKEN']) {
            if (env[key] && env[key].length < 16) warnings.push(`${key} is shorter than 16 characters.`);
        }
    }
    const role = env.SERVER_ROLE || 'all';
    if (!ROLES.includes(role)) errors.push(`SERVER_ROLE must be one of ${ROLES.join(', ')}, not "${role}".`);
    else if (role !== 'all' && !env.REDIS_URL) errors.push(`SERVER_ROLE=${role} needs REDIS_URL: the servers talk to each other through Redis.`);
    if (env.PORT && !/^\d+$/.test(env.PORT)) errors.push(`PORT must be a number, not "${env.PORT}".`);
    return { errors, warnings };
};

/** Prints the problems and ends the process if the server can't work with these settings. */
const requireValidEnv = () => {
    const { errors, warnings } = checkEnv();
    warnings.forEach(w => console.warn(`[config] Warning: ${w}`));
    if (!errors.length) return;
    errors.forEach(e => console.error(`[config] ${e}`));
    console.error('[config] The server did not start. Fix the settings above (see DEPLOYMENT.md).');
    process.exit(1);
};

module.exports = { checkEnv, requireValidEnv };
