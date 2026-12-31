// utils/fileHistory.js — keeps the last versions of every file, so nobody loses work to a bad save.
const FileVersion = require('../models/FileVersion');

const KEEP = 50;                 // versions per file
const MAX_SIZE = 512 * 1024;     // larger files (data, bundles) aren't kept

/**
 * Call it after saving a file. `before` is the content the save replaced: it becomes the first version
 * of a file without history, so even the first save can be undone.
 */
const remember = async ({ file, before, userId, note = '' }) => {
    const { _id, project, content } = file;
    if (content.length > MAX_SIZE) return;

    const last = await FileVersion.findOne({ file: _id }).sort({ at: -1 }).lean();
    // Compare with the last version, not with the file: live edits are written to the file as people type
    if (last?.content === content) return;
    const now = Date.now();
    const versions = [];
    if (!last && before && before !== content && before.length <= MAX_SIZE) {
        versions.push({ file: _id, project, content: before, at: new Date(now - 1) });
    }
    versions.push({ file: _id, project, content, by: userId, note, at: new Date(now) });
    await FileVersion.insertMany(versions);

    const oldest = await FileVersion.findOne({ file: _id }).sort({ at: -1 }).skip(KEEP).select('at').lean();
    if (oldest) await FileVersion.deleteMany({ file: _id, at: { $lte: oldest.at } });
};

/** Newest first, without the contents. */
const list = async (fileId) => {
    const versions = await FileVersion.aggregate([
        { $match: { file: fileId } },
        { $sort: { at: -1 } },
        { $project: { at: 1, by: 1, note: 1, size: { $strLenCP: '$content' } } }
    ]);
    await FileVersion.populate(versions, { path: 'by', select: 'username' });
    return versions.map(v => ({ id: v._id, at: v.at, by: v.by?.username || null, note: v.note, size: v.size }));
};

const read = (fileId, versionId) => FileVersion.findOne({ _id: versionId, file: fileId }).select('content at').lean();

module.exports = { remember, list, read, KEEP };
