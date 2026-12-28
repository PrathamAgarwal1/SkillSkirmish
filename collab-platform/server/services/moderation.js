// services/moderation.js — blocking accounts and taking down published apps.
//
// The database is changed first, because that is what stops the harm. Things on the live server
// (containers, sandboxes) are stopped after that. If it can't be reached, the app stays closed.
const Deployment = require('../models/Deployment');
const ModerationAction = require('../models/ModerationAction');
const Notification = require('../models/Notification');
const Project = require('../models/Project');
const Report = require('../models/Report');
const Room = require('../models/Room');
const User = require('../models/User');
const { ask } = require('../utils/cluster');
const { refresh } = require('../utils/blocked');
const { emitToUser, userRoom } = require('../realtime/users');

const record = (action, by, fields) => ModerationAction.create({ action, by, ...fields });

const activeVersion = (dep) => dep.versions.find(v => v.number === dep.activeVersion);
/** Who put the current version online. */
const publisherOf = (dep) => activeVersion(dep)?.createdBy || dep.versions.at(-1)?.createdBy || null;

/** For what is worth trying, but must not undo or hold up the rest. */
const attempt = async (what, work) => {
    try { await work(); } catch (err) { console.error(`[moderation] ${what}:`, err.message); }
};

const tell = (io, userId, message) => attempt('notify', async () => {
    if (!userId) return;
    const note = await Notification.create({ user: userId, message, type: 'info' });
    emitToUser(io, userId, 'new-notification', note);
});

/** Returns the deployment, or null when there is none that isn't already taken down. */
const takeDown = async (io, slug, { by, reason, withAccount = false }) => {
    const dep = await Deployment.findOneAndUpdate(
        { slug, 'takenDown.at': null },
        { $set: { takenDown: { at: new Date(), reason, by, withAccount } } },
        { new: true }
    );
    if (!dep) return null;
    if (activeVersion(dep)?.kind === 'server') await attempt(`stop ${slug}`, () => ask(io, 'deployment:halt', dep.project));
    await Report.updateMany({ slug, status: 'open' }, { $set: { status: 'upheld', closedAt: new Date() } });
    await record('take-down', by, { slug, target: slug, reason });
    if (!withAccount) await tell(io, publisherOf(dep), `Your app "${slug}" was taken down: ${reason}`);
    return dep;
};

const restore = async (io, slug, { by, reason = '' }) => {
    const dep = await Deployment.findOneAndUpdate({ slug, 'takenDown.at': { $ne: null } }, { $unset: { takenDown: 1 } }, { new: true });
    if (!dep) return null;
    if (dep.status === 'live' && activeVersion(dep)?.kind === 'server') {
        await attempt(`start ${slug}`, () => ask(io, 'deployment:resume', dep.project));
    }
    await record('restore', by, { slug, target: slug, reason });
    await tell(io, publisherOf(dep), `Your app "${slug}" is available again.`);
    return dep;
};

/** Returns the account, or null when it doesn't exist, is an admin's, or is already blocked. */
const block = async (io, userId, { by, reason, apps = true }) => {
    const user = await User.findOneAndUpdate(
        { _id: userId, isAdmin: { $ne: true }, 'blocked.at': { $exists: false } },
        { $set: { blocked: { at: new Date(), reason, by } } },
        { new: true }
    );
    if (!user) return null;
    await refresh();
    await record('block', by, { user: user._id, target: user.username, reason });

    // Tokens are refused from here on. What is already open has to be closed.
    emitToUser(io, user.id, 'account-blocked', { reason });
    io?.in(userRoom(user.id)).disconnectSockets(true);

    if (apps) {
        const deps = await Deployment.find({ 'versions.createdBy': user._id, 'takenDown.at': null });
        for (const dep of deps.filter(d => String(publisherOf(d)) === user.id)) {
            await takeDown(io, dep.slug, { by, reason, withAccount: true });
        }
    }
    const rooms = await Room.find({ owner: user._id }).distinct('_id');
    for (const id of await Project.find({ room: { $in: rooms } }).distinct('_id')) {
        await attempt(`stop project ${id}`, () => ask(io, 'project:stop', id));
    }
    return user;
};

/** Also brings back the apps that were taken down because of the block, but no others. */
const unblock = async (io, userId, { by, reason = '' }) => {
    const user = await User.findOneAndUpdate({ _id: userId, 'blocked.at': { $exists: true } }, { $unset: { blocked: 1 } }, { new: true });
    if (!user) return null;
    await refresh();
    await record('unblock', by, { user: user._id, target: user.username, reason });
    const deps = await Deployment.find({ 'versions.createdBy': user._id, 'takenDown.withAccount': true });
    for (const dep of deps.filter(d => String(publisherOf(d)) === user.id)) await restore(io, dep.slug, { by, reason });
    return user;
};

const dismissReports = async (slug, { by, reason = '' }) => {
    const { modifiedCount } = await Report.updateMany({ slug, status: 'open' }, { $set: { status: 'dismissed', closedAt: new Date() } });
    if (modifiedCount) await record('dismiss-reports', by, { slug, target: slug, reason });
    return modifiedCount;
};

/** A new or changed report. Admins hear about the first one of an app, not about every one. */
const report = async (io, slug, { reporter, reason, details }) => {
    const first = !(await Report.exists({ slug, status: 'open' }));
    await Report.updateOne(
        { slug, reporter },
        { $set: { reason, details, status: 'open', at: new Date() }, $unset: { closedAt: 1 } },
        { upsert: true, runValidators: true }
    );
    if (!first) return;
    for (const admin of await User.find({ isAdmin: true }).select('_id').lean()) {
        await attempt('notify', async () => {
            const note = await Notification.create({ user: admin._id, message: `The app "${slug}" was reported (${reason})`, type: 'info', link: '/admin' });
            emitToUser(io, admin._id, 'new-notification', note);
        });
    }
};

module.exports = { takeDown, restore, block, unblock, dismissReports, report, publisherOf };
