// Finding files by typing a few letters: "wmj" finds "WindowManager.jsx".

/** How well `query` fits `path`: null if it doesn't, otherwise higher is better. */
export const fuzzyScore = (query, path) => {
    const q = query.toLowerCase().replace(/\s+/g, '');
    const text = path.toLowerCase();
    const nameStart = path.lastIndexOf('/') + 1;
    if (!q) return 0;

    // Typing the name itself, or part of it, always wins over letters found here and there
    const inName = text.indexOf(q, nameStart);
    if (inName >= 0) return 1000 - (inName - nameStart) * 5 - path.length / 100;
    const inPath = text.indexOf(q);
    if (inPath >= 0) return 500 - path.length / 100;

    let score = 0;
    let at = -1;
    for (const letter of q) {
        const next = text.indexOf(letter, at + 1);
        if (next < 0) return null;
        const startsWord = next === nameStart || /[/._-]/.test(path[next - 1] || '/') || (/[A-Z]/.test(path[next]) && !/[A-Z]/.test(path[next - 1]));
        score += (next === at + 1 ? 5 : 0) + (startsWord ? 8 : 0) + (next >= nameStart ? 2 : 0);
        at = next;
    }
    return score - path.length / 100;
};

/** The `limit` best matching files, best first. */
export const findFiles = (files, query, limit = 50) => files
    .map(file => ({ file, score: fuzzyScore(query, file.path) }))
    .filter(m => m.score !== null)
    .sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path))
    .slice(0, limit)
    .map(m => m.file);
