// The API as a client sees it: real HTTP and Socket.IO requests against a real (temporary) database.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { startServer, nextEvent } = require('./helpers/server');

let s;
before(async () => { s = await startServer(); });
after(() => s.stop());

describe('sign-in', () => {
    test('register, log in, and read your own account', async () => {
        const account = { username: 'ada', email: 'Ada@Example.test', password: 'correct horse' };
        const registered = await s.api.post('/api/auth/register').send(account);
        assert.equal(registered.status, 200);

        const login = await s.api.post('/api/auth/login').send({ email: 'ada@example.test', password: account.password });
        assert.equal(login.status, 200);
        const me = await s.api.get('/api/auth').set('x-auth-token', login.body.token);
        assert.equal(me.body.username, 'ada');
        assert.equal(me.body.password, undefined);
    });

    test('a wrong password and a missing or broken token are refused', async () => {
        assert.equal((await s.api.post('/api/auth/login').send({ email: 'ada@example.test', password: 'nope' })).status, 400);
        assert.equal((await s.api.get('/api/auth')).status, 401);
        assert.equal((await s.api.get('/api/auth').set('x-auth-token', 'abc.def.ghi')).status, 401);
    });
});

describe('limits', () => {
    test('guessing one account\'s password is stopped, and other accounts still work', async () => {
        for (const name of ['grace', 'linus']) {
            await s.api.post('/api/auth/register').send({ username: name, email: `${name}@example.test`, password: 'right password' });
        }
        const login = (email, password) => s.api.post('/api/auth/login').send({ email, password });
        for (let i = 0; i < 10; i++) assert.equal((await login('grace@example.test', `guess ${i}`)).status, 400);
        // Even the right password: otherwise the answer would tell the attacker they found it
        const blocked = await login(' GRACE@example.test', 'right password');
        assert.equal(blocked.status, 429);
        assert.match(blocked.body.msg, /this account/);
        assert.equal((await login('linus@example.test', 'right password')).status, 200);
    });

    test('running is limited per person, not per network', async () => {
        const [busy, other] = [await s.user(), await s.user()];
        const run = (u) => s.api.post('/api/execute/setup').set('x-auth-token', u.token).send({});
        const statuses = [];
        for (let i = 0; i < 41; i++) statuses.push((await run(busy)).status);
        assert.equal(statuses[39] !== 429 && statuses[40], 429);
        assert.notEqual((await run(other)).status, 429);
    });

    test('a chat flood is cut off with a message', async () => {
        const owner = await s.user();
        const { roomId } = await s.project(owner);
        const socket = await s.socket(owner.token);
        const joined = nextEvent(socket, 'roomUsers');
        socket.emit('joinRoom', { roomId });
        await joined;
        const limited = nextEvent(socket, 'rate-limited');
        for (let i = 0; i < 15; i++) socket.emit('chatMessage', { roomId, text: `spam ${i}` });
        assert.equal((await limited).event, 'chatMessage');
    });
});

describe('errors', () => {
    test('a database failure in an async route gets an answer instead of hanging', async (t) => {
        const User = require('../models/User');
        const me = await s.user();
        t.mock.method(User, 'find', () => { throw new Error('database is down'); });
        t.mock.method(console, 'error', () => {});
        const res = await s.api.get('/api/friends/search?q=someone').set('x-auth-token', me.token).timeout(2000);
        assert.equal(res.status, 500);
        assert.deepEqual(res.body, { msg: 'Server Error', requestId: res.headers['x-request-id'] }); // no details for the visitor
    });
});

describe('response headers', () => {
    test('API answers can not be framed, sniffed or run as a page', async () => {
        const { headers } = await s.api.get('/api/health');
        assert.equal(headers['content-security-policy'], "default-src 'none';frame-ancestors 'none'");
        assert.equal(headers['x-content-type-options'], 'nosniff');
        assert.match(headers['strict-transport-security'], /max-age=\d{7,}/);
        assert.equal(headers['x-powered-by'], undefined);
    });

    test('deployed apps keep working: no such headers there', async () => {
        const { headers } = await s.api.get('/apps/not-there/');
        assert.equal(headers['content-security-policy'], undefined);
    });
});

describe('project files', () => {
    test('members can write files; outsiders can not even list them', async () => {
        const [owner, outsider] = [await s.user(), await s.user()];
        const { projectId } = await s.project(owner);
        const as = (u, req) => req.set('x-auth-token', u.token);

        const made = await as(owner, s.api.post('/api/files')).send({ projectId, path: 'src/index.js', content: 'let a = 1;' });
        assert.equal(made.status, 200);
        const list = await as(owner, s.api.get(`/api/files/project/${projectId}`));
        assert.deepEqual(list.body.map(f => f.path), ['src/index.js']);

        assert.equal((await as(outsider, s.api.get(`/api/files/project/${projectId}`))).status, 403);
        assert.equal((await as(outsider, s.api.get(`/api/files/${made.body._id}`))).status, 403);
        assert.equal((await as(outsider, s.api.put(`/api/files/${made.body._id}`)).send({ content: 'x' })).status, 403);
    });
});

describe('answers stay small', () => {
    test('the file list has no contents, and is compressed', async () => {
        const owner = await s.user();
        const { projectId } = await s.project(owner);
        const content = 'console.log("hello");\n'.repeat(500);
        await s.api.post('/api/execute/upload-files-json').set('x-auth-token', owner.token)
            .send({ projectId, files: Array.from({ length: 30 }, (_, i) => ({ filePath: `src/file${i}.js`, content })) });

        const list = await s.api.get(`/api/files/project/${projectId}`).set('x-auth-token', owner.token);
        assert.equal(list.body.length, 31); // with the folder
        assert.ok(list.body.every(f => f.path && f._id && f.content === undefined));
        assert.equal(list.headers['content-encoding'], 'gzip');

        const one = await s.api.get(`/api/files/${list.body.find(f => !f.isFolder)._id}`).set('x-auth-token', owner.token);
        assert.equal(one.body.content, content);
    });
});

describe('database', () => {
    const id = '0123456789abcdef01234567';
    const queries = {
        'notifications of a user': () => require('../models/Notification').find({ user: id }).sort({ date: -1 }).limit(100),
        'an invite to a room': () => require('../models/Notification').find({ user: id, type: 'invite', relatedId: id }),
        'my rooms': () => require('../models/Room').find({ $or: [{ owner: id }, { members: id }] }).sort({ updatedAt: -1 }),
        'projects of a room': () => require('../models/Project').find({ room: id }).sort({ updatedAt: -1 }),
        'files of a project': () => require('../models/File').find({ project: id }).sort({ path: 1 }),
        'messages of a room': () => require('../models/Message').find({ room: id, parent: null }).sort({ createdAt: -1 }).limit(50)
    };
    for (const [name, query] of Object.entries(queries)) {
        test(`${name}: found and sorted with an index`, async () => {
            await query().model.init(); // the indexes exist
            const plan = JSON.stringify((await query().explain('queryPlanner')).queryPlanner.winningPlan);
            assert.match(plan, /IXSCAN/);
            assert.doesNotMatch(plan, /COLLSCAN|"SORT"/); // no reading everything, no sorting in memory
        });
    }

    test('a new project tells every other member of the room once', async () => {
        const [owner, ...members] = await Promise.all([1, 2, 3].map(() => s.user()));
        const { roomId } = await s.project(owner, members);
        const res = await s.api.post('/api/projects').set('x-auth-token', owner.token).send({ name: 'Together', roomId, projectType: 'Python Script' });
        assert.ok(res.status < 300, res.text);
        const told = await require('../models/Notification').find({ message: /created project "Together"/ }).lean();
        assert.deepEqual(told.map(n => String(n.user)).sort(), members.map(m => String(m.id)).sort());
    });
});

describe('file history', () => {
    test('keeps every save, and what was there before the first one', async () => {
        const [owner, stranger] = [await s.user(), await s.user()];
        const { projectId } = await s.project(owner);
        const File = require('../models/File');
        const FileVersion = require('../models/FileVersion');
        const file = await File.create({ name: 'a.js', path: 'a.js', project: projectId, content: 'original' });
        const as = (req, user = owner) => req.set('x-auth-token', user.token);
        const save = (content) => as(s.api.put(`/api/files/${file.id}`)).send({ content });
        const versions = async () => (await as(s.api.get(`/api/files/${file.id}/versions`))).body;

        await save('second');
        await save('second'); // nothing new
        await save('third');
        const list = await versions();
        assert.deepEqual(list.map(v => [v.by, v.size]), [[owner.username, 5], [owner.username, 6], [null, 8]]);
        const oldest = await as(s.api.get(`/api/files/${file.id}/versions/${list[2].id}`));
        assert.equal(oldest.body.content, 'original');
        assert.equal((await as(s.api.get(`/api/files/${file.id}/versions`), stranger)).status, 403);

        // Another file's version can't be read through this one
        const other = await File.create({ name: 'b.js', path: 'b.js', project: projectId, content: '' });
        assert.equal((await as(s.api.get(`/api/files/${other.id}/versions/${list[0].id}`))).status, 404);

        const { KEEP, remember } = require('../utils/fileHistory');
        for (let i = 0; i < KEEP + 5; i++) await remember({ file: { _id: file._id, project: file.project, content: `v${i}` }, userId: owner.id });
        assert.equal((await versions()).length, KEEP);

        await as(s.api.delete(`/api/projects/${projectId}`));
        assert.equal(await FileVersion.countDocuments({ project: projectId }), 0);
    });
});

describe('searching a project', () => {
    test('finds text with its place, only in projects you may see', async () => {
        const [owner, stranger] = [await s.user(), await s.user()];
        const { projectId } = await s.project(owner);
        await s.api.post('/api/execute/upload-files-json').set('x-auth-token', owner.token).send({
            projectId,
            files: [
                { filePath: 'src/a.js', content: 'let Total = 1;\r\n    total(total);\n' },
                { filePath: 'src/b.js', content: 'a.*b costs $5\n' },
                { filePath: 'min.js', content: `${'x'.repeat(5000)}needle${'y'.repeat(5000)}` }
            ]
        });
        const search = (params, user = owner) => s.api.get(`/api/files/project/${projectId}/search`).query(params).set('x-auth-token', user.token);

        const any = (await search({ q: 'total' })).body;
        assert.equal(any.total, 3);
        assert.deepEqual(any.files.map(f => f.path), ['src/a.js']);
        assert.deepEqual(any.files[0].matches[1], { line: 2, column: 5, preview: 'total(total);', at: 0 });
        assert.equal((await search({ q: 'Total', case: 1 })).body.total, 1);

        // Special characters are just characters
        assert.deepEqual((await search({ q: 'a.*b costs $' })).body.files.map(f => f.path), ['src/b.js']);

        const [match] = (await search({ q: 'needle' })).body.files[0].matches;
        assert.ok(match.preview.length <= 160);
        assert.equal(match.preview.slice(match.at, match.at + 6), 'needle');

        assert.equal((await search({ q: 'x' })).status, 400);
        assert.equal((await search({ q: 'total' }, stranger)).status, 403);
    });
});

describe('project secrets', () => {
    test('are listed by name only, and never sent along with the project', async () => {
        const owner = await s.user();
        const { projectId, roomId } = await s.project(owner);
        const as = (req) => req.set('x-auth-token', owner.token);
        const saved = await as(s.api.put(`/api/projects/${projectId}/env`)).send({ envVars: [{ key: 'API_KEY', value: 'very-secret-42' }] });
        assert.deepEqual(saved.body.envVars, [{ key: 'API_KEY', preview: '••••••42' }]);

        const answers = await Promise.all([
            as(s.api.get(`/api/projects/${projectId}`)),
            as(s.api.get(`/api/projects/room/${roomId}`)),
            as(s.api.put(`/api/projects/${projectId}`)).send({ name: 'Renamed' })
        ]);
        for (const res of answers) {
            assert.equal(res.status, 200);
            assert.doesNotMatch(res.text, /envVars|API_KEY/);
        }
        // Renaming the project must not lose them
        assert.equal((await as(s.api.get(`/api/projects/${projectId}/env`))).body.envVars.length, 1);
    });
});

describe('request size', () => {
    const mb = (n) => 'x'.repeat(n * 1024 * 1024);

    test('a big file can be saved by a member', async () => {
        const owner = await s.user();
        const { projectId } = await s.project(owner);
        const res = await s.api.post('/api/files').set('x-auth-token', owner.token).send({ projectId, path: 'data.csv', content: mb(5) });
        assert.equal(res.status, 200);
    });

    // Only announces a body, so an answer shows that the server decided before reading it
    const announce = (method, path) => new Promise((resolve, reject) => {
        const req = http.request(`${s.url}${path}`, {
            method, headers: { 'Content-Type': 'application/json', 'Content-Length': 2 * 1024 * 1024 }
        }, (res) => { resolve(res.statusCode); req.destroy(); });
        req.on('error', reject);
        req.flushHeaders();
    });

    test('big bodies are refused everywhere else, and from anyone not signed in', async () => {
        const owner = await s.user();
        assert.equal((await s.api.put('/api/profile').set('x-auth-token', owner.token).send({ bio: mb(2) })).status, 413);
        assert.equal((await s.api.post('/api/auth/login').send({ email: mb(2) })).status, 413);
        assert.equal(await announce('POST', '/api/files'), 401);
    });
});

describe('voice channels', () => {
    test('names keep their letters, and the website may rename them', async () => {
        const owner = await s.user();
        const { roomId } = await s.project(owner);
        const made = await s.api.post(`/api/rooms/${roomId}/voice-channels`).set('x-auth-token', owner.token).send({ name: '  Class   discussions ' });
        assert.ok(made.body.channels.some(c => c.name === 'Class discussions'), JSON.stringify(made.body));

        const preflight = await s.api.options(`/api/rooms/${roomId}/voice-channels/x`)
            .set('Origin', 'http://localhost:5173').set('Access-Control-Request-Method', 'PATCH');
        assert.match(preflight.headers['access-control-allow-methods'], /PATCH/);
    });
});

describe('sockets', () => {
    test('a socket without a valid token cannot connect', async () => {
        await assert.rejects(s.socket('nonsense'), /Invalid token/);
    });

    test('chat reaches the room, and only the room', async () => {
        const [owner, member, outsider] = [await s.user(), await s.user(), await s.user()];
        const { roomId } = await s.project(owner, [member]);
        const [a, b, c] = await Promise.all([owner, member, outsider].map(u => s.socket(u.token)));

        for (const socket of [a, b]) {
            const joined = nextEvent(socket, 'roomUsers');
            socket.emit('joinRoom', { roomId });
            await joined;
        }
        const refused = nextEvent(c, 'room-error');
        c.emit('joinRoom', { roomId });
        assert.match((await refused).msg, /not a member/);

        let leaked = false;
        c.on('message', () => { leaked = true; });
        // "... has joined the room" may still be on its way, so wait for this message and not just the next one
        const got = new Promise((resolve, reject) => {
            setTimeout(reject, 3000, new Error('the message did not arrive')).unref();
            b.on('message', m => { if (m.text === 'hello') resolve(m); });
        });
        a.emit('chatMessage', { roomId, text: 'hello' });
        assert.equal((await got).text, 'hello');
        c.emit('chatMessage', { roomId, text: 'let me in' });
        await new Promise(r => setTimeout(r, 100));
        assert.equal(leaked, false);
    });

    test('presence lists every tab once, and notices a closed tab', async () => {
        const [owner, member] = [await s.user(), await s.user()];
        const { roomId } = await s.project(owner, [member]);
        const join = async (u) => {
            const socket = await s.socket(u.token);
            const joined = nextEvent(socket, 'roomUsers');
            socket.emit('joinRoom', { roomId });
            return { socket, users: (await joined).map(x => x.username) };
        };
        const first = await join(owner);
        await join(member);
        const third = await join(owner);
        assert.deepEqual(third.users, [owner.username, member.username, owner.username]);
        const left = nextEvent(first.socket, 'roomUsers');
        third.socket.disconnect();
        assert.deepEqual((await left).map(x => x.username), [owner.username, member.username]);
    });

    test('a notification reaches all of a person\'s tabs, and friends show as online', async () => {
        const [one, two] = [await s.user(), await s.user()];
        const tabs = [await s.socket(two.token), await s.socket(two.token)];
        const got = Promise.all(tabs.map(tab => nextEvent(tab, 'new-notification')));
        await s.api.post('/api/friends/request').set('x-auth-token', one.token).send({ userId: two.id });
        assert.match((await got)[0].message, /friend request/);
        await s.api.post(`/api/friends/${one.id}/accept`).set('x-auth-token', two.token);

        const friendsOfOne = async () => (await s.api.get('/api/friends').set('x-auth-token', one.token)).body.friends;
        assert.equal((await friendsOfOne())[0].online, true);
        tabs.forEach(tab => tab.disconnect());
        await new Promise(r => setTimeout(r, 100));
        assert.equal((await friendsOfOne())[0].online, false);
    });

    test('two people editing one file end up with the same text', async () => {
        const Y = require('yjs');
        const File = require('../models/File');
        const [owner, member] = [await s.user(), await s.user()];
        const { projectId } = await s.project(owner, [member]);
        const file = await File.create({ name: 'a.txt', path: 'a.txt', project: projectId, content: 'middle' });
        const open = async (u) => {
            const socket = await s.socket(u.token);
            await socket.emitWithAck('collab:join-project', { projectId });
            const { state } = await socket.emitWithAck('collab:open-file', { projectId, fileId: file.id });
            const doc = new Y.Doc();
            Y.applyUpdate(doc, new Uint8Array(state));
            doc.on('update', (update, origin) => origin !== 'remote' && socket.emit('collab:sync-update', { projectId, fileId: file.id, update }));
            socket.on('collab:sync-update', ({ update }) => Y.applyUpdate(doc, new Uint8Array(update), 'remote'));
            return { socket, text: doc.getText('monaco') };
        };
        const [one, two] = [await open(owner), await open(member)];
        const both = Promise.all([nextEvent(one.socket, 'collab:sync-update'), nextEvent(two.socket, 'collab:sync-update')]);
        one.text.insert(0, 'start ');
        two.text.insert(6, ' end');
        await both;
        assert.equal(one.text.toString(), 'start middle end');
        assert.equal(two.text.toString(), 'start middle end');
    });
});
