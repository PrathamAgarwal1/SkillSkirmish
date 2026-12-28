// "Fix with AI": what is sent, what is accepted, and how a fix reaches files that are open.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');
const { applyEdits } = require('../utils/textEdits');

let s;
let ai;
let owner;
let projectId;
let runId;
const post = (path, body, user = owner) => s.api.post(path).set('x-auth-token', user.token).send(body);
const addFile = (path, content) => require('../models/File').create({ name: path.split('/').pop(), path, project: projectId, content });

before(async () => {
    s = await startServer();
    ai = require('../services/aiService');
    owner = await s.user();
    ({ projectId } = await s.project(owner));
    await addFile('src/sum.js', 'exports.sum = (a, b) => a - b;\n');
    await addFile('src/sum.test.js', "const { sum } = require('./sum');\n");
    await addFile('.env', 'TOKEN=do-not-send');
    await addFile('other.js', 'nothing to do with it');
    const { encrypt } = require('../utils/secrets');
    await require('../models/Project').updateOne({ _id: projectId }, { envVars: [{ key: 'API_KEY', value: encrypt('super-secret-value') }] });
    runId = (await post('/api/runs', { projectId, kind: 'file', label: 'tests', target: 'src/sum.test.js', exitCode: 1, output: 'src/sum.test.js:3 expected 5, see .env, key super-secret-value' })).body.id;
});
after(() => s.stop());

describe('exact edits', () => {
    test('one place only, and the line endings of the file', () => {
        assert.equal(applyEdits('a\r\nb\r\n', [{ old: 'a\nb', new: 'c\nd' }]).text, 'c\r\nd\r\n');
        assert.throws(() => applyEdits('x x', [{ old: 'x', new: 'y' }]), /more than once/);
        assert.throws(() => applyEdits('x', [{ old: 'z', new: 'y' }]), /not in the file/);
        assert.throws(() => applyEdits('x', [{ old: '', new: 'y' }]), /not in the file/);
    });
});

describe('asking for a fix', () => {
    const edit = { path: 'src/sum.js', old: 'a - b', new: 'a + b' };

    test('sends the files that matter, without secrets, and changes nothing', async (t) => {
        const call = t.mock.method(ai, 'callAI', async () => JSON.stringify({ explanation: 'Minus instead of plus.', edits: [edit] }));
        const res = await post('/api/ai/fix', { runId });
        assert.equal(res.status, 200);
        assert.equal(res.body.files[0].after, 'exports.sum = (a, b) => a + b;\n');
        const sent = JSON.stringify(call.mock.calls[0].arguments[0]);
        assert.match(sent, /a - b/);            // imported by the file that failed
        assert.doesNotMatch(sent, /do-not-send|super-secret-value|nothing to do with it/);
        assert.match((await require('../models/File').findOne({ project: projectId, path: 'src/sum.js' })).content, /a - b/);
    });

    test('an answer that does not fit the files gets one more try, then an error', async (t) => {
        const answers = [{ explanation: 'x', edits: [{ ...edit, old: 'not there' }] }, { explanation: 'y', edits: [edit] }];
        const call = t.mock.method(ai, 'callAI', async () => JSON.stringify(answers.shift()));
        assert.equal((await post('/api/ai/fix', { runId })).body.explanation, 'y');
        assert.match(call.mock.calls[1].arguments[0].at(-1).content, /not in the file/);
        t.mock.method(ai, 'callAI', async () => JSON.stringify({ explanation: 'x', edits: [{ ...edit, path: '.env' }] }));
        assert.equal((await post('/api/ai/fix', { runId })).status, 502);
    });

    test('only for members, and only for runs that failed', async () => {
        assert.equal((await post('/api/ai/fix', { runId }, await s.user())).status, 403);
        const { id } = (await post('/api/runs', { projectId, kind: 'file', exitCode: 0 })).body;
        assert.equal((await post('/api/ai/fix', { runId: id })).status, 400);
    });
});

describe('applying edits', () => {
    const apply = (edits, user) => post(`/api/files/project/${projectId}/edits`, { edits, note: 'AI fix' }, user);

    test('all or nothing, for members only', async () => {
        const good = { path: 'other.js', old: 'nothing', new: 'something' };
        assert.equal((await apply([good, { path: 'src/sum.js', old: 'missing', new: '' }])).status, 409);
        assert.equal((await apply([good, { path: 'gone.js', old: 'a', new: 'b' }])).status, 404);
        assert.equal((await apply([good], await s.user())).status, 403);
        assert.equal((await require('../models/File').findOne({ project: projectId, path: 'other.js' })).content, 'nothing to do with it');
    });

    test('reaches people who have the file open, and is kept in its history', async () => {
        const Y = require('yjs');
        const file = await addFile('open.js', 'let x = 1;\n');
        const socket = await s.socket(owner.token);
        await socket.emitWithAck('collab:join-project', { projectId });
        const { state } = await socket.emitWithAck('collab:open-file', { projectId, fileId: file.id });
        const mine = new Y.Doc();
        Y.applyUpdate(mine, new Uint8Array(state));
        // Typed, but not saved yet
        const typed = new Promise(resolve => mine.once('update', resolve));
        mine.getText('monaco').insert(0, '// mine\n');
        socket.emit('collab:sync-update', { projectId, fileId: file.id, update: await typed });
        const update = new Promise(resolve => socket.once('collab:sync-update', resolve));

        const res = await apply([{ path: 'open.js', old: 'x = 1', new: 'x = 2' }]);
        assert.equal(res.body.files[0].content, '// mine\nlet x = 2;\n');
        Y.applyUpdate(mine, new Uint8Array((await update).update));
        assert.equal(mine.getText('monaco').toString(), '// mine\nlet x = 2;\n');
        const versions = (await s.api.get(`/api/files/${file.id}/versions`).set('x-auth-token', owner.token)).body;
        assert.equal(versions[0].note, 'AI fix');
    });
});
