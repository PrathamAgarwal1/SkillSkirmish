// utils/testResults.js — turns what test programs write into one simple list:
// [{ name, suite, file, line, status: 'passed' | 'failed' | 'skipped', ms, message }]
const MAX_TESTS = 500;
const MAX_MESSAGE = 4000;

// Colours. XML can't hold the escape character, so pytest writes it as "#x1B"
const stripAnsi = (s) => s.replace(/(?:\u001b|#x1B)\[[0-9;]*m/g, '');

const unescapeXml = (s) => s
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const attributes = (tag) => Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    // Node 22 escapes the quotes in names twice
    .map(m => [m[1], unescapeXml(m[2] ?? m[3]).replace(/&quot;/g, '"')]));

/** JUnit XML: Node's test runner and pytest. */
const parseJUnit = (xml) => {
    const tests = [];
    const suites = [];
    const tokens = /<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)(testsuite|testcase|failure|error|skipped)\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
    let test = null;
    let inside = null; // { attrs, from }: the failure being read
    for (const m of xml.matchAll(tokens)) {
        const [, closing, name, rest, selfClosing] = m;
        if (!name) continue; // CDATA: may contain anything that looks like a tag
        if (name === 'testsuite') {
            if (closing) suites.pop();
            else if (!selfClosing) suites.push(attributes(rest).name || '');
        } else if (name === 'testcase') {
            if (closing) { test = null; continue; }
            const a = attributes(rest);
            test = {
                name: a.name || '', suite: suites.filter(s => s && s !== 'pytest').join(' › ') || (a.classname === 'test' ? '' : a.classname || ''),
                file: a.file || '', status: 'passed', ms: Math.round(Number(a.time || 0) * 1000), message: ''
            };
            tests.push(test);
            if (selfClosing) test = null;
        } else if (test && name === 'skipped') {
            if (!closing) test.status = 'skipped';
        } else if (test && !closing) {
            test.status = 'failed';
            const { message = '' } = attributes(rest);
            test.message = message;
            inside = selfClosing ? null : { message, from: m.index + m[0].length };
        } else if (test && inside) {
            const body = xml.slice(inside.from, m.index).trim();
            const text = unescapeXml(body.replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim();
            test.message = text.includes(inside.message) ? text : `${inside.message}\n${text}`.trim();
            inside = null;
        }
    }
    return tests;
};

/** Jest's JSON, which Vitest writes too. */
const parseJest = (text) => {
    const report = JSON.parse(text);
    return (report.testResults || []).flatMap((file) => {
        const tests = (file.assertionResults || []).map(t => ({
            name: t.title, suite: (t.ancestorTitles || []).join(' › '), file: file.name || '',
            status: t.status === 'passed' ? 'passed' : t.status === 'failed' ? 'failed' : 'skipped',
            ms: Math.round(t.duration || 0), message: (t.failureMessages || []).join('\n')
        }));
        // A file that couldn't even start has no tests, only an error
        if (!tests.length && file.status === 'failed') return [{ name: 'The file could not be run', suite: '', file: file.name || '', status: 'failed', ms: 0, message: file.message || '' }];
        return tests;
    });
};

/** go test -json: one event per line. */
const parseGo = (text) => {
    const tests = new Map();
    const packages = [];
    for (const line of text.split('\n')) {
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        if (!e.Test) {
            if (e.Action === 'fail') packages.push(e.Package);
            continue;
        }
        const key = `${e.Package} ${e.Test}`;
        const t = tests.get(key) || { name: e.Test, suite: e.Package, file: '', status: 'passed', ms: 0, message: '' };
        tests.set(key, t);
        if (e.Action === 'output' && !/^\s*(=== |--- )/.test(e.Output)) t.message += e.Output;
        if (['pass', 'fail', 'skip'].includes(e.Action)) {
            t.status = { pass: 'passed', fail: 'failed', skip: 'skipped' }[e.Action];
            t.ms = Math.round((e.Elapsed || 0) * 1000);
        }
    }
    const list = [...tests.values()].map(t => (t.status === 'failed' ? t : { ...t, message: '' }));
    for (const p of packages) {
        if (!list.some(t => t.suite === p)) list.push({ name: 'The package does not compile', suite: p, file: '', status: 'failed', ms: 0, message: 'See the output.' });
    }
    return list;
};

/** cargo test: plain text. */
const parseCargo = (output) => {
    const text = stripAnsi(output).replace(/\r/g, '');
    return [...text.matchAll(/^test (.+?) \.\.\. (ok|FAILED|ignored)/gm)].map(([, name, result]) => {
        const parts = name.split('::');
        const details = result === 'FAILED' ? text.split(`---- ${name} stdout ----\n`)[1] || '' : '';
        return {
            name: parts.pop(), suite: parts.join('::'), file: '',
            status: { ok: 'passed', FAILED: 'failed', ignored: 'skipped' }[result],
            ms: 0, message: details.split(/\n\n(?:----|failures:)/)[0].trim()
        };
    });
};

const PARSERS = { junit: parseJUnit, jest: parseJest, go: parseGo, cargo: parseCargo };

/** The project file that a path or a Python module name ("tests.test_a.TestB") points to, or ''. */
const findFile = (name, files) => {
    const wanted = name.replace(/\\/g, '/');
    const byLength = [...files].sort((a, b) => b.length - a.length);
    return byLength.find(f => wanted === f || wanted.endsWith(`/${f}`))
        || byLength.find(f => f.endsWith('.py') && `${wanted}.`.startsWith(`${f.slice(0, -3).replace(/\//g, '.')}.`)) || '';
};

// Node 22 doesn't say which file a test is in. The error of a failed test does, and when a project
// has only one test file, it's that one. Otherwise it stays unknown: no link is better than a wrong one.
const guessFile = (message, files) => {
    const inTests = files.filter(f => /(^|[/._-])(test|tests|spec)([/._-]|$)/.test(f) && /\.[cm]?[jt]sx?$/.test(f));
    for (const [, path] of message.matchAll(/([^\s()'"]+\.[cm]?[jt]sx?):\d+/g)) {
        const file = findFile(path, inTests);
        if (file) return file;
    }
    return inTests.length === 1 ? inTests[0] : '';
};

/**
 * Never throws: results that can't be read give an empty list, and the output still tells the story.
 * `files` are the paths of the project's files, `root` the folder where the tests ran.
 */
const parseResults = (format, text, { files = [], root = '' } = {}) => {
    let tests = [];
    try {
        tests = PARSERS[format]?.(text || '') || [];
    } catch (err) {
        console.error(`[tests] Could not read ${format} results:`, err.message);
    }
    const prefix = root ? `${root}/` : '';
    const own = files.filter(f => f.startsWith(prefix)).map(f => f.slice(prefix.length));
    return tests.slice(0, MAX_TESTS).map((t) => {
        const message = stripAnsi(t.message);
        // pytest gives a module and a class instead of a file
        const module = !t.file && t.suite ? findFile(t.suite, own.filter(f => f.endsWith('.py'))) : '';
        const file = module || findFile(t.file, own) || (format === 'junit' && !t.file ? guessFile(message, own) : '');
        const name = file.split('/').pop();
        const at = file ? message.split(name).slice(1).map(rest => rest.match(/^:(\d+)/)?.[1]).find(Boolean) : null;
        return {
            ...t,
            suite: module ? t.suite.slice(module.length - 3 + 1) : t.suite,
            file: file && prefix + file,
            line: at ? Number(at) : null,
            message: message.slice(0, MAX_MESSAGE)
        };
    });
};

module.exports = { parseResults, FORMATS: Object.keys(PARSERS) };
