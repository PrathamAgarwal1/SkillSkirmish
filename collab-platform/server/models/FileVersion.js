// models/FileVersion.js — what a file looked like each time somebody saved it (utils/fileHistory.js).
const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const FileVersionSchema = new Schema({
    file: { type: Schema.Types.ObjectId, ref: 'File', required: true },
    project: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
    content: { type: String, default: '' },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null }, // null: before history was kept
    note: { type: String, default: '' },
    at: { type: Date, default: Date.now }
});

FileVersionSchema.index({ file: 1, at: -1 });
FileVersionSchema.index({ project: 1 });
FileVersionSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 }); // MongoDB deletes old ones by itself

module.exports = mongoose.model('FileVersion', FileVersionSchema);
