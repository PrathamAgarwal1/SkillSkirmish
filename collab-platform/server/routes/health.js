// routes/health.js — is the server alive, and can it do its work?
//
//   /api/health/live   the process answers. If not, restart it.
//   /api/health/ready  it can serve people. If not, send them to another server, but don't restart:
//                      a restart doesn't bring the database back.
//   /api/health        for the website's "waking up" banner and uptime monitors. Always 200.
const express = require('express');
const mongoose = require('mongoose');
const sandbox = require('../sandbox');
const { isDraining } = require('../utils/lifecycle');

const router = express.Router();
const dbReady = () => mongoose.connection.readyState === 1;

router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

router.get('/', (req, res) => {
    res.json({ ok: true, db: dbReady(), mode: sandbox.getMode(), uptime: Math.round(process.uptime()) });
});

router.get('/live', (req, res) => res.json({ ok: true }));

router.get('/ready', (req, res) => {
    const checks = { database: dbReady(), stopping: isDraining() };
    const ok = checks.database && !checks.stopping;
    res.status(ok ? 200 : 503).json({ ok, ...checks });
});

module.exports = router;
