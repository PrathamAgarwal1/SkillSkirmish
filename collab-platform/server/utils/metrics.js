// utils/metrics.js — numbers about this server for Prometheus (GET /api/metrics).
//
// A log tells what happened to one request; metrics tell how the whole server is doing: how many
// requests, how slow, how many fail, and how full the things are that can run full.
const mongoose = require('mongoose');
const { Registry, Histogram, Counter, Gauge, collectDefaultMetrics } = require('@prometheus-io/client');

const register = new Registry();
collectDefaultMetrics({ register }); // memory, CPU, event loop delay, open connections

const httpDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'How long requests took',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [register]
});

const counter = (name, help, labelNames) => new Counter({ name, help, labelNames, registers: [register] });
const runs = counter('ss_runs_total', 'Programs and tests that were run', ['kind', 'outcome']);
const limited = counter('ss_rate_limited_total', 'Requests refused by a rate limit', ['limit']);
const aiCalls = counter('ss_ai_calls_total', 'Calls to AI services', ['task', 'result']);

/** A number that is looked up when somebody asks for the metrics. */
const gauge = (name, help, read) => new Gauge({ name, help, registers: [register], collect() { this.set(read()); } });
gauge('ss_database_up', '1 when the database is connected', () => (mongoose.connection.readyState === 1 ? 1 : 0));

/** What only the live server knows. */
const watchLive = (io) => {
    const collab = require('../services/collabManager');
    const { queueStats } = require('./projectRunner');
    gauge('ss_sockets', 'People connected (one per browser tab)', () => io.of('/').sockets.size);
    gauge('ss_open_files', 'Files open for live editing', () => collab.getActiveDocs().length);
    // Saved every 30 s. Much more means that saving doesn't work.
    gauge('ss_oldest_unsaved_seconds', 'Age of the oldest live edit that is not in the database yet', () => Math.max(0, ...collab.getActiveDocs().map(d => d.unsavedMs)) / 1000);
    gauge('ss_sandbox_starts_waiting', 'Projects waiting in line to start', () => queueStats().waiting);
    gauge('ss_sandbox_starts_active', 'Projects starting right now', () => queueStats().active);
};

/**
 * Times requests. The label is the route's pattern (/api/files/:fileId) and not the address: every
 * different label is stored separately, so addresses with ids would fill Prometheus' memory.
 */
const measure = (req, res, next) => {
    if (req.path.startsWith('/api/health')) return next();
    const stop = httpDuration.startTimer();
    res.on('finish', () => {
        const route = req.route ? `${req.baseUrl}${req.route.path === '/' ? '' : req.route.path}` : 'other';
        stop({ method: req.method, route, status: res.statusCode });
    });
    next();
};

module.exports = { register, measure, watchLive, runs, limited, aiCalls };
