// models/Deployment.js — one per project: its public URL (slug) and deployed versions.
const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const VersionSchema = new Schema({
    number: { type: Number, required: true },
    // archived = pruned from disk to save space (only the newest versions are kept)
    status: { type: String, enum: ['building', 'ready', 'failed', 'archived'], default: 'building' },
    kind: { type: String, enum: ['static', 'server'] },
    // disk: files under DEPLOY_DIR (Docker mode); db: SiteFile documents (browser mode)
    storage: { type: String, enum: ['disk', 'db'], default: 'disk' },
    // what built it in browser mode, e.g. "Vite (in browser)"
    builder: String,
    envId: String,
    // static: folder (relative to the version dir) that is served; server: the start command
    sitePath: String,
    start: String,
    root: { type: String, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now },
    finishedAt: Date,
    error: String,
    log: [String]
}, { _id: false });

const DeploymentSchema = new Schema({
    project: { type: Schema.Types.ObjectId, ref: 'Project', required: true, unique: true },
    slug: { type: String, required: true, unique: true },
    status: { type: String, enum: ['idle', 'building', 'live', 'failed', 'stopped'], default: 'idle' },
    activeVersion: { type: Number, default: null },
    versions: [VersionSchema],
    // Public gallery: listed apps show up at /gallery; forkable ones let anyone copy the source
    gallery: {
        listed: { type: Boolean, default: false },
        forkable: { type: Boolean, default: false },
        description: { type: String, default: '', maxlength: 280 },
        listedBy: { type: Schema.Types.ObjectId, ref: 'User' },
        listedAt: Date
    },
    // Who may open the app: anyone with the link / the project's team + friends of visibilityOwner /
    // the project's team only (sandbox/appAccess.js)
    visibility: { type: String, enum: ['public', 'friends', 'private'], default: 'public' },
    visibilityOwner: { type: Schema.Types.ObjectId, ref: 'User' },
    // Set by an admin: nobody can open the app, and its team can't publish or delete it.
    // withAccount: taken down because its publisher was blocked, so it comes back with the account.
    takenDown: {
        at: Date,
        reason: String,
        by: { type: Schema.Types.ObjectId, ref: 'User' },
        withAccount: Boolean
    },
    views: { type: Number, default: 0 },
    likes: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    forks: { type: Number, default: 0 }
}, { timestamps: true });

DeploymentSchema.index({ 'gallery.listed': 1, status: 1 });
// Blocking an account: which apps did it publish?
DeploymentSchema.index({ 'versions.createdBy': 1 });

module.exports = mongoose.model('Deployment', DeploymentSchema);
