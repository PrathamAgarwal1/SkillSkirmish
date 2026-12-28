import React, { useState } from 'react';
import axios from 'axios';

const REASONS = [
    ['phishing', 'It asks for passwords or pretends to be somebody else'],
    ['malware', 'It tries to harm my device'],
    ['abuse', 'It is hateful, violent or sexual'],
    ['copyright', 'It uses somebody else\'s work'],
    ['other', 'Something else']
];

/** Tells the admins that a published app is harmful. */
const ReportModal = ({ app, onClose }) => {
    const [reason, setReason] = useState('');
    const [details, setDetails] = useState('');
    const [state, setState] = useState(''); // '', 'busy', 'sent'
    const [error, setError] = useState('');

    const send = async (e) => {
        e.preventDefault();
        setState('busy');
        setError('');
        try {
            await axios.post(`/api/apps/${app.slug}/report`, { reason, details });
            setState('sent');
        } catch (err) {
            setError(err.response?.data?.msg || err.message);
            setState('');
        }
    };

    return (
        <div className="ui-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <form className="ui-modal" role="dialog" aria-modal="true" aria-labelledby="report-title" onSubmit={send}>
                <h2 id="report-title">Report “{app.name}”</h2>
                {state === 'sent' ? (
                    <>
                        <p className="ui-muted" role="status">Thank you. An admin will look at it.</p>
                        <div className="ui-modal-actions"><button type="button" className="ui-btn primary" onClick={onClose}>Close</button></div>
                    </>
                ) : (
                    <>
                        <label className="ui-field">
                            <span>What is wrong?</span>
                            <select className="ui-input" value={reason} onChange={(e) => setReason(e.target.value)} required>
                                <option value="" disabled>Choose a reason</option>
                                {REASONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                            </select>
                        </label>
                        <label className="ui-field">
                            <span>Details (optional)</span>
                            <textarea className="ui-input" rows={3} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)} />
                        </label>
                        <p className="ui-muted ui-small">Only admins see who reported it.</p>
                        {error && <p className="ui-down" role="alert">{error}</p>}
                        <div className="ui-modal-actions">
                            <button type="button" className="ui-btn" onClick={onClose}>Cancel</button>
                            <button className="ui-btn primary" disabled={!reason || state === 'busy'}>{state === 'busy' ? 'Sending…' : 'Send report'}</button>
                        </div>
                    </>
                )}
            </form>
        </div>
    );
};

export default ReportModal;
