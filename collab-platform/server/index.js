// index.js — starts the server: database, sandbox, media worker, then the HTTP port.
require('dotenv').config();
require('./config/env').requireValidEnv();
const http = require('http');
const mongoose = require('mongoose');

const { createApp } = require('./app');
const { createRealtime } = require('./realtime');
const mediasoupManager = require('./mediasoup/mediasoupManager');
const { runSkillDecay } = require('./workers/skillDecay');

const app = createApp();
const server = http.createServer(app);
const { io } = createRealtime(server);
app.set('socketio', io);

// Previews (<token>.preview.<domain>) and deployed apps (<slug>.apps.<domain>) are routed before
// the API and Socket.IO see the request — see sandbox/hostRouter.js
require('./sandbox/hostRouter').install(server);

const mongoURI = process.env.MONGO_URI;
if (mongoURI) {
    mongoose.connect(mongoURI)
        .then(() => {
            console.log('MongoDB Connected...');
            // Question bank: add any new hand-written questions, then keep low pools topped up
            const bank = require('./questions/bank');
            bank.seedBank()
                .then(n => n && console.log(`[questions] Added ${n} seed questions to the bank`))
                .catch(err => console.error('[questions] Seeding failed:', err.message));
            bank.startTopUp();
        })
        .catch(err => console.error('MongoDB Connection Error:', err.message));
}

// A stray rejection should be logged, not crash every connected user's session
process.on('unhandledRejection', (reason) => {
    console.error('[process] Unhandled promise rejection:', reason);
});

require('./utils/lifecycle').stopOnSignal([
    ['Saving open files', () => require('./services/collabManager').persistAll()],
    // Also closes the HTTP server. Browsers reconnect on their own, to the next version.
    ['Closing connections', () => new Promise(resolve => { io.close(() => resolve()); server.closeIdleConnections(); })],
    ['Closing the database', () => mongoose.disconnect()]
]);

// Initialize mediasoup worker, then start HTTP server
const PORT = process.env.PORT || 5000;
(async () => {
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

    try {
        await mediasoupManager.createWorker();
        console.log('[mediasoup] Worker ready');
    } catch (err) {
        console.error('[mediasoup] Failed to create worker:', err);
    }
    server.listen(PORT, '0.0.0.0', () => {
        console.log(`Server started on port ${PORT}`);

        // Skill decay check: once after 30s (wait for DB), then daily.
        // The worker itself only decays a skill once per week of inactivity.
        const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;
        const runDecay = () => runSkillDecay().catch(e => console.error('[SkillDecay] Run failed:', e.message));
        setTimeout(runDecay, 30000);
        setInterval(runDecay, TWENTY_FOUR_HOURS);
        console.log('[SkillDecay] Scheduled: checks every 24 hours');
    });
})();
