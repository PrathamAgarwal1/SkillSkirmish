const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, nextEvent } = require('./helpers/server');
const { startProcess } = require('./helpers/process');
const { runSteps } = require('../utils/lifecycle');

let s;
before(async () => { s = await startServer(); });
after(() => s.stop());

describe('stopping', () => {
    const log = { error: () => {} };

    test('a failed step does not stop the ones after it', async () => {
        const ran = [];
        const clean = await runSteps([
            ['one', async () => { ran.push(1); throw new Error('no'); }],
            ['two', async () => { ran.push(2); }]
        ], { log });
        assert.deepEqual([clean, ran], [false, [1, 2]]);
    });

    test('a stuck step is given up on', async () => {
        const started = Date.now();
        assert.equal(await runSteps([['stuck', () => new Promise(() => {})]], { graceMs: 50, log }), false);
        assert.ok(Date.now() - started < 1000);
    });

    test('a real server saves an open file when it is told to stop', async () => {
        const Y = require('yjs');
        const { io: connect } = require('socket.io-client');
        const File = require('../models/File');
        const owner = await s.user();
        const { projectId } = await s.project(owner);
        const file = await File.create({ name: 'a.txt', path: 'a.txt', project: projectId, content: 'saved' });

        const server = await startProcess({ MONGO_URI: s.mongoUri, PORT: '58231' });
        try {
            const socket = connect(server.url, { transports: ['websocket'], auth: { token: owner.token }, reconnection: false });
            await nextEvent(socket, 'connect');
            await socket.emitWithAck('collab:join-project', { projectId });
            const { state } = await socket.emitWithAck('collab:open-file', { projectId, fileId: file.id });
            const doc = new Y.Doc();
            Y.applyUpdate(doc, new Uint8Array(state));
            doc.on('update', u => socket.emit('collab:sync-update', { projectId, fileId: file.id, update: Array.from(u) }));
            doc.getText('monaco').insert(5, ' and typed just now');
            await socket.emitWithAck('collab:get-presence', { projectId }); // the edit has arrived

            assert.equal(await server.stop(), 0, server.output());
            assert.equal((await File.findById(file.id)).content, 'saved and typed just now');
        } finally {
            server.kill();
        }
    });
});

describe('health checks', () => {
    test('ready only while the database is there; alive either way', async () => {
        const mongoose = require('mongoose');
        assert.equal((await s.api.get('/api/health/ready')).status, 200);
        await mongoose.disconnect();
        const ready = await s.api.get('/api/health/ready');
        assert.deepEqual([ready.status, ready.body.database], [503, false]);
        assert.equal((await s.api.get('/api/health/live')).status, 200);
        assert.equal((await s.api.get('/api/health')).body.db, false);

        // Reconnects on its own, even if the first attempts fail
        const log = { error: () => {} };
        const open = mongoose.connect;
        let calls = 0;
        mongoose.connect = (...args) => (++calls < 2 ? Promise.reject(new Error('not yet')) : open.apply(mongoose, args));
        try {
            assert.equal(await require('../utils/database').connect(s.mongoUri, { log }), 2);
        } finally {
            mongoose.connect = open;
        }
        assert.equal((await s.api.get('/api/health/ready')).status, 200);
    });
});

describe('scheduled jobs', () => {
    const { acquire, release, runEvery } = require('../utils/lease');

    test('ten servers at once: one does the job', async () => {
        let runs = 0;
        const results = await Promise.all(Array.from({ length: 10 }, () => runEvery('job', 60000, async () => { runs++; })));
        assert.equal(runs, 1);
        assert.equal(results.filter(Boolean).length, 1);
    });

    test('a lock that was given back can be taken again right away', async () => {
        assert.deepEqual([await acquire('answer', 60000), await acquire('answer', 60000)], [true, false]);
        await release('answer');
        assert.equal(await acquire('answer', 60000), true);
    });

    test('the next run is possible once the time is up, also after a crash', async () => {
        const now = Date.now();
        assert.equal(await acquire('other', 1000, now), true);
        assert.equal(await acquire('other', 1000, now + 999), false);
        assert.equal(await acquire('other', 1000, now + 1000), true);
    });
});
