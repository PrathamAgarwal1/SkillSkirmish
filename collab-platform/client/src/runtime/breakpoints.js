// runtime/breakpoints.js — where the debugger stops. A breakpoint is { line, condition }.

const newLines = (text) => text.split('\n').length - 1;

/**
 * Moves breakpoints along when somebody edits the file, so that they stay on the same code.
 * `changes` is what Monaco reports: { range, text }. `lineCount` is how many lines there were before.
 */
export const shiftBreakpoints = (points, changes, lineCount) => {
    let result = points;
    // From the end of the file to the start: a change doesn't move what is above it
    const ordered = [...changes].sort((a, b) => b.range.startLineNumber - a.range.startLineNumber || b.range.startColumn - a.range.startColumn);
    for (const { range, text } of ordered) {
        const { startLineNumber: start, startColumn, endLineNumber: end, endColumn } = range;
        // The whole text was replaced (the file was loaded again), which says nothing about the lines
        if (start === 1 && startColumn === 1 && end >= lineCount && lineCount > 1) continue;
        const added = newLines(text);
        if (!added && start === end) continue;
        result = result.flatMap((point) => {
            const { line } = point;
            if (line < start) return [point];
            if (line > end) return [{ ...point, line: line + added - (end - start) }];
            // Everything before the end of the change is new. The rest of the last line is still there.
            if (line === end && endColumn === 1 && (startColumn === 1 || end > start)) return [{ ...point, line: start + added }];
            return line === start ? [point] : [];
        });
    }
    // Two breakpoints can end up on one line
    return result === points ? points : result.filter((p, i) => result.findIndex(q => q.line === p.line) === i);
};

/** Puts breakpoints where the debugger says they can stop. `moved` is a list of [asked, actual line or null]. */
export const moveBreakpoints = (points, moved) => {
    const to = new Map(moved);
    const result = points.flatMap(p => (!to.has(p.line) ? [p] : to.get(p.line) ? [{ ...p, line: to.get(p.line) }] : []));
    return result.filter((p, i) => result.findIndex(q => q.line === p.line) === i);
};

export const toggleBreakpoint = (points, line) => (points.some(p => p.line === line)
    ? points.filter(p => p.line !== line)
    : [...points, { line, condition: '' }].sort((a, b) => a.line - b.line));

const key = (projectId) => `breakpoints:${projectId}`;

export const loadBreakpoints = (projectId) => {
    try { return JSON.parse(localStorage.getItem(key(projectId))) || {}; } catch { return {}; }
};

export const saveBreakpoints = (projectId, all) => {
    try { localStorage.setItem(key(projectId), JSON.stringify(all)); } catch { /* full or blocked: they last until the page closes */ }
};
