// Three servers, one database and one Redis: two "api" servers and the "live" one.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { io: connect } = require('socket.io-client');
const { startServer, nextEvent } = require('./helpers/server');
const { startRedis } = require('./helpers/redis');
const { startProcess } = require('./helpers/process');

let s; // the database, and helpers to put data in it
let redis;
let live;
let apis;
const sockets = [];

before(async () => {
    s = await startServer();
    redis = await startRedis();
    const env = { MONGO_URI: s.mongoUri, REDIS_URL: redis.url };
    [live, ...apis] = await Promise.all([
        startProcess({ ...env, SERVER_ROLE: 'live', PORT: '58241' }),
        startProcess({ ...env, SERVER_ROLE: 'api', PORT: '58242' }),
        startProcess({ ...env, SERVER_ROLE: 'api', PORT: '58243' })
    ]);
});
after(async () => {
    sockets.forEach(x => x.disconnect());
    await Promise.all([live, ...(apis || [])].map(p => p?.stop()));
    await redis?.stop();
    await s.stop();
});

const socketFor = async (user) => {
    const socket = connect(live.url, { transports: ['websocket'], auth: { token: user.token }, reconnection: false });
    sockets.push(socket);
    await nextEvent(socket, 'connect');
    return socket;
};
const post = (server, path, user, body) => request(server.url).post(path).set('x-auth-token', user.token).send(body);

describe('several servers', () => {
    test('a request to one server reaches people connected to another', async () => {
        const [one, two] = [await s.user(), await s.user()];
        const socket = await socketFor(two);
        const got = nextEvent(socket, 'new-notification');
        assert.equal((await post(apis[0], '/api/friends/request', one, { userId: two.id })).status, 201);
        assert.match((await got).message, /friend request/);

        await post(apis[1], `/api/friends/${one.id}/accept`, two);
        const list = await request(apis[1].url).get('/api/friends').set('x-auth-token', one.token);
        assert.equal(list.body.friends[0].online, true);
    });

    test('password guesses are counted together', async () => {
        const guess = (server) => request(server.url).post('/api/auth/login').send({ email: 'target@example.test', password: 'x' });
        for (let i = 0; i < 10; i++) assert.equal((await guess(apis[i % 2])).status, 400, `guess ${i}`);
        assert.equal((await guess(apis[0])).status, 429);
        assert.equal((await guess(apis[1])).status, 429);
    });

    test('an api server asks the live one about voice channels', async () => {
        const owner = await s.user();
        const { roomId } = await s.project(owner);
        const socket = await socketFor(owner);
        const joined = nextEvent(socket, 'voice:state');
        socket.emit('joinRoom', { roomId });
        await joined;

        const changed = nextEvent(socket, 'voice:state');
        const made = await post(apis[0], `/api/rooms/${roomId}/voice-channels`, owner, { name: 'Standup' });
        assert.equal(made.status, 201);
        assert.ok((await changed).channels.some(c => c.name === 'Standup'));
    });

    test('deleting a project works from an api server', async () => {
        const owner = await s.user();
        const { projectId } = await s.project(owner);
        const res = await request(apis[0].url).delete(`/api/projects/${projectId}`).set('x-auth-token', owner.token);
        assert.equal(res.status, 200);
        assert.equal(await require('../models/Project').countDocuments({ _id: projectId }), 0);
    });

    test('an api server refuses work that lives in another server\'s memory', async () => {
        const owner = await s.user();
        assert.equal((await post(apis[0], '/api/execute/run-project', owner, {})).status, 421);
        const socket = connect(apis[0].url, { transports: ['websocket'], auth: { token: owner.token }, reconnection: false });
        sockets.push(socket);
        await assert.rejects(nextEvent(socket, 'connect', 700));
    });

    test('a block on one api server closes connections on the live one, and soon counts everywhere', async () => {
        const [admin, user] = [await s.user(), await s.user()];
        await require('../models/User').updateOne({ _id: admin.id }, { isAdmin: true });
        const socket = await socketFor(user);
        const mine = (server) => request(server.url).get('/api/rooms/myrooms').set('x-auth-token', user.token);
        assert.equal((await mine(apis[1])).status, 200);

        const told = nextEvent(socket, 'account-blocked');
        const closed = nextEvent(socket, 'disconnect');
        assert.equal((await post(apis[0], `/api/moderation/users/${user.id}/block`, admin, { reason: 'spam' })).status, 200);
        assert.equal((await told).reason, 'spam');
        await closed;
        assert.equal((await mine(apis[0])).status, 401);
        for (const deadline = Date.now() + 11000; (await mine(apis[1])).status !== 401;) {
            assert.ok(Date.now() < deadline, 'the other server still lets them in');
            await new Promise(r => setTimeout(r, 250));
        }
    });

    test('without the live server: an honest error for what needs it, and the rest works', async () => {
        const owner = await s.user();
        const { projectId } = await s.project(owner);
        assert.equal(await live.stop(), 0, live.output());
        const res = await request(apis[0].url).delete(`/api/projects/${projectId}`).set('x-auth-token', owner.token);
        assert.equal(res.status, 500);
        assert.equal(await require('../models/Project').countDocuments({ _id: projectId }), 1, 'nothing was deleted');
        assert.equal((await request(apis[1].url).get('/api/rooms/myrooms').set('x-auth-token', owner.token)).status, 200);
    });
});
