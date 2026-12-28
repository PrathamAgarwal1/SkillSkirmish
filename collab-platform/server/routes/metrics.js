// routes/metrics.js — GET /api/metrics for Prometheus. Off unless METRICS_TOKEN is set.
// Every server has its own numbers, so Prometheus asks each one directly and not through the proxy.
const express = require('express');
const { register } = require('../utils/metrics');
const { sameSecret } = require('../utils/tokens');

const router = express.Router();

router.get('/', async (req, res) => {
    const expected = process.env.METRICS_TOKEN;
    if (!expected) return res.status(404).json({ msg: 'Not found' });
    if (!sameSecret(req.get('authorization') || '', `Bearer ${expected}`)) return res.status(403).json({ msg: 'Forbidden' });
    res.set('Content-Type', register.contentType).send(await register.metrics());
});

module.exports = router;
