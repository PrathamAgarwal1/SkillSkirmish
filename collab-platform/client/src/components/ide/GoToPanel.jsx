import React, { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { findFiles } from '../../utils/fuzzy.js';
import './GoToPanel.css';

const MODES = {
    files: { title: 'Go to file', placeholder: 'Type a few letters of a file name', keys: 'Ctrl+P' },
    text: { title: 'Search in all files', placeholder: 'Find text in the project', keys: 'Ctrl+Shift+F' }
};

/** All files in the explorer's tree, as a flat list. */
const flatten = (nodes) => nodes.flatMap(n => (n.type === 'folder' ? flatten(n.children || []) : [n]));

const Preview = ({ match, length }) => (
    <code className="goto-preview">
        {match.preview.slice(0, match.at)}
        <mark>{match.preview.slice(match.at, match.at + length)}</mark>
        {match.preview.slice(match.at + length)}
    </code>
);

/** Finds files by name (Ctrl+P) and text in files (Ctrl+Shift+F). `onOpen(path, line, column)`. */
const GoToPanel = ({ projectId, files, mode, onMode, onOpen, onClose }) => {
    const [query, setQuery] = useState('');
    const [matchCase, setMatchCase] = useState(false);
    const [found, setFound] = useState(null); // the answer for a text search
    const [error, setError] = useState('');
    const [selected, setSelected] = useState(0);
    const inputRef = useRef(null);
    const listRef = useRef(null);

    useEffect(() => { inputRef.current?.focus(); inputRef.current?.select(); }, [mode]);

    // Text search: ask the server a moment after the last key, and drop answers that come too late
    useEffect(() => {
        setFound(null);
        setError('');
        if (mode !== 'text' || query.trim().length < 2) return undefined;
        const request = new AbortController();
        const timer = setTimeout(() => {
            axios.get(`/api/files/project/${projectId}/search`, { params: { q: query, case: matchCase ? 1 : 0 }, signal: request.signal })
                .then(res => setFound({ ...res.data, length: query.length }))
                .catch(err => { if (!axios.isCancel(err)) setError(err.response?.data?.msg || err.message); });
        }, 250);
        return () => { clearTimeout(timer); request.abort(); };
    }, [mode, query, matchCase, projectId]);

    const rows = useMemo(() => {
        if (mode === 'files') return findFiles(flatten(files), query).map(f => ({ key: f.path, path: f.path }));
        return (found?.files || []).flatMap(f => f.matches.map((m, i) => ({
            key: `${f.path}:${m.line}:${m.column}`, path: f.path, line: m.line, column: m.column, match: m, first: i === 0, count: f.matches.length
        })));
    }, [mode, files, query, found]);

    useEffect(() => setSelected(0), [rows]);
    useEffect(() => { listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [selected]);

    const open = (row) => {
        if (!row) return;
        onOpen(row.path, row.line, row.column);
        onClose();
    };

    const onKeyDown = (e) => {
        if (e.key === 'Escape') onClose();
        else if (e.key === 'Enter') open(rows[selected]);
        else if (e.key === 'ArrowDown') setSelected(s => Math.min(s + 1, rows.length - 1));
        else if (e.key === 'ArrowUp') setSelected(s => Math.max(s - 1, 0));
        else return;
        e.preventDefault();
    };

    const hint = error
        || (mode === 'files' ? (rows.length ? '' : 'No file with that name')
            : query.trim().length < 2 ? 'Type at least 2 characters'
                : !found ? 'Searching…'
                    : !found.total ? 'Nothing found'
                        : `${found.total}${found.more ? '+' : ''} in ${found.files.length} file${found.files.length === 1 ? '' : 's'}`);

    return (
        <div className="goto-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="goto-panel" role="dialog" aria-label={MODES[mode].title} onKeyDown={onKeyDown}>
                <div className="goto-tabs" role="tablist">
                    {Object.entries(MODES).map(([id, m]) => (
                        <button key={id} role="tab" aria-selected={mode === id} onClick={() => onMode(id)}>{m.title} <kbd>{m.keys}</kbd></button>
                    ))}
                </div>
                <div className="goto-query">
                    <input ref={inputRef} value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} placeholder={MODES[mode].placeholder} aria-label={MODES[mode].title} spellCheck={false} />
                    {mode === 'text' && (
                        <button aria-pressed={matchCase} onClick={() => setMatchCase(v => !v)} title="Match upper and lower case">Aa</button>
                    )}
                </div>
                {hint && <p className="goto-hint" role="status">{hint}</p>}
                <ul className="goto-results" role="listbox" aria-label="Results" ref={listRef}>
                    {rows.map((row, i) => (
                        <React.Fragment key={row.key}>
                            {row.first && <li className="goto-file" role="presentation">{row.path} <span>{row.count}</span></li>}
                            <li role="option" aria-selected={i === selected} onMouseMove={() => setSelected(i)} onClick={() => open(row)}>
                                {row.match
                                    ? <><span className="goto-line">{row.line}</span><Preview match={row.match} length={found.length} /></>
                                    : <><b>{row.path.split('/').pop()}</b> <span className="goto-folder">{row.path.split('/').slice(0, -1).join('/')}</span></>}
                            </li>
                        </React.Fragment>
                    ))}
                </ul>
            </div>
        </div>
    );
};

export default GoToPanel;
