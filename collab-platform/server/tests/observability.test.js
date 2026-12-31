// Request ids, structured logs and metrics.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');
const { installLogger, requestLog, requestId } = require('../utils/logger');

let s;
before(async () => { s = await startServer(); });
after(() => { delete process.env.METRICS_TOKEN; return s.stop(); });

describe('request ids', () => {
    test('every answer has one, and a proxy\'s id is kept', async () => {
        assert.match((await s.api.get('/api/gallery')).headers['x-request-id'], /^[\w-]{36}$/);
        const id = 'from-the-proxy-1';
        assert.equal((await s.api.get('/api/gallery').set('x-request-id', id)).headers['x-request-id'], id);
        // Could otherwise be used to write lines of one's own into the logs
        assert.notEqual((await s.api.get('/api/gallery').set('x-request-id', 'x" evil: "1')).headers['x-request-id'], 'x" evil: "1');
    });

    test('an id follows its own request, also when many run at once', async () => {
        const run = (id) => new Promise((resolve) => {
            const req = { path: '/', method: 'GET', get: () => id };
            requestLog(req, { set() {}, on() {} }, async () => {
                await new Promise(r => setTimeout(r, Math.random() * 20));
                resolve(requestId());
            });
        });
        const ids = Array.from({ length: 20 }, (_, i) => `request-${i}-id`);
        assert.deepEqual(await Promise.all(ids.map(run)), ids);
        assert.equal(requestId(), undefined);
    });
});

test('production logs are one JSON object per line, whatever is in them', () => {
    const lines = [];
    const target = {};
    installLogger({ env: { NODE_ENV: 'production', SERVER_ROLE: 'api' }, target, write: (line, level) => lines.push([level, line]) });
    target.error('It "broke":\n%s', new Error('no').message, { a: 1 });
    const [[level, line]] = lines;
    const entry = JSON.parse(line);
    assert.equal(line.includes('\n'), false);
    assert.deepEqual([level, entry.level, entry.role, entry.msg], ['error', 'error', 'api', 'It "broke":\nno { a: 1 }']);

    const untouched = {};
    installLogger({ env: {}, target: untouched });
    assert.deepEqual(untouched, {}); // plain text while developing
});

describe('metrics', () => {
    const get = (token) => s.api.get('/api/metrics').set('authorization', `Bearer ${token}`);

    test('are off without a token, and closed without the right one', async () => {
        assert.equal((await get('undefined')).status, 404);
        process.env.METRICS_TOKEN = 'a-long-metrics-token';
        assert.equal((await get('wrong')).status, 403);
        assert.equal((await get('a-long-metrics-token')).status, 200);
    });

    test('group requests by route, not by address', async () => {
        const user = await s.user();
        const { projectId } = await s.project(user);
        await s.api.get(`/api/files/project/${projectId}`).set('x-auth-token', user.token).expect(200);
        await s.api.get('/api/no-such-thing');
        const { text } = await get('a-long-metrics-token');
        assert.match(text, /http_request_duration_seconds_count\{method="GET",route="\/api\/files\/project\/:projectId",status="200"\} 1/);
        assert.match(text, /route="other",status="404"/);
        assert.match(text, /ss_database_up 1/);
        assert.match(text, /nodejs_eventloop_lag/);
        assert.equal(text.includes(projectId), false);
    });
});
