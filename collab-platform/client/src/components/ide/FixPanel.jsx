import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { DiffEditor } from '../../editor';
import { useEditorTheme } from '../../utils/theme';
import { languageOf } from '../../utils/languages';
import './RunsPanel.css';

/** Shows what the AI would change to fix a failed run. Nothing changes before the user applies it. */
const FixPanel = ({ projectId, run, onApplied, onClose }) => {
    const theme = useEditorTheme();
    const [fix, setFix] = useState(null); // { explanation, files, edits }
    const [path, setPath] = useState(null);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState('');

    useEffect(() => {
        let gone = false;
        axios.post('/api/ai/fix', { runId: run.id }).then(({ data }) => {
            if (gone) return;
            setFix(data);
            setPath(data.files[0]?.path || null);
        }).catch(err => !gone && setError(err.response?.data?.msg || err.message)).finally(() => !gone && setBusy(false));
        return () => { gone = true; };
    }, [run.id]);

    const apply = async (again) => {
        setBusy(true);
        setError('');
        try {
            const { data } = await axios.post(`/api/files/project/${projectId}/edits`, { edits: fix.edits, note: 'AI fix' });
            onApplied(data.files, again);
            onClose();
        } catch (err) {
            setError(err.response?.data?.msg || err.message);
            setBusy(false);
        }
    };

    const shown = fix?.files.find(f => f.path === path);
    return (
        <div className="runs-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="runs-panel" role="dialog" aria-label="Fix with AI" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
                <header>
                    <h3>Fix {run.label} with AI</h3>
                    {fix?.files.length > 0 && (
                        <>
                            <button className="btn-secondary-ide" disabled={busy} onClick={() => apply(false)}>Apply</button>
                            <button className="btn-primary-ide" disabled={busy} onClick={() => apply(true)}>Apply and run again</button>
                        </>
                    )}
                    <button className="btn-secondary-ide" onClick={onClose} aria-label="Close">✕</button>
                </header>
                {error && <p role="alert">{error}</p>}
                {busy && !fix && <p role="status">Reading the output and the files it names…</p>}
                {fix && <p className="fix-explanation">{fix.explanation}</p>}
                {fix && !fix.files.length && <p>There is nothing to change in the code itself.</p>}
                {fix?.files.length > 1 && (
                    <div className="fix-files" role="tablist">
                        {fix.files.map(f => <button key={f.path} role="tab" aria-selected={f.path === path} onClick={() => setPath(f.path)}>{f.path}</button>)}
                    </div>
                )}
                {shown && (
                    <>
                        <p className="fix-legend">{shown.path} · left: now, right: after the fix. You can undo it from the file's history.</p>
                        <div className="fix-diff">
                            <DiffEditor
                                key={shown.path} height="100%" theme={theme} language={languageOf(shown.path)} original={shown.before} modified={shown.after}
                                options={{ readOnly: true, originalEditable: false, minimap: { enabled: false }, fontSize: 12, automaticLayout: true, scrollBeyondLastLine: false }}
                            />
                        </div>
                    </>
                )}
            </div>
        </div>
    );
};

export default FixPanel;
