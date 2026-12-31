// runtime/python.js — main-thread side of the in-browser Python runtime (see pyodide.worker.js).
import axios from 'axios';

let worker = null;
let ready = null;
let seq = 0;
const pending = new Map();                  // id -> resolve
const listeners = { stream: new Set(), input: new Set(), status: new Set(), debug: new Set() };
let stdin = null;                           // { flag, len, data } over a SharedArrayBuffer
let debugCommands = null;                   // the same, for the debugger
let debugging = false;
const answers = new Map();                  // id -> resolve, for questions to the paused program
let interrupt = null;                       // Uint8Array over a SharedArrayBuffer
let mountedProjectId = null;
let synced = new Map();
let queue = Promise.resolve();              // one Python job at a time

const emit = (kind, payload) => listeners[kind].forEach(fn => fn(payload));

/** Subscribe to 'stream' ({name, text}), 'input' (a prompt is waiting), 'status' (loading messages)
 *  or 'debug' (the program paused or went on, see debugger.py). */
export const on = (kind, fn) => {
    listeners[kind].add(fn);
    return () => listeners[kind].delete(fn);
};

const start = () => {
    worker = new Worker(new URL('./pyodide.worker.js', import.meta.url), { type: 'module' });
    const shared = typeof SharedArrayBuffer !== 'undefined' && window.crossOriginIsolated;
    let stdinBuffer = null;
    let interruptBuffer = null;
    let debugBuffer = null;
    if (shared) {
        stdinBuffer = new SharedArrayBuffer(8 + 64 * 1024);
        stdin = { flag: new Int32Array(stdinBuffer, 0, 1), len: new Int32Array(stdinBuffer, 4, 1), data: new Uint8Array(stdinBuffer, 8) };
        debugBuffer = new SharedArrayBuffer(8 + 64 * 1024);
        debugCommands = { flag: new Int32Array(debugBuffer, 0, 1), len: new Int32Array(debugBuffer, 4, 1), data: new Uint8Array(debugBuffer, 8) };
        interruptBuffer = new SharedArrayBuffer(1);
        interrupt = new Uint8Array(interruptBuffer);
    }
    ready = new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => {
            if (data.type === 'ready') resolve(data);
            else if (data.type === 'stream') emit('stream', data);
            else if (data.type === 'status') emit('status', data.text);
            else if (data.type === 'input-request') emit('input', true);
            else if (data.type === 'debug') {
                paused = data.event.kind === 'paused' || (paused && data.event.kind !== 'running');
                if (data.event.kind !== 'answer') { emit('debug', data.event); return; }
                answers.get(data.event.id)?.(data.event);
                answers.delete(data.event.id);
            } else if (data.type === 'done' || data.type === 'error') {
                const done = pending.get(data.id);
                pending.delete(data.id);
                if (done) done(data.type === 'error' ? { result: { ok: false, evalue: data.message, traceback: data.message } } : data);
            }
        };
        worker.onerror = (e) => reject(new Error(e.message || 'Python failed to load'));
    });
    worker.postMessage({ type: 'init', stdinBuffer, interruptBuffer, debugBuffer });
    return ready;
};

/** Loads Python (first call downloads ~10 MB from the CDN, then it's cached by the browser). */
export const load = () => ready || start();

const call = async (msg) => {
    await load();
    const id = ++seq;
    return new Promise((resolve) => {
        pending.set(id, resolve);
        worker.postMessage({ ...msg, id });
    });
};

const serial = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
};

/** Copies the project's files into Python's file system (only what changed). */
export const syncFromServer = async (projectId) => {
    const { data } = await axios.get(`/api/execute/snapshot/${projectId}`);
    if (mountedProjectId !== projectId) {
        synced = new Map();
        mountedProjectId = projectId;
    }
    const changed = data.files.filter(f => synced.get(f.path) !== f.content);
    if (changed.length) await call({ type: 'files', files: changed });
    changed.forEach(f => synced.set(f.path, f.content));
    return data.files;
};

export const writeProjectFile = async (projectId, path, content) => {
    if (mountedProjectId !== projectId || !worker) return;
    await call({ type: 'files', files: [{ path, content }] });
    synced.set(path, content);
};

/**
 * Runs Python. mode 'script' runs a file in a fresh namespace; 'cell' runs in the shared notebook
 * namespace and returns the value of the last expression. Resolves with
 * { result: { ok, value, figures, ename, evalue, traceback }, files: [changed text files] }.
 * With `breakpoints` ({ path: [{ line, condition }] }) it runs in the debugger.
 */
export const run = ({ code, filename, mode = 'script', requirements = [], cwd = '', ...more }) => serial(async () => {
    if (interrupt) interrupt[0] = 0;
    if (debugCommands) Atomics.store(debugCommands.flag, 0, 0);
    debugging = !!more.breakpoints;
    paused = false;
    try {
        return await call({ type: 'run', code, filename, mode, requirements, cwd, ...more });
    } finally {
        endDebugging();
    }
});

const PYTEST = (resultsFile) => `
import sys, pytest
sys.dont_write_bytecode = True  # a file changed twice within a second would look unchanged
raise SystemExit(int(pytest.main(["-p", "no:cacheprovider", "--color=no", "--junitxml=${resultsFile}"])))
`;

/** Runs pytest in folder `cwd`. Resolves like run(), with the results file's text in `taken`. */
export const runTests = ({ files, cwd, resultsFile, requirements }) => run({
    code: PYTEST(resultsFile),
    filename: 'pytest',
    cwd,
    requirements: [...requirements, { spec: 'pytest', name: 'pytest', supported: true }],
    packagesFrom: files.filter(f => f.path.endsWith('.py') && (!cwd || f.path.startsWith(`${cwd}/`))).map(f => f.content),
    take: cwd ? `${cwd}/${resultsFile}` : resultsFile
});

export const resetCells = () => serial(() => call({ type: 'reset-cells' }));

/** Loads a FastAPI/Flask app, then call it with { method, path, headers, body }. */
export const loadApi = ({ entry, framework, requirements }) => serial(() => call({ type: 'api', action: 'load', entry, framework, requirements }));
export const callApi = ({ method, path, headers, body }) => serial(() => call({ type: 'api', action: 'call', method, path, headers, body }));

/** Answers a pending input() call. */
export const provideInput = (text) => {
    if (!stdin) return;
    const bytes = new TextEncoder().encode(`${text}\n`).slice(0, stdin.data.length);
    stdin.data.set(bytes);
    stdin.len[0] = bytes.length;
    Atomics.store(stdin.flag, 0, 1);
    Atomics.notify(stdin.flag, 0);
};

/* ── Debugger ───────────────────────────────────────────── */
let paused = false;
let sending = Promise.resolve(); // commands go one by one: there is room for one

const endDebugging = () => {
    debugging = false;
    for (const answer of answers.values()) answer({ error: 'The program went on' });
    answers.clear();
};

/** Sends a command to the debugger (see debugger.py). Also reaches a program that is running. */
export const debug = (command) => {
    sending = sending.then(async () => {
        while (debugging && Atomics.load(debugCommands.flag, 0) === 1) await new Promise(r => setTimeout(r, 5));
        if (!debugging) return;
        const bytes = new TextEncoder().encode(JSON.stringify(command));
        if (bytes.length > debugCommands.data.length) return;
        debugCommands.data.set(bytes);
        debugCommands.len[0] = bytes.length;
        Atomics.store(debugCommands.flag, 0, 1);
        Atomics.notify(debugCommands.flag, 0);
        if (!paused) interrupt[0] = 2; // makes Python look at the command between two lines
    });
};

/** Asks the paused program something. Resolves with { value } or { error }. */
export const askDebugger = (command) => new Promise((resolve) => {
    if (!paused) { resolve({ error: 'The program is running' }); return; }
    const id = ++seq;
    answers.set(id, resolve);
    debug({ ...command, id });
});

/** Stops the running code (KeyboardInterrupt), or restarts Python if it can't be interrupted. */
export const stop = () => {
    if (interrupt) {
        if (debugging) debug({ cmd: 'stop' });
        else interrupt[0] = 2; // SIGINT
        if (stdin) { // also unblock a pending input()
            stdin.len[0] = -1;
            Atomics.store(stdin.flag, 0, 1);
            Atomics.notify(stdin.flag, 0);
        }
    } else {
        restart();
    }
};

/** Throws away the Python session (e.g. "Restart kernel"). */
export const restart = () => {
    worker?.terminate();
    worker = null;
    ready = null;
    synced = new Map();
    queue = Promise.resolve();
    endDebugging();
    for (const done of pending.values()) done({ result: { ok: false, ename: 'Restarted', evalue: 'Python was restarted', traceback: '' } });
    pending.clear();
};

export const canUseInput = () => typeof SharedArrayBuffer !== 'undefined' && window.crossOriginIsolated === true;
