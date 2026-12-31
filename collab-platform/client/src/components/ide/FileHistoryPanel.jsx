import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { DiffEditor } from '../../editor';
import { useEditorTheme } from '../../utils/theme';
import './FileHistoryPanel.css';

const when = (date) => {
    const minutes = Math.round((Date.now() - new Date(date)) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    return new Date(date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
};

/** Earlier versions of a file next to what it is now. `getCurrent()` reads the editor. */
const FileHistoryPanel = ({ file, language, getCurrent, onRestore, onClose }) => {
    const theme = useEditorTheme();
    const [versions, setVersions] = useState(null);
    const [shown, setShown] = useState(null); // { id, content }
    const [current] = useState(getCurrent);
    const [error, setError] = useState('');

    const show = (id) => axios.get(`/api/files/${file._id}/versions/${id}`)
        .then(res => setShown({ id, content: res.data.content }))
        .catch(err => setError(err.response?.data?.msg || err.message));

    useEffect(() => {
        axios.get(`/api/files/${file._id}/versions`).then(({ data }) => {
            setVersions(data);
            // The newest is usually what is on screen already, so start with the one before it
            const first = data[1] || data[0];
            if (first) show(first.id);
        }).catch(err => setError(err.response?.data?.msg || err.message));
    }, [file._id]); // eslint-disable-line react-hooks/exhaustive-deps

    const same = shown && shown.content === current;
    return (
        <div className="history-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="history-panel" role="dialog" aria-label={`History of ${file.name}`} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
                <header>
                    <h3>History of {file.path}</h3>
                    <span>{shown ? (same ? 'The same as now' : 'Left: that version. Right: now.') : ''}</span>
                    <button className="btn-primary-ide" disabled={!shown || same} onClick={() => { onRestore(shown.content); onClose(); }}>Restore this version</button>
                    <button className="btn-secondary-ide" onClick={onClose} aria-label="Close">✕</button>
                </header>
                {error && <p role="alert">{error}</p>}
                {versions && !versions.length && <p>No earlier versions yet. One is kept each time somebody saves this file.</p>}
                <div className="history-body">
                    <ul>
                        {(versions || []).map(v => (
                            <li key={v.id}>
                                <button aria-current={shown?.id === v.id} onClick={() => show(v.id)}>
                                    <b>{when(v.at)}</b>
                                    <span>{v.by ? `${v.by}${v.note ? ` · ${v.note}` : ''}` : 'Before the first save'}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    <div className="history-diff">
                        {shown && (
                            <DiffEditor
                                height="100%" theme={theme} language={language} original={shown.content} modified={current}
                                options={{ readOnly: true, originalEditable: false, minimap: { enabled: false }, fontSize: 12, automaticLayout: true, scrollBeyondLastLine: false }}
                            />
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default FileHistoryPanel;
