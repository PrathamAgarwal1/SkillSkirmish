// tests/helpers/process.js — starts index.js as its own process, like a host does.
const path = require('path');
const { spawn } = require('child_process');

const startProcess = async (env) => {
    // Signals are passed on as messages, because Windows can't deliver SIGTERM to a handler
    const child = spawn(process.execPath, ['-e', "process.on('message', s => process.emit(s)); require('./index.js')"], {
        cwd: path.join(__dirname, '../..'),
        env: { ...process.env, NODE_ENV: 'test', ...env },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', d => { output += d; });
    const exited = new Promise(resolve => child.on('exit', resolve));
    const url = `http://127.0.0.1:${env.PORT}`;

    for (const deadline = Date.now() + 20000; ;) {
        const ready = await fetch(`${url}/api/health/ready`).then(r => r.ok, () => false);
        if (ready) break;
        if (child.exitCode !== null || Date.now() > deadline) {
            child.kill();
            throw new Error(`The server did not start:\n${output}`);
        }
        await new Promise(r => setTimeout(r, 100));
    }
    return {
        url,
        output: () => output,
        /** Asks it to stop and resolves with the exit code. */
        stop: () => { if (child.connected) child.send('SIGTERM'); return exited; },
        kill: () => child.kill()
    };
};

module.exports = { startProcess };
