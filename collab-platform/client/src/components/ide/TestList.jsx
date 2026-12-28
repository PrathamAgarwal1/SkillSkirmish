import React from 'react';

const MARKS = { passed: '✓', failed: '✕', skipped: '○' };
const ORDER = { failed: 0, passed: 1, skipped: 2 };

/** Test results, grouped by file, with the failed ones first. */
const TestList = ({ tests, onOpen }) => {
    const files = new Map();
    for (const t of [...tests].sort((a, b) => ORDER[a.status] - ORDER[b.status])) {
        const key = t.file || t.suite;
        files.set(key, [...(files.get(key) || []), t]);
    }
    return (
        <div className="test-list">
            {[...files].map(([file, list]) => (
                <section key={file}>
                    {file && <h4>{file}</h4>}
                    {list.map((t, i) => (
                        <details key={i} open={t.status === 'failed'}>
                            <summary>
                                <span className={`test-mark ${t.status}`} title={t.status}>{MARKS[t.status]}</span>
                                <span>{t.suite && t.suite !== file && <small>{t.suite} › </small>}{t.name}</span>
                                <small>{t.status === 'skipped' ? 'skipped' : `${t.ms} ms`}</small>
                                {t.file && onOpen && (
                                    <button onClick={(e) => { e.preventDefault(); onOpen(t.file, t.line || undefined); }}>Open{t.line ? ` line ${t.line}` : ''}</button>
                                )}
                            </summary>
                            {t.message && <pre>{t.message}</pre>}
                        </details>
                    ))}
                </section>
            ))}
        </div>
    );
};

export default TestList;
