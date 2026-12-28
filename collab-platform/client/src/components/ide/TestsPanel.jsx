import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { socket } from '../../socket';
import TestList from './TestList';
import './RunsPanel.css';

/** Runs the project's tests and shows which ones passed. `onRun(suite)` starts them. */
const TestsPanel = ({ projectId, onRun, onOpen, onClose }) => {
    const [suites, setSuites] = useState(null);
    const [suite, setSuite] = useState(null);
    const [run, setRun] = useState(null);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState('');

    const show = useCallback((id) => axios.get(`/api/runs/${id}`).then(res => setRun(res.data)).catch(err => setError(err.message)), []);

    useEffect(() => {
        axios.get(`/api/execute/tests/${projectId}`).then(({ data }) => {
            setSuites(data.suites);
            setSuite(data.suites[0] || null);
        }).catch(err => setError(err.response?.data?.message || err.message));
        axios.get(`/api/runs/project/${projectId}`).then(({ data }) => {
            const last = data.find(r => r.kind === 'tests');
            if (last) show(last.id);
        }).catch(() => {});
        // Also when a teammate ran them
        const onRecorded = ({ projectId: pid, run: recorded }) => {
            if (pid !== projectId || recorded.kind !== 'tests') return;
            setRunning(false);
            show(recorded.id);
        };
        socket.on('run-recorded', onRecorded);
        return () => socket.off('run-recorded', onRecorded);
    }, [projectId, show]);

    const start = async () => {
        setRunning(true);
        setError('');
        const res = await onRun(suite);
        if (res?.success === false) {
            setRunning(false);
            setError(res.message);
        }
    };

    return (
        <div className="runs-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="runs-panel" role="dialog" aria-label="Tests" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
                <header>
                    <h3>Tests</h3>
                    {suites?.length > 1 && (
                        <select value={suite.id} onChange={(e) => setSuite(suites.find(s => s.id === e.target.value))} aria-label="Which tests">
                            {suites.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                        </select>
                    )}
                    {suite && <button className="btn-primary-ide" disabled={running} onClick={start}>{running ? 'Running…' : `▶ Run ${suite.label}`}</button>}
                    <button className="btn-secondary-ide" onClick={onClose} aria-label="Close">✕</button>
                </header>
                {error && <p role="alert">{error}</p>}
                {suites && !suites.length && (
                    <p>
                        No tests yet. Add a file such as <code>sum.test.js</code> (JavaScript), <code>test_sum.py</code> (Python)
                        or <code>sum_test.go</code> (Go), and it will show up here. Vitest and Jest work too.
                    </p>
                )}
                {running && !run && <p role="status">Running. The output is in the terminal, and the results will show up here.</p>}
                {run && (
                    <div className="tests-body" aria-busy={running}>
                        <p className="runs-title" role="status">
                            <span className="test-mark passed">{run.passed ?? 0} passed</span>
                            <span className="test-mark failed">{run.failed ?? 0} failed</span>
                            {run.skipped > 0 && <span className="test-mark skipped">{run.skipped} skipped</span>}
                            <small>{run.label} · {new Date(run.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}{run.by ? ` · ${run.by}` : ''}</small>
                        </p>
                        {run.tests?.length
                            ? <TestList tests={run.tests} onOpen={(file, line) => { onOpen(file, line); onClose(); }} />
                            : <pre>{run.output || 'The tests gave no results.'}</pre>}
                    </div>
                )}
            </div>
        </div>
    );
};

export default TestsPanel;
