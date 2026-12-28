#!/usr/bin/env node
// scripts/loadtest.js — how fast is the API, and how fast does it stay with many people?
//
//   npm run loadtest -- [url] [--users 50] [--seconds 8]
//
// It creates an account, a room and a project with 200 files, so it only runs against this
// computer. Every simulated user sends the next request when the last one is answered. The times at
// the end are what matters: p95 is the time that 95 of 100 requests stay under.
const { io: connect } = require('socket.io-client');

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i < 0 ? fallback : Number(args.splice(i, 2)[1]);
};
const USERS = option('users', 50);
const SECONDS = option('seconds', 8);
const url = (args[0] || 'http://localhost:5000').replace(/\/+$/, '');

if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    console.error('This test creates data and causes a lot of traffic. Run it against a server on this computer.');
    process.exit(2);
}

const headers = { 'Content-Type': 'application/json' };
const call = async (method, path, body) => {
    const res = await fetch(url + path, { method, headers, body: body && JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return JSON.parse(text);
};

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] || 0;
const ms = (n) => `${n.toFixed(1)} ms`;
const report = (name, times, seconds, failed, extra = '') => {
    times.sort((a, b) => a - b);
    console.log(`${name.padEnd(26)} ${String(Math.round(times.length / seconds)).padStart(6)}/s   p50 ${ms(percentile(times, 0.5)).padStart(9)}   p95 ${ms(percentile(times, 0.95)).padStart(9)}   p99 ${ms(percentile(times, 0.99)).padStart(9)}   failed ${failed}${extra}`);
};

const hammer = async (name, path) => {
    const until = performance.now() + SECONDS * 1000;
    const times = [];
    let failed = 0;
    let bytes = 0;
    await Promise.all(Array.from({ length: USERS }, async () => {
        while (performance.now() < until) {
            const start = performance.now();
            const res = await fetch(url + path, { headers }).catch(() => null);
            // fetch unpacks compressed answers; content-length is what went over the network
            const body = res && await res.arrayBuffer().catch(() => null);
            if (!body || !res.ok) { failed++; continue; }
            bytes = Number(res.headers.get('content-length')) || bytes || body.byteLength;
            times.push(performance.now() - start);
        }
    }));
    report(name, times, SECONDS, failed, `   ${(bytes / 1024).toFixed(1)} KB each`);
};

/** People typing in one file: how long until an edit reaches the others? */
const typing = async (token, projectId, fileId, people) => {
    const sockets = await Promise.all(Array.from({ length: people }, () => new Promise((resolve, reject) => {
        const socket = connect(url, { transports: ['websocket'], auth: { token }, forceNew: true });
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
    })));
    for (const socket of sockets) {
        await socket.emitWithAck('collab:join-project', { projectId });
        await socket.emitWithAck('collab:open-file', { projectId, fileId });
    }
    const Y = require('yjs');
    const times = [];
    sockets.forEach(socket => socket.on('collab:sync-update', ({ update }) => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, new Uint8Array(update));
        times.push(performance.now() - Number(doc.getMap('sent').get('at')));
    }));
    const until = performance.now() + SECONDS * 1000;
    await Promise.all(sockets.map(async (socket) => {
        while (performance.now() < until) {
            const doc = new Y.Doc();
            doc.getMap('sent').set('at', performance.now());
            socket.emit('collab:sync-update', { projectId, fileId, update: Array.from(Y.encodeStateAsUpdate(doc)) });
            await new Promise(r => setTimeout(r, 150)); // a fast typist
        }
    }));
    await new Promise(r => setTimeout(r, 300));
    sockets.forEach(socket => socket.disconnect());
    report(`${people} people in one file`, times, SECONDS, 0);
};

(async () => {
    const name = `load${Date.now().toString(36)}`;
    const { token } = await call('POST', '/api/auth/register', { username: name, email: `${name}@example.test`, password: 'load test only' });
    headers['x-auth-token'] = token;
    const room = await call('POST', '/api/rooms', { name: 'Load test' });
    const project = await call('POST', '/api/projects', { name: 'Load test', roomId: room._id, projectType: 'Node.js API' });
    const line = 'const answer = items.filter(item => item.active).map(item => item.name); // a line of code\n';
    await call('POST', '/api/execute/upload-files-json', {
        projectId: project._id,
        files: Array.from({ length: 200 }, (_, i) => ({ filePath: `src/module${i % 20}/file${i}.js`, content: line.repeat(100) }))
    });
    const files = await call('GET', `/api/files/project/${project._id}`);
    const file = files.find(f => f.path.endsWith('.js') && f.path.startsWith('src/module'));

    console.log(`${url}, ${USERS} users, ${SECONDS} s per test\n`);
    await hammer('health check', '/api/health/live');
    await hammer('who am I', '/api/auth');
    await hammer('my rooms', '/api/rooms/myrooms');
    await hammer('list 200 files', `/api/files/project/${project._id}`);
    await hammer('open a 9 KB file', `/api/files/${file._id}`);
    await typing(token, project._id, file._id, 10);
    await call('DELETE', `/api/rooms/${room._id}`);
    process.exit(0);
})().catch((err) => { console.error(err.message); process.exit(1); });
