// pages/AdminPage.jsx — for admins: reported apps, all apps and accounts, and what admins did.
// The server checks the rights on every request. This page only hides what wouldn't work anyway.
import React, { useCallback, useContext, useEffect, useState } from 'react';
import axios from 'axios';
import AuthContext from '../context/AuthContext';
import NotFound from '../components/layout/NotFound';
import { Loading } from '../components/layout/Friendly';

const TABS = [['reports', 'Reports'], ['apps', 'Apps'], ['users', 'Accounts'], ['log', 'History']];
const NOTHING = {
    reports: 'No open reports.', apps: 'No app is taken down. Search to find any app.',
    users: 'Nobody is blocked. Search to find any account.', log: 'Nothing has happened yet.'
};
const ACTIONS = { block: 'blocked', unblock: 'unblocked', 'take-down': 'took down', restore: 'restored', 'dismiss-reports': 'dismissed the reports of' };
const WRAP = { whiteSpace: 'normal', overflowWrap: 'anywhere' }; // reasons have to be readable in full
const when = (date) => new Date(date).toLocaleString();
const enc = encodeURIComponent;

/** Asks for the reason, which the affected person will read. */
const ReasonModal = ({ title, note, confirm, option, onConfirm, onClose }) => {
    const [reason, setReason] = useState('');
    const [checked, setChecked] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            await onConfirm(reason.trim(), checked);
            onClose();
        } catch (err) {
            setError(err.response?.data?.msg || err.message);
            setBusy(false);
        }
    };

    return (
        <div className="ui-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <form className="ui-modal" role="dialog" aria-modal="true" aria-labelledby="reason-title" onSubmit={submit}>
                <h2 id="reason-title">{title}</h2>
                <p className="ui-muted">{note}</p>
                <label className="ui-field">
                    <span>Reason (they will see it)</span>
                    <input className="ui-input" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} required autoFocus />
                </label>
                {option && <label className="ui-check"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> {option}</label>}
                {error && <p className="ui-down" role="alert">{error}</p>}
                <div className="ui-modal-actions">
                    <button type="button" className="ui-btn" onClick={onClose}>Cancel</button>
                    <button className="ui-btn primary" disabled={busy || reason.trim().length < 3}>{busy ? 'Working…' : confirm}</button>
                </div>
            </form>
        </div>
    );
};

const AppRow = ({ app, act, children }) => (
    <li className="ui-row">
        <div className="ui-row-main">
            <div className="ui-row-title">
                {app.name} {app.takenDown && <span className="ui-tag">taken down</span>} {app.visibility !== 'public' && <span className="ui-tag">{app.visibility}</span>}
            </div>
            <div className="ui-row-sub">
                {app.takenDown ? app.slug : <a href={app.url} target="_blank" rel="noreferrer noopener">{app.slug} ↗</a>}
                {app.publisher && <> · by {app.publisher.username}{app.publisher.blocked && ' (blocked)'}</>} · {app.views} views
            </div>
            {app.takenDown && <div className="ui-row-sub" style={WRAP}>{when(app.takenDown.at)}: {app.takenDown.reason}</div>}
            {children}
        </div>
        <div className="ui-row-end">
            {app.takenDown
                ? <button className="ui-btn" onClick={() => act.restore(app)}>Restore</button>
                : <button className="ui-btn" onClick={() => act.takeDown(app)}>Take down</button>}
            {app.publisher && !app.publisher.blocked && !app.publisher.isAdmin && (
                <button className="ui-btn" onClick={() => act.block(app.publisher)}>Block {app.publisher.username}</button>
            )}
        </div>
    </li>
);

const ReportRow = ({ item, act }) => {
    const said = (
        <>
            {item.reports.map((r, i) => (
                <div key={i} className="ui-row-sub" style={WRAP}><b>{r.reason}</b>{r.details && `: ${r.details}`} — {r.reporter}, {when(r.at)}</div>
            ))}
            {item.count > item.reports.length && <div className="ui-row-sub">and {item.count - item.reports.length} more</div>}
            <button className="ui-btn" style={{ marginTop: 8 }} onClick={() => act.dismiss(item)}>Dismiss {item.count === 1 ? 'the report' : `all ${item.count} reports`}</button>
        </>
    );
    if (item.app) return <AppRow app={item.app} act={act}>{said}</AppRow>;
    return <li className="ui-row"><div className="ui-row-main"><div className="ui-row-title">{item.slug} (deleted)</div>{said}</div></li>;
};

const UserRow = ({ user, act }) => (
    <li className="ui-row">
        <div className="ui-row-main">
            <div className="ui-row-title">{user.username} {user.isAdmin && <span className="ui-tag">admin</span>} {user.blocked && <span className="ui-tag">blocked</span>}</div>
            <div className="ui-row-sub">{user.email} · joined {new Date(user.createdAt).toLocaleDateString()}</div>
            {user.blocked && <div className="ui-row-sub" style={WRAP}>{when(user.blocked.at)}: {user.blocked.reason}</div>}
        </div>
        <div className="ui-row-end">
            {user.blocked
                ? <button className="ui-btn" onClick={() => act.unblock(user)}>Unblock</button>
                : !user.isAdmin && <button className="ui-btn" onClick={() => act.block(user)}>Block</button>}
        </div>
    </li>
);

const LogRow = ({ entry }) => (
    <li className="ui-row">
        <div className="ui-row-main">
            <div className="ui-row-title">{entry.by} {ACTIONS[entry.action] || entry.action} {entry.target}</div>
            {entry.reason && <div className="ui-row-sub" style={WRAP}>{entry.reason}</div>}
        </div>
        <div className="ui-row-end ui-muted ui-small">{when(entry.at)}</div>
    </li>
);

const AdminPage = () => {
    const { user } = useContext(AuthContext);
    const [tab, setTab] = useState('reports');
    const [query, setQuery] = useState('');
    const [data, setData] = useState(null); // { tab, rows }
    const [error, setError] = useState('');
    const [asking, setAsking] = useState(null); // props of the open ReasonModal
    const searchable = tab === 'apps' || tab === 'users';

    const load = useCallback(async (signal) => {
        try {
            const res = await axios.get(`/api/moderation/${tab}`, { signal, params: searchable && query.trim() ? { q: query.trim() } : {} });
            setData({ tab, rows: res.data });
            setError('');
        } catch (err) {
            if (!axios.isCancel(err)) setError(err.response?.data?.msg || err.message);
        }
    }, [tab, query, searchable]);

    useEffect(() => {
        if (!user?.isAdmin) return undefined;
        const controller = new AbortController(); // a slow answer to an older search must not win
        const timer = setTimeout(() => load(controller.signal), searchable && query ? 300 : 0);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [load, query, searchable, user?.isAdmin]);

    if (!user?.isAdmin) return <NotFound />;

    const post = async (url, body) => {
        await axios.post(`/api/moderation${url}`, body);
        await load();
    };
    const now = (url) => post(url).catch(err => setError(err.response?.data?.msg || err.message));
    const act = {
        takeDown: (app) => setAsking({
            title: `Take down “${app.name}”?`, confirm: 'Take down',
            note: 'Nobody can open it, and its team can\'t publish it again until you restore it.',
            onConfirm: (reason) => post(`/apps/${enc(app.slug)}/take-down`, { reason })
        }),
        block: (person) => setAsking({
            title: `Block ${person.username}?`, confirm: 'Block', option: 'Also take down the apps they published',
            note: 'They are signed out everywhere and can\'t sign in again. Programs in their rooms are stopped.',
            onConfirm: (reason, apps) => post(`/users/${person._id}/block`, { reason, apps })
        }),
        restore: (app) => now(`/apps/${enc(app.slug)}/restore`),
        unblock: (person) => now(`/users/${person._id}/unblock`),
        dismiss: (item) => now(`/reports/${enc(item.slug)}/dismiss`)
    };
    const rows = data?.tab === tab ? data.rows : null;

    return (
        <div className="ui-page">
            <h1>Moderation</h1>
            <div className="ui-tabs" role="tablist" aria-label="Moderation">
                {TABS.map(([id, label]) => (
                    <button key={id} role="tab" aria-selected={tab === id} className={`ui-tab ${tab === id ? 'active' : ''}`} onClick={() => { setTab(id); setQuery(''); }}>{label}</button>
                ))}
            </div>
            {searchable && (
                <input
                    type="search" className="ui-input" value={query} onChange={(e) => setQuery(e.target.value)}
                    placeholder={tab === 'apps' ? 'Name, or the address of the app' : 'Username or email'}
                    aria-label={tab === 'apps' ? 'Search apps' : 'Search accounts'}
                />
            )}
            {error && <p className="ui-down" role="alert">{error}</p>}
            {!rows && !error && <Loading what="Loading" />}
            {rows?.length === 0 && <p className="ui-muted">{searchable && query.trim() ? 'Nothing found.' : NOTHING[tab]}</p>}
            {rows?.length > 0 && (
                <ul className="ui-list">
                    {tab === 'reports' && rows.map(r => <ReportRow key={r.slug} item={r} act={act} />)}
                    {tab === 'apps' && rows.map(a => <AppRow key={a.slug} app={a} act={act} />)}
                    {tab === 'users' && rows.map(u => <UserRow key={u._id} user={u} act={act} />)}
                    {tab === 'log' && rows.map(e => <LogRow key={e._id} entry={e} />)}
                </ul>
            )}
            {asking && <ReasonModal {...asking} onClose={() => setAsking(null)} />}
        </div>
    );
};

export default AdminPage;
