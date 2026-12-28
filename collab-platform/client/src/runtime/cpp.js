// runtime/cpp.js — main-thread side of running C/C++ projects in the browser (see cpp.worker.js).
import { fileTree } from './cppFiles';

export const EXTENSIONS = ['c', 'cpp', 'cc', 'cxx'];

let compiler = null;        // worker with Clang loaded, kept between runs
let current = null;         // the running job: { stop, input }

const newWorker = () => new Worker(new URL('./cpp.worker.js', import.meta.url), { type: 'module' });

/** Sends one job to a worker. Resolves with its result. */
const job = (worker, message, handlers = {}) => new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => (data.type === 'done' ? resolve(data.result) : handlers[data.type]?.(data));
    worker.onerror = (e) => reject(new Error(e.message || 'The C/C++ runtime failed to load'));
    worker.postMessage(message);
});

/** Collects output for a moment, so a program that prints a lot doesn't update the terminal for every word. */
const outputCollector = (show) => {
    let parts = [];
    let timer = null;
    const flush = () => {
        clearTimeout(timer);
        timer = null;
        const ready = parts;
        parts = [];
        ready.forEach(p => show(p.text, p.isError));
    };
    const add = ({ text, isError }) => {
        const last = parts.at(-1);
        if (last && last.isError === isError) last.text += text;
        else parts.push({ text, isError });
        timer ??= setTimeout(flush, 50);
    };
    return { add, flush };
};

/**
 * Compiles a program ({ sources, includes }) from the project's files and runs it. Resolves with
 * { code } | { compileError } | { error } | { stopped: true }.
 */
export async function run({ files, program, onStatus, onWarnings, onOutput, onInput }) {
    stop();
    let runner = null;
    const output = outputCollector(onOutput);
    let stopJob;
    const stopped = new Promise((resolve) => { stopJob = () => resolve({ stopped: true }); });
    const lines = [];
    const me = {
        stop: () => {
            // A compile can't be interrupted, so its worker goes too (the download stays in the browser cache)
            if (!runner) { compiler?.terminate(); compiler = null; }
            runner?.terminate();
            stopJob();
        },
        input: (text) => { lines.push(text); me.send?.(); }
    };
    current = me;

    const work = async () => {
        compiler ??= newWorker();
        const { module, warnings, ...failed } = await job(compiler, { type: 'compile', tree: fileTree(files), program }, { status: (m) => onStatus?.(m.text) });
        if (!module) return failed;
        if (warnings) onWarnings?.(warnings);

        // The program waits for typed input on memory shared with this page (needs cross-origin isolation)
        const stdinBuffer = typeof SharedArrayBuffer !== 'undefined' && window.crossOriginIsolated ? new SharedArrayBuffer(8 + 64 * 1024) : null;
        let waiting = false;
        me.send = () => {
            if (!waiting || !lines.length) return;
            waiting = false;
            const bytes = new TextEncoder().encode(`${lines.shift()}\n`).slice(0, 64 * 1024);
            new Uint8Array(stdinBuffer, 8).set(bytes);
            new Int32Array(stdinBuffer, 4, 1)[0] = bytes.length;
            const flag = new Int32Array(stdinBuffer, 0, 1);
            Atomics.store(flag, 0, 1);
            Atomics.notify(flag, 0);
        };
        runner = newWorker();
        return job(runner, { type: 'run', module, stdinBuffer }, {
            output: output.add,
            input: () => { output.flush(); onInput?.(); waiting = true; me.send(); }
        });
    };

    try {
        return await Promise.race([work(), stopped]);
    } catch (err) {
        compiler?.terminate();
        compiler = null;
        throw err;
    } finally {
        runner?.terminate();
        output.flush();
        if (current === me) current = null;
    }
}

/** Sends a line to the running program. Lines typed early wait until the program asks for input. */
export const provideInput = (text) => current?.input(text);

export const stop = () => {
    current?.stop();
    current = null;
};
