// runtime/cpp.worker.js — compiles C/C++ with Clang (WebAssembly) or runs a compiled program.
//
// The IDE uses two of these: one keeps the compiler loaded, the other runs programs and is terminated to
// stop them. A program can only write output and read input: it has no access to the page or the network.
import { runWasi } from '../battle/native.js';
import { clangSteps, tidyDiagnostics, crashMessage } from './cppFiles.js';

const CLANG_URL = 'https://cdn.jsdelivr.net/npm/@yowasp/clang@22.0.0-git20542-10/gen/bundle.js';
const post = (msg) => self.postMessage(msg);

let clang = null;
const loadClang = () => {
    clang ??= download().catch((err) => { clang = null; throw err; });
    return clang;
};

async function download() {
    const mod = await import(/* @vite-ignore */ CLANG_URL);
    let next = 0;
    // No command: only fetches the compiler's files. runClang() would fetch them without reporting progress.
    await mod.runLLVM(null, {}, {
        fetchProgress: ({ doneLength, totalLength }) => {
            const percent = Math.floor(100 * doneLength / totalLength);
            if (percent < next) return;
            next = percent + 20;
            post({ type: 'status', text: `Loading the C/C++ compiler: ${percent}% (about 23 MB, downloaded only the first time)` });
        }
    });
    return mod;
}

async function compile({ tree, program }) {
    const { runClang } = await loadClang();
    let messages = '';
    const decoder = new TextDecoder();
    const stderr = (bytes) => { if (bytes) messages += decoder.decode(bytes, { stream: true }); };
    let files = tree;
    try {
        for (const args of clangSteps(program)) files = { ...files, ...await runClang(args, files, { stderr }) };
    } catch (err) {
        if (!messages.trim()) throw err; // not a compile error: the compiler itself failed
        return { compileError: tidyDiagnostics(messages) };
    }
    return { module: await WebAssembly.compile(files['program.wasm']), warnings: tidyDiagnostics(messages) };
}

function run({ module, stdinBuffer }) {
    const flag = stdinBuffer && new Int32Array(stdinBuffer, 0, 1);
    const length = stdinBuffer && new Int32Array(stdinBuffer, 4, 1);
    const data = stdinBuffer && new Uint8Array(stdinBuffer, 8);
    // Sleeps until the IDE puts a line in the shared memory (runtime/cpp.js provideInput)
    const moreInput = () => {
        if (!stdinBuffer) return null;
        post({ type: 'input' });
        Atomics.wait(flag, 0, 0);
        const line = data.slice(0, length[0]);
        Atomics.store(flag, 0, 0);
        Atomics.notify(flag, 0);
        return line;
    };
    const decoders = { 1: new TextDecoder(), 2: new TextDecoder() };
    const onOutput = (fd, bytes) => post({ type: 'output', text: decoders[fd].decode(bytes, { stream: true }), isError: fd === 2 });

    const { code, trap, truncated } = runWasi(module, new Uint8Array(0), { onOutput, moreInput });
    if (trap) return { error: crashMessage(trap) };
    return { code, ...(truncated && { error: `Output is cut off after 1 MB. The program exited with code ${code}.` }) };
}

self.onmessage = async ({ data }) => {
    try {
        post({ type: 'done', result: data.type === 'compile' ? await compile(data) : run(data) });
    } catch (err) {
        post({ type: 'done', result: { error: String(err?.message || err) } });
    }
};
