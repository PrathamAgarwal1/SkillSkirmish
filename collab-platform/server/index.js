// index.js — starts the server: database, sandbox, media worker, then the HTTP port.
require('dotenv').config();
require('./utils/logger').installLogger();
require('./config/env').requireValidEnv();
const http = require('http');
const mongoose = require('mongoose');

const { createApp } = require('./app');
const { createRealtime } = require('./realtime');
const mediasoupManager = require('./mediasoup/mediasoupManager');
const { runSkillDecay } = require('./workers/skillDecay');
const { connect } = require('./utils/database');
const { runEvery } = require('./utils/lease');
const { connectRedis, closeRedis } = require('./utils/redis');
const { role, isLive } = require('./utils/cluster');

const app = createApp();
const server = http.createServer(app);
let io;
let redis;

if (process.env.MONGO_URI) {
    connect(process.env.MONGO_URI).then(() => {
        console.log('MongoDB Connected...');
        // Question bank: add any new hand-written questions, then keep low pools topped up
        const bank = require('./questions/bank');
        bank.seedBank()
            .then(n => n && console.log(`[questions] Added ${n} seed questions to the bank`))
            .catch(err => console.error('[questions] Seeding failed:', err.message));
        bank.startTopUp();
    });
}

// A stray rejection should be logged, not crash every connected user's session
process.on('unhandledRejection', (reason) => {
    console.error('[process] Unhandled promise rejection:', reason);
});

const closeConnections = async () => {
    const closed = new Promise(resolve => server.close(resolve));
    if (io) await io.close();
    server.closeIdleConnections();
    await closed;
};

require('./utils/lifecycle').stopOnSignal([
    ['Saving open files', () => require('./services/collabManager').persistAll()],
    // Also closes the HTTP server. Browsers reconnect on their own, to the next version.
    ['Closing connections', closeConnections],
    ['Closing Redis', () => redis && closeRedis(redis)],
    ['Closing the database', () => mongoose.disconnect()]
]);

/** What only the live server needs: previews, sandboxes and the media worker. */
const startLive = async () => {
    // Previews (<token>.preview.<domain>) and deployed apps (<slug>.apps.<domain>) are routed before
    // the API and Socket.IO see the request — see sandbox/hostRouter.js
    require('./sandbox/hostRouter').install(server);

    // Sandbox: check Docker and clear workspaces left over from a previous run
    const sandbox = require('./sandbox');
    const { driver } = sandbox;
    if (sandbox.getMode() === 'browser') {
        console.log("[sandbox] Browser mode: code runs in each user's browser; deploys are stored in MongoDB");
    } else {
        const sandboxReady = await driver.isAvailable().catch((err) => {
            console.error('[sandbox]', err.message);
            return false;
        });
        if (sandboxReady) {
            await driver.cleanupStaleWorkspaces();
            console.log(`[sandbox] ${driver.name} driver ready${driver.isolated ? '' : ' (UNSANDBOXED)'}`);
        } else {
            sandbox.useBrowserMode();
            console.warn("[sandbox] Docker is not reachable, so switched to browser mode (code runs in users' browsers). Start Docker and restart to run code on the server.");
        }
    }

    // Only for calls that go through this server. Peer-to-peer calls (the default) don't need it.
    if ((process.env.CALL_MODE || '').toLowerCase() !== 'sfu') return;
    try {
        await mediasoupManager.createWorker();
        console.log('[mediasoup] Worker ready');
    } catch (err) {
        console.error('[mediasoup] Failed to create worker:', err);
    }
};

const PORT = process.env.PORT || 5000;
(async () => {
    if (process.env.REDIS_URL) {
        redis = await connectRedis(process.env.REDIS_URL);
        console.log('[redis] Connected');
    }
    ({ io } = createRealtime(server, { redis }));
    app.set('socketio', io);
    if (isLive()) {
        await startLive();
        require('./utils/metrics').watchLive(io);
    }

    server.listen(PORT, '0.0.0.0', () => {
        console.log(`Server started on port ${PORT} (role: ${role()})`);

        // Skills nobody practises lose points, at most once a week each. Every server looks once an
        // hour whether the daily check is due, and one of them does it.
        const HOUR = 60 * 60 * 1000;
        const decay = () => runEvery('skill-decay', 24 * HOUR, runSkillDecay).catch(e => console.error('[SkillDecay] Run failed:', e.message));
        setTimeout(decay, 30000);
        setInterval(decay, HOUR);
    });
})().catch((err) => {
    console.error('Could not start:', err.message);
    process.exit(1);
});
