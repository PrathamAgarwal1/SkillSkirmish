// Projects with a front end and a back end: detection, and a real run of the launcher.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const kill = require('tree-kill');
const { detectRunConfig, listFiles } = require('../sandbox/runConfig');
const { browserPlan } = require('../sandbox/browserPlan');
const { fileCommand } = require('../sandbox/compiled');
const { TEMPLATES } = require('../sandbox/templates');

const pkg = (deps, scripts = {}, extra = {}) => JSON.stringify({ name: 'x', scripts, dependencies: Object.fromEntries(deps.map(d => [d, '*'])), ...extra });
const VITE = { 'frontend/package.json': pkg(['vite', 'react']), 'frontend/index.html': '' };
const proxyTo = (port) => `export default { server: { proxy: { '/api': 'http://localhost:${port}' } } }`;
const FASTAPI = { 'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()\n', 'backend/requirements.txt': 'fastapi' };
const EXPRESS = { 'server/package.json': pkg(['express'], { start: 'node index.js' }), 'server/index.js': 'app.listen(process.env.PORT || 4000)' };

const withProject = (files, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-services-'));
    for (const [p, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
        fs.writeFileSync(path.join(dir, p), content);
    }
    const done = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    let result;
    try { result = use(dir); } catch (err) { done(); throw err; }
    return result instanceof Promise ? result.finally(done) : (done(), result);
};
const detect = (files, type) => withProject(files, (dir) => detectRunConfig(dir, type));
const summary = (cfg) => (cfg.services || []).map(s => `${s.dir || '.'}:${s.port || 'preview'}`);

describe('detection', () => {
    test('React + FastAPI gets both languages, and the port from the proxy setting', () => {
        const cfg = detect({ ...VITE, ...FASTAPI, 'frontend/vite.config.js': proxyTo(8123) });
        assert.equal(cfg.env, 'fullstack');
        assert.equal(cfg.label, 'Vite app + FastAPI');
        assert.deepEqual(summary(cfg), ['backend:8123', 'frontend:preview']);
        assert.match(cfg.services[0].cmd, /^uvicorn main:app .*--port \$PORT/);
        assert.deepEqual(cfg.install.map(s => [s.dir, s.sources[0]]), [['frontend', 'package.json'], ['backend', 'requirements.txt']]);
        assert.equal(cfg.targets[0].id, 'all');
        assert.equal(cfg.targets[0].note, null);
        assert.equal(cfg.targets[1].id, 'dev', 'the front end can still run alone');
        assert.equal(cfg.root, 'frontend');
        assert.equal(cfg.deploy.kind, 'static');
    });

    test('Express next to React stays in the Node.js environment', () => {
        const cfg = detect({ ...VITE, ...EXPRESS, 'frontend/vite.config.js': proxyTo(4000) });
        assert.equal(cfg.env, 'node');
        assert.deepEqual(summary(cfg), ['server:4000', 'frontend:preview']);
        assert.deepEqual(cfg.install.map(s => s.dir).sort(), ['frontend', 'server']);
    });

    test('a server at the top with a client folder', () => {
        const cfg = detect({ 'package.json': pkg(['express'], { dev: 'nodemon index.js' }), 'index.js': 'app.listen(5050)', 'client/package.json': pkg(['react-scripts'], {}, { proxy: 'http://localhost:5050' }) });
        assert.deepEqual(summary(cfg), ['.:5050', 'client:preview']);
        assert.equal(cfg.label, 'Create React App + Node.js server');
        assert.equal(cfg.targets[0].note, null);
    });

    test('Flask at the top with a front end folder, and pandas in its packages', () => {
        const cfg = detect({ 'app.py': 'from flask import Flask\nserver = Flask(__name__)\n', 'requirements.txt': 'flask\npandas', ...VITE }, 'Python API (FastAPI)');
        assert.equal(cfg.env, 'fullstack');
        assert.deepEqual(summary(cfg), ['.:5000', 'frontend:preview']);
        assert.match(cfg.services[0].cmd, /--app app:server/);
        assert.deepEqual(cfg.install.map(s => s.dir), ['', 'frontend']);
        assert.ok(!cfg.targets.some(t => t.id === 'jupyter'));
    });

    test('finds app/main.py inside the back end folder only once', () => {
        const cfg = detect({ ...VITE, 'backend/app/main.py': 'api = FastAPI()', 'backend/app/models.py': '' });
        assert.deepEqual(summary(cfg), ['backend:8000', 'frontend:preview']);
        assert.match(cfg.services[0].cmd, /^uvicorn app\.main:api /);
    });

    test('says what to change when the page cannot reach the back end', () => {
        assert.match(detect({ ...VITE, ...FASTAPI }).targets[0].note, /'\/api': 'http:\/\/localhost:8000'.*frontend\/vite\.config\.js/);
        const clash = detect({ ...VITE, ...EXPRESS, 'frontend/vite.config.js': proxyTo(3000) });
        assert.match(clash.targets[0].note, /port 3000, which the preview itself needs/);
        assert.deepEqual(summary(clash), ['server:5000', 'frontend:preview']);
    });

    test('two back ends never share a port', () => {
        const cfg = detect({ ...VITE, ...EXPRESS, 'auth/package.json': pkg(['express'], { start: 'node .' }), 'auth/index.js': 'app.listen(4000)' });
        assert.equal(new Set(summary(cfg).map(s => s.split(':')[1])).size, 3);
    });

    test('leaves projects alone that already have one way to run', () => {
        assert.equal(detect({ ...VITE, ...EXPRESS, 'package.json': pkg([], { dev: 'concurrently "a" "b"' }) }).services, undefined);
        assert.equal(detect({ 'package.json': pkg(['express'], { dev: 'node . & npm --prefix client start' }), 'client/package.json': pkg(['vite']) }).services, undefined);
        assert.equal(detect(VITE).services, undefined);
        assert.equal(detect(EXPRESS).services, undefined);
        assert.equal(detect({ ...VITE, ...EXPRESS, 'admin/package.json': pkg(['vite']) }).services, undefined);
    });

    test('no template changes how it runs', () => {
        for (const [type, files] of Object.entries(TEMPLATES)) {
            assert.equal(detect(Object.fromEntries(files.map(f => [f.path, f.content])), type).services, undefined, type);
        }
    });

    test('single files of both languages can run', () => {
        assert.equal(fileCommand('backend/a.py', 'fullstack').cmd, "python3 'backend/a.py'");
        assert.equal(fileCommand('frontend/a.js', 'fullstack').cmd, "node 'frontend/a.js'");
    });
});

describe('browser mode', () => {
    const plan = (files) => withProject(files, (dir) => browserPlan(detectRunConfig(dir), dir, listFiles(dir)));

    test('runs two Node.js services and shows the front end', () => {
        const p = plan({ ...VITE, ...EXPRESS, 'frontend/vite.config.js': proxyTo(4000) });
        assert.deepEqual([p.targets[0].id, p.targets[0].engine, p.targets[0].port], ['all', 'wc', 3000]);
        assert.ok(p.targets[0].cmd.endsWith(' 3000'));
        assert.equal(p.install.length, 2);
        assert.equal(p.deploy.kind, 'static');
    });

    test('runs only the front end when the back end is Python', () => {
        const p = plan({ ...VITE, ...FASTAPI });
        assert.equal(p.runtime, 'node');
        assert.deepEqual(p.targets.map(t => t.id), ['dev']);
    });
});

describe('launcher', () => {
    const freePort = () => new Promise((resolve) => {
        const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    });
    const get = (port, url = '/') => new Promise((resolve) => {
        http.get({ host: '127.0.0.1', port, path: url }, (res) => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => resolve(b)); }).on('error', () => resolve(null));
    });
    const until = async (check, what) => {
        for (let i = 0; i < 200; i++) { const r = await check(); if (r) return r; await new Promise(r2 => setTimeout(r2, 100)); }
        assert.fail(`Timed out: ${what}`);
    };
    /** The project's real command, with the front end's dev server replaced by a small script. */
    const launch = async (backendCode, frontendCode, use) => {
        const [api, preview] = [await freePort(), await freePort()];
        const files = {
            'server/package.json': pkg(['express'], { start: 'node index.js' }), 'server/index.js': backendCode,
            'frontend/package.json': pkg(['vite']), 'frontend/vite.config.js': proxyTo(api),
            'frontend/node_modules/vite/package.json': JSON.stringify({ name: 'vite', version: '1.0.0', bin: 'fake.js' }),
            'frontend/node_modules/vite/fake.js': `#!/usr/bin/env node\nconst API = ${api};\n${frontendCode}`,
            'frontend/node_modules/.bin/vite': '#!/bin/sh\nexec node "$(dirname "$0")/../vite/fake.js" "$@"\n',
            // Written like npm's own .cmd files: %~dp0 is only right inside a called label
            'frontend/node_modules/.bin/vite.cmd': ['@echo off', 'goto start', ':find_dp0', 'set dp0=%~dp0', 'exit /b', ':start', 'setlocal',
                'call :find_dp0', 'node "%dp0%..\\vite\\fake.js" %*', ''].join('\r\n')
        };
        await withProject(files, async (dir) => {
            if (process.platform !== 'win32') fs.chmodSync(path.join(dir, 'frontend/node_modules/.bin/vite'), 0o755);
            const cfg = detectRunConfig(dir);
            const child = spawn(cfg.targets[0].cmd.replace(/\$PORT\b/g, preview), { cwd: path.join(dir, cfg.root), shell: true, env: { ...process.env, PORT: '1' } });
            let output = '';
            child.stdout.on('data', d => { output += d; });
            child.stderr.on('data', d => { output += d; });
            const exited = new Promise(resolve => child.on('close', resolve));
            try {
                await use({ api, preview, output: () => output, exited });
            } catch (err) {
                throw new Error(`${err.message}\n--- output ---\n${output}`, { cause: err });
            } finally {
                await new Promise(resolve => kill(child.pid, 'SIGKILL', resolve));
                await exited;
            }
        });
    };
    const SERVER = "require('http').createServer((q, r) => r.end('from the api')).listen(process.env.PORT);";

    test('starts the back end first, then a front end that can reach it', async () => {
        await launch(`setTimeout(() => { ${SERVER} console.log('api started'); }, 700);`,
            // Asks the API once, at start: this only works if the API is up already
            `const http = require('http');
             http.get({ host: '127.0.0.1', port: API }, (res) => { let b = ''; res.on('data', d => b += d); res.on('end', () => serve(b)); }).on('error', () => serve('no api'));
             const serve = (text) => http.createServer((q, r) => r.end('page: ' + text)).listen(process.env.PORT, () => console.log('page started'));`,
            async ({ api, preview, output }) => {
                assert.equal(await until(() => get(preview), 'the page should answer'), 'page: from the api');
                await until(() => output().includes('page started'), 'the page should log');
                assert.match(output(), /^\[server\] api started\r?$/m);
                assert.match(output(), new RegExp(`\\[server\\] ready on port ${api}`));
                assert.match(output(), /^\[frontend\] page started\r?$/m);
            });
    });

    test('the page still starts when the back end crashes, and the log says so', async () => {
        await launch("console.error('missing setting'); process.exit(3);", SERVER, async ({ preview, output }) => {
            await until(() => get(preview), 'the page should answer');
            assert.match(output(), /\[server\] missing setting/);
            assert.match(output(), /\[server\] stopped with exit code/);
        });
    });

    test('ends with an error code once everything has stopped', async () => {
        await launch('process.exit(3);', 'process.exit(0);', async ({ exited }) => assert.notEqual(await exited, 0));
    });
});
