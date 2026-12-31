import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as python from '../../runtime/python';
import { loadBreakpoints, moveBreakpoints, saveBreakpoints, shiftBreakpoints, toggleBreakpoint } from '../../runtime/breakpoints';

const NONE = [];

/**
 * Breakpoints of the project, and the running debug session.
 * session: null | { status: 'starting' | 'running' | 'paused', frames, reason, error }
 */
export default function useDebugger({ projectId, onPause }) {
    const [breakpoints, setBreakpoints] = useState(() => loadBreakpoints(projectId)); // path -> [{ line, condition }]
    const [session, setSession] = useState(null);
    const [selected, setSelected] = useState(0); // the frame whose variables are shown
    const latest = useRef(breakpoints);
    const onPauseRef = useRef(onPause);
    useEffect(() => { onPauseRef.current = onPause; });

    const update = useCallback((path, change, tell = true) => {
        const before = latest.current[path] || NONE;
        const after = change(before);
        if (after === before) return;
        const all = { ...latest.current, [path]: after };
        if (!after.length) delete all[path];
        latest.current = all;
        setBreakpoints(all);
        saveBreakpoints(projectId, all);
        if (tell) python.debug({ cmd: 'breakpoints', breakpoints: all });
    }, [projectId]);

    useEffect(() => python.on('debug', (event) => {
        if (event.kind === 'moved') {
            for (const [path, moved] of Object.entries(event.breakpoints)) update(path, points => moveBreakpoints(points, moved), false);
        } else if (event.kind === 'running') {
            setSession({ status: 'running', frames: NONE });
        } else if (event.kind === 'paused') {
            setSelected(0);
            setSession({ status: 'paused', ...event });
            onPauseRef.current?.(event.frames[0]);
        }
    }), [update]);

    const actions = useMemo(() => ({
        toggle: (path, line) => update(path, points => toggleBreakpoint(points, line)),
        setCondition: (path, line, condition) => update(path, points => [...points.filter(p => p.line !== line), { line, condition }].sort((a, b) => a.line - b.line)),
        remove: (path, line) => update(path, points => points.filter(p => p.line !== line)),
        // The running program still has the old lines, so it isn't told
        edited: (path, changes, lineCount) => update(path, points => shiftBreakpoints(points, changes, lineCount), false),
        send: (cmd) => python.debug({ cmd }),
        ask: (command) => python.askDebugger(command)
    }), [update]);

    /** Runs `start(breakpoints)` as a debug session. */
    const run = useCallback(async (start) => {
        setSession({ status: 'starting', frames: NONE });
        try { await start(latest.current); } finally { setSession(null); }
    }, []);

    return { breakpoints, session, selected, setSelected, run, ...actions };
}
