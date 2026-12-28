import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { socket } from '../../socket';
import TestList from './TestList';
import './RunsPanel.css';

const OUTCOMES = { ok: ['✓', 'Finished'], failed: ['✕', 'Failed'], stopped: ['◼', 'Stopped'] };

const duration = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
const time = (date) => {
    const d = new Date(date);
    return d.toDateString() === new Date().toDateString()
        ? d.toLocaleTimeString([], { timeStyle: 'short' })
        : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
};

/** What was run in this project, by whom, and how it ended. `initial`: a run to open right away. */
const RunsPanel = ({ projectId, initial, onRerun, onOpen, onFix, onClose }) => {
    const [runs, setRuns] = useState(null);
    const [shown, setShown] = useState(null);
    const [error, setError] = useState('');

    const open = useCallback((id) => axios.get(`/api/runs/${id}`)
        .then(res => { setShown(res.data); setError(''); })
        .catch(err => setError(err.response?.data?.msg || err.message)), []);

    useEffect(() => {
        axios.get(`/api/runs/project/${projectId}`).then(({ data }) => {
            setRuns(data);
            const first = initial || data[0]?.id;
            if (first) open(first);
        }).catch(err => setError(err.response?.data?.msg || err.message));
        const onRecorded = ({ projectId: pid, run }) => {
            if (pid === projectId) setRuns(list => [run, ...(list || []).filter(r => r.id !== run.id)]);
        };
        socket.on('run-recorded', onRecorded);
        return () => socket.off('run-recorded', onRecorded);
    }, [projectId, initial, open]);

    return (
        <div className="runs-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="runs-panel" role="dialog" aria-label="Past runs" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
                <header>
                    <h3>Past runs</h3>
                    {shown?.outcome === 'failed' && <button className="btn-secondary-ide" onClick={() => { onFix(shown); onClose(); }}>✨ Fix with AI</button>}
                    {shown && <button className="btn-primary-ide" onClick={() => { onRerun(shown); onClose(); }}>▶ Run again</button>}
                    <button className="btn-secondary-ide" onClick={onClose} aria-label="Close">✕</button>
                </header>
                {error && <p role="alert">{error}</p>}
                {runs && !runs.length && <p>Nothing has been run here yet. Every run from now on is kept for 30 days.</p>}
                <div className="runs-body">
                    <ul>
                        {(runs || []).map(run => (
                            <li key={run.id}>
                                <button aria-current={shown?.id === run.id} onClick={() => open(run.id)}>
                                    <span className={`runs-mark ${run.outcome}`} title={OUTCOMES[run.outcome][1]}>{OUTCOMES[run.outcome][0]}</span>
                                    <b>{run.label || run.kind}</b>
                                    <small>{time(run.at)} · {run.kind === 'tests' && run.failed + run.passed > 0 ? `${run.passed} of ${run.passed + run.failed} passed` : duration(run.durationMs)}{run.by ? ` · ${run.by}` : ''}</small>
                                </button>
                            </li>
                        ))}
                    </ul>
                    <section>
                        {shown && (
                            <>
                                <p className="runs-title">
                                    <span className={`runs-mark ${shown.outcome}`}>{OUTCOMES[shown.outcome][0]}</span> {OUTCOMES[shown.outcome][1]}
                                    {shown.outcome === 'failed' && shown.exitCode !== null ? ` with code ${shown.exitCode}` : ''} after {duration(shown.durationMs)}
                                </p>
                                {shown.tests?.length > 0 && <TestList tests={shown.tests} onOpen={(file, line) => { onOpen(file, line); onClose(); }} />}
                                <pre>{shown.output || 'It printed nothing.'}</pre>
                            </>
                        )}
                    </section>
                </div>
            </div>
        </div>
    );
};

export default RunsPanel;
