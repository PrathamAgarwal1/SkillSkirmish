import React, { useCallback, useState } from 'react';
import './DebugPanel.css';

const WHY = { step: 'Paused', breakpoint: 'Paused at a breakpoint', error: 'The program crashed here' };

/** One variable. Lists, dicts and objects open to show what is inside. */
const Variable = ({ item, ask }) => {
    const [inside, setInside] = useState(null);
    const [open, setOpen] = useState(false);
    const canOpen = item.ref !== undefined;

    const toggle = async () => {
        setOpen(!open);
        if (!inside) setInside(await ask({ cmd: 'children', ref: item.ref }).then(a => a.value || []));
    };

    const text = (
        <>
            <span className="dbg-arrow" aria-hidden="true">{canOpen ? (open ? '▾' : '▸') : ''}</span>
            {item.name && <span className="dbg-name">{item.name}</span>}
            <span className="dbg-value" title={`${item.type}: ${item.text}`}>{item.text}</span>
        </>
    );
    return (
        <li>
            {canOpen ? <button className="dbg-var" aria-expanded={open} onClick={toggle}>{text}</button> : <div className="dbg-var">{text}</div>}
            {open && inside && (
                <ul>
                    {inside.map((child, i) => <Variable key={i} item={child} ask={ask} />)}
                    {inside.length === 100 && <li className="dbg-note">Only the first 100 are shown</li>}
                </ul>
            )}
        </li>
    );
};

/** Type Python, see the answer in the paused program. */
const Ask = ({ frame, ask, onChanged }) => {
    const [text, setText] = useState('');
    const [answers, setAnswers] = useState([]);

    const submit = async (e) => {
        e.preventDefault();
        if (!text.trim()) return;
        const answer = await ask({ cmd: 'eval', frame, text });
        setAnswers(list => [...list.slice(-19), { text, ...answer }]);
        setText('');
        onChanged();
    };

    return (
        <section>
            <h4>Try something</h4>
            {answers.map((a, i) => (
                <div key={i} className="dbg-answer">
                    <div className="dbg-asked">{a.text}</div>
                    {a.error ? <div className="dbg-error">{a.error}</div> : <ul className="dbg-vars"><Variable item={a.value} ask={ask} /></ul>}
                </div>
            ))}
            <form onSubmit={submit}>
                <input value={text} onChange={(e) => setText(e.target.value)} placeholder="len(items), or total = 5" aria-label="Python to try in the paused program" spellCheck={false} />
            </form>
        </section>
    );
};

/** Shown while a program is being debugged: what to do next, how it got here, and all variables. */
const DebugPanel = ({ dbg, onStop, onOpen }) => {
    const { session, selected, setSelected, send, ask } = dbg;
    const [changed, setChanged] = useState({}); // variables after something was tried: { pause, frame, vars }
    const paused = session.status === 'paused';
    const crashed = session.reason === 'error';
    const frame = session.frames[selected];

    const refresh = useCallback(async () => {
        const { value } = await ask({ cmd: 'variables', frame: selected });
        if (value) setChanged({ pause: session, frame: selected, vars: value });
    }, [ask, selected, session]);

    const vars = changed.pause === session && changed.frame === selected ? changed.vars : frame?.vars;
    const step = (cmd, label, title, disabled = !paused || crashed) => (
        <button onClick={() => send(cmd)} disabled={disabled} title={title} aria-label={title}>{label}</button>
    );

    return (
        <div className="ide-window dbg" style={{ flex: 1 }}>
            <div className="window-header">
                <h3><span className="window-title-icon">🐞</span>Debugger</h3>
                <div className="dbg-steps">
                    {paused
                        ? step('continue', crashed ? '✓ Done' : '▶', crashed ? 'End the program' : 'Go on until the next breakpoint (F8)', false)
                        : step('pause', '⏸', 'Pause where the program is now', session.status !== 'running')}
                    {step('over', '↷', 'Next line (F10)')}
                    {step('in', '↓', 'Go into the function (F11)')}
                    {step('out', '↑', 'Finish this function (Shift+F11)')}
                    <button onClick={onStop} title="Stop the program" aria-label="Stop the program">◼</button>
                </div>
            </div>
            <div className="window-content dbg-content">
                <p className={crashed ? 'dbg-error' : 'dbg-note'} role="status">
                    {!paused ? (session.status === 'starting' ? 'Starting…' : 'Running…')
                        : crashed ? `${WHY.error}: ${session.error}`
                            : session.reason.startsWith('condition') ? `Paused, because the breakpoint's ${session.reason}` : WHY[session.reason]}
                </p>
                {paused && frame && (
                    <>
                        <section>
                            <h4>Variables</h4>
                            {vars.length ? <ul className="dbg-vars" key={`${selected}:${frame.path}:${frame.line}`}>{vars.map(v => <Variable key={`${v.name}:${v.ref}`} item={v} ask={ask} />)}</ul> : <p className="dbg-note">None yet</p>}
                        </section>
                        <section>
                            <h4>How it got here</h4>
                            <ol className="dbg-stack">
                                {session.frames.map((f, i) => (
                                    <li key={i}>
                                        <button aria-current={i === selected} onClick={() => { setSelected(i); onOpen(f.path, f.line); }}>
                                            <span>{f.name === '<module>' ? 'main program' : f.name}</span><span>{f.path}:{f.line}</span>
                                        </button>
                                    </li>
                                ))}
                            </ol>
                        </section>
                        <Ask frame={selected} ask={ask} onChanged={refresh} />
                    </>
                )}
            </div>
        </div>
    );
};

export default DebugPanel;
