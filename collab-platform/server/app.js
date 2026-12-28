// app.js — the Express app: middleware and REST routes. Kept apart from index.js (start-up) so
// tests can load the API without opening a port or connecting to anything.
const express = require('express');
const compression = require('compression');
const cors = require('cors');
const helmet = require('helmet');
require('./middleware/asyncErrors').install();
const limits = require('./middleware/limits');
const { liveOnly } = require('./utils/cluster');
const { installBodyParsers } = require('./middleware/body');
const { requestLog } = require('./utils/logger');
const { measure } = require('./utils/metrics');

const createApp = () => {
    const app = express();

    // Behind Render/Railway/Vercel proxies: needed for correct client IPs (rate limiting)
    app.set('trust proxy', 1);
    app.disable('x-powered-by');
    app.use(requestLog, measure);

    // Website origins allowed to call the API (includes CLIENT_URL) — see utils/origins.js
    const allowedOrigins = require('./utils/origins').allowedOrigins();

    const corsOptions = {
        origin: function (origin, callback) {
            // allow requests with no origin (like mobile apps or curl requests)
            if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
            return callback(new Error('The CORS policy for this site does not allow access from the specified Origin.'), false);
        },
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
        credentials: true,
        exposedHeaders: ['X-Request-Id']
    };

    // Text shrinks to about a fifth. Answers under 1 KB would hardly gain anything.
    app.use(compression({ threshold: 1024 }));

    // Static sites deployed from the browser (/apps/<slug>/) and pages used by the in-browser runtime.
    // Mounted before CORS: they are public pages, not API calls (module scripts send an Origin header).
    const { appsRouter, refererFallback } = require('./sandbox/siteServer');
    app.use(refererFallback);
    app.use('/apps', appsRouter);
    app.use('/runtime', require('./sandbox/runtimePages'));

    // The API only ever answers with JSON or downloads, so nothing it sends may run as a page.
    // (Deployed apps and the runtime pages above need scripts, so they are not covered.)
    app.use(helmet({
        contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
        // The website lives on another origin and loads files from here
        crossOriginResourcePolicy: { policy: 'cross-origin' }
    }));
    app.use(cors(corsOptions));
    // Before the limits: a load balancer asks every few seconds
    app.use('/api/health', require('./routes/health'));
    app.use('/api/metrics', require('./routes/metrics'));
    app.use('/api', limits.everything);
    installBodyParsers(app);

    // Basic health check endpoint
    app.get('/', (req, res) => {
        res.status(200).send('SkillSkirmish API is online and running.');
    });

    // --- API ROUTES ---
    app.use('/api/auth', require('./routes/auth'));
    app.use('/api/auth/google', require('./routes/googleAuth'));
    app.use('/api/profile', require('./routes/profile'));
    app.use('/api/rooms', require('./routes/rooms'));
    app.use('/api/projects', require('./routes/projects'));
    app.use('/api/admin', require('./routes/admin'));
    app.use('/api/moderation', require('./routes/moderation'));
    app.use('/api/notifications', require('./routes/notifications'));
    app.use('/api/files', require('./routes/files'));
    app.use('/api/runs', require('./routes/runs'));
    app.use('/api/execute', liveOnly, require('./routes/execute'));

    app.use('/api/deployments', liveOnly, require('./routes/deployments'));
    app.use('/api/gallery', require('./routes/gallery'));
    app.use('/api/battles', liveOnly, require('./routes/battles'));
    app.use('/api/friends', require('./routes/friends'));
    app.use('/api/apps', require('./routes/apps'));
    // git clone/pull/push from the browser IDE (browser mode) — see routes/gitProxy.js
    app.use('/api/git-proxy', require('./routes/gitProxy'));

    app.use('/api/matchmaking', require('./routes/matchmaking'));
    app.use('/api/assessment', require('./routes/assessment'));
    app.use('/api/questions', require('./routes/questions'));
    app.use('/api/ai', require('./routes/ai'));
    app.use('/api/dashboard', require('./routes/dashboard'));

    // JSON 404 for unknown API routes (instead of Express's HTML page)
    app.use('/api', (req, res) => res.status(404).json({ msg: 'Not found' }));

    // Last-resort error handler: malformed JSON, CORS rejections, multer limits, ...
    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, next) => {
        const status = err.status || err.statusCode || (err.type === 'entity.parse.failed' ? 400 : 500);
        if (status >= 500) console.error('[express] Unhandled error:', err);
        if (res.headersSent) return res.destroy(); // too late to answer properly
        res.status(status).json(status >= 500 ? { msg: 'Server Error', requestId: req.id } : { msg: err.message });
    });

    return app;
};

module.exports = { createApp };
