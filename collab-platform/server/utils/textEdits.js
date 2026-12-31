// utils/textEdits.js — replaces exact pieces of text: [{ old, new }].
//
// Every `old` must be in the text exactly once. So an edit made for one version of a file can't land
// in the wrong place when somebody changed the file in the meantime: it fails instead.

const conflict = (message) => Object.assign(new Error(message), { status: 409 });

/** Returns { text, steps }: the new text, and the same change as [{ at, remove, insert }] in order. */
const applyEdits = (text, edits) => {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const withEol = (s) => s.replace(/\r?\n/g, eol);
    const steps = [];
    for (const edit of edits) {
        const old = withEol(edit.old);
        const at = old ? text.indexOf(old) : -1;
        if (at < 0) throw conflict(`This text is not in the file: ${JSON.stringify(edit.old.slice(0, 80))}`);
        if (text.indexOf(old, at + 1) >= 0) throw conflict(`This text is in the file more than once: ${JSON.stringify(edit.old.slice(0, 80))}`);
        const insert = withEol(edit.new);
        steps.push({ at, remove: old.length, insert });
        text = text.slice(0, at) + insert + text.slice(at + old.length);
    }
    return { text, steps };
};

/** [{ path, old, new }] -> Map(path -> [{ old, new }]), or null when it isn't a list of edits. */
const editsByFile = (edits, { maxEdits = 50, maxSize = 200000 } = {}) => {
    if (!Array.isArray(edits) || !edits.length || edits.length > maxEdits) return null;
    const files = new Map();
    for (const e of edits) {
        if (![e?.path, e?.old, e?.new].every(s => typeof s === 'string' && s.length <= maxSize)) return null;
        files.set(e.path, [...(files.get(e.path) || []), { old: e.old, new: e.new }]);
    }
    return files;
};

module.exports = { applyEdits, editsByFile };
