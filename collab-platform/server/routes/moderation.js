// routes/moderation.js — the admin page: reports, published apps, accounts, and what admins did.
//
// Admins sign in like everybody else, so the log can say who did what. Rights are given with
// `npm run admin -- grant <username>`, never through the API.
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const Deployment = require('../models/Deployment');
const ModerationAction = require('../models/ModerationAction');
const Project = require('../models/Project');
const Report = require('../models/Report');
const User = require('../models/User');
const moderation = require('../services/moderation');
const { appUrl } = require('../services/deployService');
const { isValidId } = require('../utils/access');

const PAGE = 50;
const io = (req) => req.app.get('socketio');
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const contains = (q) => ({ $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' });

// Asked every time, so taking the rights away works at once. Others can't tell that the page exists.
router.use(auth, async (req, res, next) => {
    if (!await User.exists({ _id: req.user.id, isAdmin: true })) return res.status(404).json({ msg: 'Not found' });
    next();
});

/** The affected person reads the reason, so there has to be one. */
const needsReason = (req, res, next) => {
    req.reason = text(req.body?.reason, 300);
    if (req.reason.length < 3) return res.status(400).json({ msg: 'Write a reason. The person will see it.' });
    next();
};

const describeApps = async (deps) => {
    const [projects, people] = await Promise.all([
        Project.find({ _id: { $in: deps.map(d => d.project) } }).select('name').lean(),
        User.find({ _id: { $in: deps.map(moderation.publisherOf).filter(Boolean) } }).select('username +blocked +isAdmin').lean()
    ]);
    const names = new Map(projects.map(p => [String(p._id), p.name]));
    const byId = new Map(people.map(u => [String(u._id), u]));
    return deps.map((d) => {
        const publisher = byId.get(String(moderation.publisherOf(d)));
        return {
            slug: d.slug, url: appUrl(d.slug), name: names.get(String(d.project)) || d.slug,
            status: d.status, visibility: d.visibility || 'public', views: d.views || 0, updatedAt: d.updatedAt,
            takenDown: d.takenDown?.at ? { at: d.takenDown.at, reason: d.takenDown.reason } : null,
            publisher: publisher ? { _id: publisher._id, username: publisher.username, blocked: !!publisher.blocked, isAdmin: !!publisher.isAdmin } : null
        };
    });
};

// Without the build logs, which can be long
const APP_FIELDS = 'slug project status visibility views updatedAt takenDown activeVersion versions.number versions.createdBy';

// Reported apps, the most reported first
router.get('/reports', async (req, res) => {
    const groups = await Report.aggregate([
        { $match: { status: 'open' } },
        { $sort: { at: -1 } },
        { $group: { _id: '$slug', count: { $sum: 1 }, last: { $max: '$at' }, reports: { $push: { reason: '$reason', details: '$details', reporter: '$reporter', at: '$at' } } } },
        { $sort: { count: -1, last: -1 } },
        { $limit: PAGE },
        { $set: { reports: { $slice: ['$reports', 10] } } }
    ]);
    const [apps, reporters] = await Promise.all([
        Deployment.find({ slug: { $in: groups.map(g => g._id) } }).select(APP_FIELDS).lean().then(describeApps),
        User.find({ _id: { $in: groups.flatMap(g => g.reports.map(r => r.reporter)) } }).select('username').lean()
    ]);
    const bySlug = new Map(apps.map(a => [a.slug, a]));
    const names = new Map(reporters.map(u => [String(u._id), u.username]));
    res.json(groups.map(g => ({
        slug: g._id, count: g.count, app: bySlug.get(g._id) || null, // null: deleted in the meantime
        reports: g.reports.map(r => ({ ...r, reporter: names.get(String(r.reporter)) || 'deleted account' }))
    })));
});

router.post('/reports/:slug/dismiss', async (req, res) => {
    res.json({ dismissed: await moderation.dismissReports(req.params.slug, { by: req.user.id, reason: text(req.body?.reason, 300) }) });
});

// Search by name, or by the app's address as people send it. Without a search: what is taken down.
router.get('/apps', async (req, res) => {
    const q = text(req.query.q, 200);
    let filter = { 'takenDown.at': { $ne: null } };
    if (q) {
        const slug = q.match(/\/apps\/([a-z0-9-]+)/)?.[1] || q.match(/^https?:\/\/([a-z0-9-]+)\./)?.[1];
        const projects = slug ? [] : await Project.find({ name: contains(q) }).select('_id').limit(200).lean();
        filter = slug ? { slug } : { $or: [{ slug: contains(q) }, { project: { $in: projects.map(p => p._id) } }] };
    }
    res.json(await describeApps(await Deployment.find(filter).sort({ updatedAt: -1 }).limit(PAGE).select(APP_FIELDS).lean()));
});

router.post('/apps/:slug/take-down', needsReason, async (req, res) => {
    const dep = await moderation.takeDown(io(req), req.params.slug, { by: req.user.id, reason: req.reason });
    if (!dep) return res.status(404).json({ msg: 'There is no such app, or it is already taken down' });
    res.json({ ok: true });
});

router.post('/apps/:slug/restore', async (req, res) => {
    const dep = await moderation.restore(io(req), req.params.slug, { by: req.user.id, reason: text(req.body?.reason, 300) });
    if (!dep) return res.status(404).json({ msg: 'This app is not taken down' });
    res.json({ ok: true });
});

// Without a search: who is blocked
router.get('/users', async (req, res) => {
    const q = text(req.query.q, 200);
    const filter = q ? { $or: [{ username: contains(q) }, { email: contains(q) }] } : { 'blocked.at': { $exists: true } };
    const users = await User.find(filter).select('username email createdAt +blocked +isAdmin').sort({ createdAt: -1 }).limit(PAGE).lean();
    res.json(users.map(u => ({
        _id: u._id, username: u.username, email: u.email, createdAt: u.createdAt, isAdmin: !!u.isAdmin,
        blocked: u.blocked ? { at: u.blocked.at, reason: u.blocked.reason } : null
    })));
});

const validUser = (req, res, next) => (isValidId(req.params.id) ? next() : res.status(404).json({ msg: 'No such account' }));

router.post('/users/:id/block', validUser, needsReason, async (req, res) => {
    const user = await moderation.block(io(req), req.params.id, { by: req.user.id, reason: req.reason, apps: req.body.apps !== false });
    if (!user) return res.status(409).json({ msg: 'This account does not exist, is already blocked, or belongs to an admin' });
    res.json({ ok: true });
});

router.post('/users/:id/unblock', validUser, async (req, res) => {
    const user = await moderation.unblock(io(req), req.params.id, { by: req.user.id, reason: text(req.body?.reason, 300) });
    if (!user) return res.status(404).json({ msg: 'This account is not blocked' });
    res.json({ ok: true });
});

router.get('/log', async (req, res) => {
    const rows = await ModerationAction.find().sort({ at: -1 }).limit(100).populate('by', 'username').lean();
    res.json(rows.map(r => ({ _id: r._id, action: r.action, target: r.target, reason: r.reason, at: r.at, by: r.by?.username || 'deleted account' })));
});

module.exports = router;
