// app.js — the Express app: middleware and REST routes. Kept apart from index.js (start-up) so
// tests can load the API without opening a port or connecting to anything.
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
require('./middleware/asyncErrors').install();
const limits = require('./middleware/limits');
const { installBodyParsers } = require('./middleware/body');

const createApp = () => {
    const app = express();

    // Behind Render/Railway/Vercel proxies: needed for correct client IPs (rate limiting)
    app.set('trust proxy', 1);
    app.disable('x-powered-by');

    // Website origins allowed to call the API (includes CLIENT_URL) — see utils/origins.js
    const allowedOrigins = require('./utils/origins').allowedOrigins();

    const corsOptions = {
        origin: function (origin, callback) {
            // allow requests with no origin (like mobile apps or curl requests)
            if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
            return callback(new Error('The CORS policy for this site does not allow access from the specified Origin.'), false);
        },
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
        credentials: true
    };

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
    app.use('/api', limits.everything);
    installBodyParsers(app);

    // Basic health check endpoint
    app.get('/', (req, res) => {
        res.status(200).send('SkillSkirmish API is online and running.');
    });

    // Health check for the client's "waking up" banner, uptime monitors and the keep-awake workflow
    app.get('/api/health', (req, res) => {
        res.set('Cache-Control', 'no-store').json({
            ok: true,
            db: mongoose.connection.readyState === 1,
            mode: require('./sandbox').getMode(),
            uptime: Math.round(process.uptime())
        });
    });

    // --- API ROUTES ---
    app.use('/api/auth', require('./routes/auth'));
    app.use('/api/auth/google', require('./routes/googleAuth'));
    app.use('/api/profile', require('./routes/profile'));
    app.use('/api/rooms', require('./routes/rooms'));
    app.use('/api/projects', require('./routes/projects'));
    app.use('/api/admin', require('./routes/admin'));
    app.use('/api/notifications', require('./routes/notifications'));
    app.use('/api/files', require('./routes/files'));
    app.use('/api/execute', require('./routes/execute'));

    app.use('/api/deployments', require('./routes/deployments'));
    app.use('/api/gallery', require('./routes/gallery'));
    app.use('/api/battles', require('./routes/battles'));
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
        res.status(status).json({ msg: status >= 500 ? 'Server Error' : err.message });
    });

    return app;
};

module.exports = { createApp };
