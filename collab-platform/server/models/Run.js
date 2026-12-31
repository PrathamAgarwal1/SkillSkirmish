// models/Run.js — one time somebody ran a project, a file or its tests (utils/runHistory.js).
const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const RunSchema = new Schema({
    project: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    kind: { type: String, enum: ['project', 'file', 'tests'], required: true },
    label: { type: String, default: '' },   // "npm run dev", "main.py"
    target: { type: String, default: '' },  // the run target or file, to run it again
    outcome: { type: String, enum: ['ok', 'failed', 'stopped'], required: true },
    exitCode: { type: Number, default: null },
    durationMs: { type: Number, default: 0 },
    output: { type: String, default: '' },  // the end of it
    tests: {
        type: [{ _id: false, name: String, suite: String, file: String, line: Number, status: String, ms: Number, message: String }],
        default: undefined
    },
    at: { type: Date, default: Date.now }
});

RunSchema.index({ project: 1, at: -1 });
RunSchema.index({ at: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

module.exports = mongoose.model('Run', RunSchema);
