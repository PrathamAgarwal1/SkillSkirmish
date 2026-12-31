// models/ModerationAction.js — what admins did, to whom and why. Only ever added to.
const mongoose = require('mongoose');
const { Schema } = mongoose;

const ModerationActionSchema = new Schema({
    action: { type: String, enum: ['block', 'unblock', 'take-down', 'restore', 'dismiss-reports'], required: true },
    by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    slug: String,
    target: { type: String, required: true }, // the name at that time: accounts and apps can disappear
    reason: { type: String, default: '' },
    at: { type: Date, default: Date.now }
});

ModerationActionSchema.index({ at: -1 });

module.exports = mongoose.model('ModerationAction', ModerationActionSchema);
