// utils/textSearch.js — finds text in a project's files.
const File = require('../models/File');

const MAX_MATCHES = 300;
const PREVIEW = 160; // characters shown around a match

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches in one text: [{ line, column, preview, at }], `at` being the match's place in the preview. */
const matchesIn = (content, query, { matchCase = false, limit = MAX_MATCHES } = {}) => {
    const needle = matchCase ? query : query.toLowerCase();
    const found = [];
    const lines = content.split('\n');
    for (let i = 0; i < lines.length && found.length < limit; i++) {
        const line = lines[i].replace(/\r$/, '');
        const hay = matchCase ? line : line.toLowerCase();
        for (let at = hay.indexOf(needle); at >= 0 && found.length < limit; at = hay.indexOf(needle, at + needle.length)) {
            // Minified files have lines of a million characters: only send the part around the match
            const from = Math.max(0, at - 40);
            const raw = line.slice(from, from + PREVIEW);
            const preview = raw.trimStart();
            found.push({ line: i + 1, column: at + 1, preview, at: at - from - (raw.length - preview.length) });
        }
    }
    return found;
};

/** { files: [{ fileId, path, matches }], total, more } */
const searchProject = async (projectId, query, { matchCase = false } = {}) => {
    // The database picks the files, so only those with a match are loaded
    const cursor = File.find({
        project: projectId,
        isFolder: { $ne: true },
        content: { $regex: escapeRegex(query), $options: matchCase ? '' : 'i' }
    }).select('path content').sort({ path: 1 }).lean().cursor();

    const files = [];
    let total = 0;
    for await (const file of cursor) {
        if (total >= MAX_MATCHES) {
            await cursor.close();
            return { files, total, more: true };
        }
        const matches = matchesIn(file.content, query, { matchCase, limit: MAX_MATCHES - total });
        if (!matches.length) continue;
        total += matches.length;
        files.push({ fileId: file._id, path: file.path, matches });
    }
    return { files, total, more: total >= MAX_MATCHES };
};

module.exports = { searchProject, matchesIn };
