#!/usr/bin/env node
// scripts/checkDeployment.js — walks through a new installation the way two people would.
//
//   npm run check:deployment -- http://api.localhost
//
// It creates accounts and a project, so use it on a test installation. For the real one there is
// scripts/smoke.js, which only reads. Needs the development packages (npm ci).
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { io } = require('socket.io-client');
const Y = require('yjs');

const url = (process.argv[2] || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(url)) {
    console.error('Usage: npm run check:deployment -- <api-url>');
    process.exit(2);
}

const call = async (token, method, path, body) => {
    const res = await fetch(`${url}/api${path}`, {
        method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', ...(token && { 'x-auth-token': token }) }
    });
    const data = await res.json().catch(() => null);
    assert.ok(res.ok, `${method} ${path} answered ${res.status} ${JSON.stringify(data)}`);
    return data;
};
const step = async (name, fn) => {
    const started = Date.now();
    const result = await fn();
    console.log(`✓ ${name} (${Date.now() - started} ms)`);
    return result;
};
const within = (ms, promise, what) => Promise.race([promise, new Promise((_, no) => { setTimeout(() => no(new Error(`${what} did not arrive within ${ms} ms`)), ms).unref(); })]);

(async () => {
    const id = crypto.randomBytes(4).toString('hex');
    const { token } = await step('api: create an account', () => call(null, 'POST', '/auth/register', {
        username: `check-${id}`, email: `check-${id}@example.test`, password: crypto.randomBytes(12).toString('hex')
    }));
    const projectId = await step('api: create a room and a project', async () => {
        const room = await call(token, 'POST', '/rooms', { name: `Check ${id}` });
        return (await call(token, 'POST', '/projects', { name: 'Check', projectType: 'Node.js API', roomId: room._id }))._id;
    });
    await step('live: find out how the project runs', async () => {
        const config = await call(token, 'GET', `/execute/config/${projectId}`);
        assert.ok(config.mode);
        await call(token, 'POST', '/execute/upload-files-json', { projectId, files: [{ filePath: 'check.js', content: 'let x = 1;\n' }] });
    });
    const file = (await call(token, 'GET', `/files/project/${projectId}`)).find(f => f.path === 'check.js');

    const socket = io(url, { transports: ['websocket'], auth: { token }, reconnection: false });
    try {
        const doc = new Y.Doc();
        await step('live: open the file over a WebSocket', async () => {
            await within(10000, new Promise((yes, no) => { socket.once('connect', yes); socket.once('connect_error', no); }), 'The connection');
            await within(10000, socket.emitWithAck('collab:join-project', { projectId }), 'The project');
            const { state, error } = await within(10000, socket.emitWithAck('collab:open-file', { projectId, fileId: file._id }), 'The file');
            assert.ok(!error, error);
            Y.applyUpdate(doc, new Uint8Array(state));
        });
        // The request goes to an api server, the open file is on the live server: they meet in Redis
        await step('api → Redis → live: an edit reaches the open file', async () => {
            const arrived = within(10000, new Promise(yes => socket.once('collab:sync-update', yes)), 'The edit');
            await call(token, 'POST', `/files/project/${projectId}/edits`, { edits: [{ path: 'check.js', old: 'x = 1', new: 'x = 2' }] });
            Y.applyUpdate(doc, new Uint8Array((await arrived).update));
            assert.equal(doc.getText('monaco').toString(), 'let x = 2;\n');
        });
    } finally {
        socket.close();
    }
    await step('the metrics are not public', async () => {
        const res = await fetch(`${url}/api/metrics`);
        assert.notEqual(res.status, 200);
        await res.body?.cancel();
    });
    console.log('Everything works.');
    process.exit(0);
})().catch((err) => {
    console.error(`✗ ${err.message}`);
    process.exit(1);
});
