// How C/C++ projects are prepared for the in-browser compiler (client/src/runtime/cppFiles.js).
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');

describe('C and C++ in the browser', () => {
    let lib;
    before(async () => { lib = await import('../../client/src/runtime/cppFiles.js'); });

    test('project files become nested folders, without files the compiler has no use for', () => {
        const tree = lib.fileTree([
            { path: 'main.cpp', content: 'a' }, { path: 'src/deep/x.h', content: 'b' },
            { path: 'README.md', content: '' }, { path: '__proto__/x.h', content: 'c' }
        ]);
        assert.equal(tree['main.cpp'], 'a');
        assert.equal(tree.src.deep['x.h'], 'b');
        assert.equal(tree['README.md'], undefined);
        assert.match(tree.bits['stdc++.h'], /#include <vector>/);
        assert.equal({}['x.h'], undefined, 'a folder name must not change every object');
    });

    test('C uses one step; C files in a C++ program are compiled as C first', () => {
        const c = lib.clangSteps({ sources: ['a.c', 'b.c'], includes: ['inc'] });
        assert.equal(c.length, 1);
        assert.equal(c[0][0], 'clang');
        assert.ok(c[0].includes('-Iinc'));

        const mixed = lib.clangSteps({ sources: ['main.cpp', 'fast.c'], includes: [] });
        assert.deepEqual(mixed.map(s => s[0]), ['clang', 'clang', 'clang++']);
        assert.ok(mixed[0].includes('fast.c') && mixed[0].includes('-c'));
        assert.ok(mixed.at(-1).includes('main.cpp') && mixed.at(-1).includes('c-file-0.o'));
        assert.equal(mixed.at(-1).at(-1), 'program.wasm');
    });

    test('messages: noise is removed, and browser limits are explained', () => {
        assert.equal(lib.tidyDiagnostics('a.c:1:1: error: oops\n\n1 error generated.\n'), 'a.c:1:1: error: oops');
        assert.match(lib.tidyDiagnostics("error: cannot use 'throw' with exceptions disabled"), /^Exceptions .* browser/);
        assert.match(lib.crashMessage('Maximum call stack size exceeded'), /Stack overflow/);
    });
});
