// routes/apps.js — access passes for private and friends-only apps (see sandbox/appAccess.js).
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const Deployment = require('../models/Deployment');
const User = require('../models/User');
const { canView, issuePass, PARAM } = require('../sandbox/appAccess');
const { appUrl } = require('../services/deployService');
const { report } = require('../services/moderation');
const limits = require('../middleware/limits');
const { REASONS } = require('../models/Report');

// @route POST /api/apps/:slug/access — a link that opens the app as you (if you're allowed to)
router.post('/:slug/access', auth, async (req, res) => {
    try {
        const slug = String(req.params.slug || '');
        if (!/^[a-z0-9-]{1,63}$/.test(slug)) return res.status(404).json({ msg: 'App not found' });
        const dep = await Deployment.findOne({ slug }).select('slug project visibility visibilityOwner status takenDown').lean();
        if (!dep || dep.takenDown?.at) return res.status(404).json({ msg: 'App not found' });
        const url = appUrl(slug);
        const visibility = dep.visibility || 'public';
        if (visibility === 'public') return res.json({ url, visibility });
        if (!(await canView(dep, req.user.id))) {
            const owner = dep.visibilityOwner ? await User.findById(dep.visibilityOwner).select('username').lean() : null;
            return res.status(403).json({
                msg: visibility === 'friends' ? `Only ${owner?.username || 'the owner'}'s friends can open this app.` : 'This app is private to its project team.',
                visibility,
                owner: owner ? { _id: owner._id, username: owner.username } : null
            });
        }
        res.json({ url: `${url}${url.includes('?') ? '&' : '?'}${PARAM}=${encodeURIComponent(issuePass(slug, req.user.id))}`, visibility, live: dep.status === 'live' });
    } catch (err) {
        console.error('[apps] access failed:', err.message);
        res.status(500).json({ msg: 'Could not open the app' });
    }
});

// @route POST /api/apps/:slug/report — tell the admins that an app is harmful. Body: { reason, details }
router.post('/:slug/report', auth, limits.report, async (req, res) => {
    const { reason } = req.body || {};
    if (!REASONS.includes(reason)) return res.status(400).json({ msg: 'Choose what is wrong with the app' });
    const details = typeof req.body.details === 'string' ? req.body.details.trim().slice(0, 1000) : '';
    const dep = await Deployment.findOne({ slug: req.params.slug, status: 'live', 'takenDown.at': null })
        .select('slug project visibility visibilityOwner').lean();
    // The same answer for an app that this person can't see: it shouldn't tell that it exists
    if (!dep || !await canView(dep, req.user.id)) return res.status(404).json({ msg: 'App not found' });
    await report(req.app.get('socketio'), dep.slug, { reporter: req.user.id, reason, details });
    res.status(201).json({ ok: true });
});

module.exports = router;
