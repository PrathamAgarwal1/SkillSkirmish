// models/Report.js — somebody says that a published app is harmful. One per person and app.
const mongoose = require('mongoose');
const { Schema } = mongoose;

const REASONS = ['phishing', 'malware', 'abuse', 'copyright', 'other'];

const ReportSchema = new Schema({
    slug: { type: String, required: true },
    reporter: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reason: { type: String, enum: REASONS, required: true },
    details: { type: String, default: '', maxlength: 1000 },
    status: { type: String, enum: ['open', 'upheld', 'dismissed'], default: 'open' },
    at: { type: Date, default: Date.now },
    closedAt: Date
});

ReportSchema.index({ slug: 1, reporter: 1 }, { unique: true });
ReportSchema.index({ status: 1, at: -1 });
// Who reported whom isn't kept for longer than needed
ReportSchema.index({ closedAt: 1 }, { expireAfterSeconds: 365 * 24 * 60 * 60 });

module.exports = mongoose.model('Report', ReportSchema);
module.exports.REASONS = REASONS;
