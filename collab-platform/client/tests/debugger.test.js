// The debugger is Python, so its tests are too. They need Python 3.12 or newer on this computer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const modern = (python) => spawnSync(python, ['-c', 'import sys; sys.exit(sys.version_info < (3, 12))']).status === 0;
const python = ['python3', 'python'].find(modern);

test('Python debugger', { skip: !python && 'needs Python 3.12' }, () => {
    const run = spawnSync(python, [fileURLToPath(new URL('./debugger_test.py', import.meta.url))], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, /Ran \d\d tests/);
});
