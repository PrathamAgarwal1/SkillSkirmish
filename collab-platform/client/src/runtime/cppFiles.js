// runtime/cppFiles.js — prepares a C/C++ program for Clang in the browser. No browser APIs, so Node can test it.
import { STDCPP_HEADER } from '../battle/native.js';

const SOURCE = /\.(c|cc|cpp|cxx|h|hh|hpp|hxx|inl|ipp)$/i;
const isC = (f) => /\.c$/i.test(f);

// Added to every program. C keeps printed text back until a newline, so a prompt like printf("Name: ")
// would only show after the answer. Without the buffer it shows right away.
const STDIO_FILE = 'ss-stdio.c';
const STDIO_SOURCE = `#include <stdio.h>
__attribute__((constructor)) static void ss_show_output_at_once(void) { setvbuf(stdout, NULL, _IONBF, 0); }
`;

/** Project files -> the nested folders Clang reads: { 'main.cpp': '...', src: { 'a.h': '...' } } */
export function fileTree(files) {
    const root = Object.create(null);
    for (const { path, content } of files) {
        if (!SOURCE.test(path)) continue;
        const parts = path.split('/');
        const name = parts.pop();
        let folder = root;
        for (const p of parts) folder = folder[p] ??= Object.create(null);
        folder[name] = content;
    }
    root[STDIO_FILE] = STDIO_SOURCE;
    // GCC's "include everything" header, which Clang doesn't have
    root.bits ??= Object.create(null);
    root.bits['stdc++.h'] ??= STDCPP_HEADER;
    return root;
}

/** The Clang commands for a program, one array of arguments per step. The last one writes program.wasm. */
export function clangSteps({ sources, includes }) {
    const common = ['-O1', '-Wall', '-I.', ...includes.map(d => `-I${d || '.'}`)];
    const cFlags = ['-std=gnu17'];
    const cppFlags = ['-std=gnu++20', '-fno-exceptions'];
    const link = ['-Wl,-z,stack-size=8388608', '-lm', '-o', 'program.wasm'];
    const c = sources.filter(isC);
    const cpp = sources.filter(f => !isC(f));
    if (!cpp.length) return [['clang', ...cFlags, ...common, ...c, STDIO_FILE, ...link]];
    // C files in a C++ program still need the C compiler
    const objects = [...c, STDIO_FILE].map((f, i) => ({ f, o: `c-file-${i}.o` }));
    return [
        ...objects.map(({ f, o }) => ['clang', ...cFlags, ...common, '-c', f, '-o', o]),
        ['clang++', ...cppFlags, ...common, ...cpp, ...objects.map(x => x.o), ...link]
    ];
}

/** Compiler output without the noise, plus a hint for things that only fail in the browser. */
export function tidyDiagnostics(text) {
    const lines = String(text).split('\n').filter(l => l.trim() && !/^\d+ (error|warning)s?( and \d+ errors?)? generated/.test(l));
    const out = lines.slice(0, 60).join('\n');
    const hint = /exceptions disabled/.test(text) ? 'Exceptions (throw / try) aren\'t available in the browser.\n\n'
        : /'(thread|mutex|sys\/socket\.h|unistd\.h|pthread\.h)' file not found|no (member|type) named '(thread|jthread|mutex)'/.test(text) ? 'Threads and sockets aren\'t available in the browser.\n\n'
        : '';
    return hint + out + (lines.length > 60 ? `\n… ${lines.length - 60} more lines` : '');
}

/** A crash in the program, in words. */
export const crashMessage = (msg) => {
    if (/call stack/i.test(msg)) return 'Stack overflow (recursion too deep?)';
    if (/out of bounds/i.test(msg)) return 'Crashed: memory access out of bounds (like a segfault)';
    if (/unreachable/i.test(msg)) return 'Crashed: abort(), a failed assert, or a function that is missing its return value';
    if (/divide by zero/i.test(msg)) return 'Crashed: division by zero';
    return `Crashed: ${msg}`;
};
