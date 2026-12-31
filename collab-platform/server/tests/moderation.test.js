// Blocking accounts, taking down published apps, and reports.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFile } = require('child_process');
const { startServer, nextEvent } = require('./helpers/server');

let s;
let admin;
before(async () => {
    s = await startServer();
    admin = await makeAdmin();
});
after(() => s.stop());

const models = (name) => require(`../models/${name}`);
const makeAdmin = async () => {
    const user = await s.user();
    await models('User').updateOne({ _id: user.id }, { isAdmin: true });
    return user;
};
const call = (method, url, user, body) => {
    const req = s.api[method](url);
    if (user) req.set('x-auth-token', user.token);
    return body ? req.send(body) : req;
};
const page = Buffer.from('<h1>hello</h1>').toString('base64');
/** A published app: { owner, projectId, slug } */
const publish = async (owner, members) => {
    const { projectId } = await s.project(owner, members);
    const res = await call('post', `/api/deployments/${projectId}/publish`, owner, { files: [{ path: 'index.html', data: page }] });
    assert.equal(res.status, 201);
    return { owner, projectId, slug: res.body.deployment.slug };
};
const opens = async (slug) => (await s.api.get(`/apps/${slug}/`).set('Accept', 'text/html')).status;
const mod = (url, body = {}, user = admin) => call('post', `/api/moderation${url}`, user, body);

describe('who may moderate', () => {
    test('nobody but admins, and the rights end at once', async () => {
        const user = await s.user();
        for (const url of ['/reports', '/apps', '/users', '/log']) {
            assert.equal((await call('get', `/api/moderation${url}`, user)).status, 404);
            assert.equal((await call('get', `/api/moderation${url}`)).status, 401);
        }
        assert.equal((await mod(`/users/${admin.id}/block`, { reason: 'mine now' }, user)).status, 404);

        const former = await makeAdmin();
        assert.equal((await call('get', '/api/moderation/log', former)).status, 200);
        await models('User').updateOne({ _id: former.id }, { $unset: { isAdmin: 1 } });
        assert.equal((await call('get', '/api/moderation/log', former)).status, 404);
    });

    test('nobody can make themselves an admin, or see who is one', async () => {
        const user = await s.user();
        await call('post', '/api/auth/register', null, { username: 'sneaky', email: 'sneaky@example.test', password: 'long enough', isAdmin: true });
        await call('put', '/api/profile', user, { bio: 'hi', isAdmin: true });
        await call('post', '/api/profile', user, { bio: 'hi', isAdmin: true });
        assert.equal(await models('User').countDocuments({ username: { $in: ['sneaky', user.username] }, isAdmin: true }), 0);

        assert.equal((await call('get', '/api/auth', admin)).body.isAdmin, true);
        const seen = await call('get', `/api/profile/user/${admin.id}`, user);
        assert.doesNotMatch(JSON.stringify(seen.body), /isAdmin/);
    });

    test('the command gives and takes the rights', async () => {
        const user = await s.user();
        const run = (...args) => new Promise(resolve => execFile(process.execPath, ['scripts/admin.js', ...args], {
            cwd: path.join(__dirname, '..'), env: { ...process.env, MONGO_URI: s.mongoUri }
        }, (err, stdout, stderr) => resolve({ failed: !!err, text: stdout + stderr })));
        assert.match((await run('grant', user.username)).text, new RegExp(`Admins: .*\\b${user.username}\\b`));
        assert.equal((await call('get', '/api/moderation/log', user)).status, 200);
        assert.doesNotMatch((await run('revoke', user.username)).text, new RegExp(`\\b${user.username}\\b`));
        assert.equal((await run('grant', 'nobody-here')).failed, true);
    });
});

describe('blocking an account', () => {
    test('ends requests, connections and new sign-ins, until it is unblocked', async () => {
        const account = { username: 'mallory', email: 'mallory@example.test', password: 'long enough' };
        const { token } = (await call('post', '/api/auth/register', null, account)).body;
        const mallory = { token, id: String((await models('User').findOne({ username: 'mallory' }))._id) };
        const socket = await s.socket(token);
        const told = nextEvent(socket, 'account-blocked');
        const closed = nextEvent(socket, 'disconnect');

        assert.equal((await mod(`/users/${mallory.id}/block`)).status, 400, 'needs a reason');
        assert.equal((await mod(`/users/${mallory.id}/block`, { reason: 'spam' })).status, 200);
        assert.equal((await told).reason, 'spam');
        await closed;

        const refused = await call('get', '/api/rooms/myrooms', mallory);
        assert.equal(refused.status, 401);
        assert.equal(refused.body.msg, 'This account is blocked: spam');
        await assert.rejects(s.socket(token), /blocked: spam/);
        const login = await call('post', '/api/auth/login', null, account);
        assert.equal(login.status, 403);
        assert.equal(login.body.token, undefined);
        const guess = await call('post', '/api/auth/login', null, { ...account, password: 'wrong password' });
        assert.equal(guess.body.msg, 'Invalid Credentials');

        assert.equal((await mod(`/users/${mallory.id}/block`, { reason: 'again' })).status, 409);
        assert.equal((await mod(`/users/${mallory.id}/unblock`)).status, 200);
        assert.equal((await call('get', '/api/rooms/myrooms', mallory)).status, 200);
        assert.equal((await call('post', '/api/auth/login', null, account)).status, 200);
    });

    test('an admin can\'t be blocked', async () => {
        const other = await makeAdmin();
        assert.equal((await mod(`/users/${other.id}/block`, { reason: 'fight' })).status, 409);
        assert.equal((await mod('/users/not-an-id/block', { reason: 'typo' })).status, 404);
        assert.equal((await call('get', '/api/auth', other)).status, 200);
    });

    test('takes down the account\'s apps, and brings back only those', async () => {
        const [owner, friend] = [await s.user(), await s.user()];
        const [bad, fine] = [await publish(owner), await publish(owner)];
        const others = await publish(friend, [owner]);
        await mod(`/apps/${bad.slug}/take-down`, { reason: 'phishing' });

        await mod(`/users/${owner.id}/block`, { reason: 'phishing' });
        assert.deepEqual([await opens(bad.slug), await opens(fine.slug), await opens(others.slug)], [404, 404, 200]);
        await mod(`/users/${owner.id}/unblock`);
        assert.deepEqual([await opens(bad.slug), await opens(fine.slug)], [404, 200]);
    });

    test('the last list is used while the database is away', async (t) => {
        const user = await s.user();
        await mod(`/users/${user.id}/block`, { reason: 'spam' });
        const { blockReason } = require('../utils/blocked');
        const real = models('User').find;
        t.mock.method(models('User'), 'find', function (filter, ...rest) {
            if (filter?.['blocked.at']) throw new Error('database is down');
            return real.call(this, filter, ...rest);
        });
        t.mock.method(console, 'error', () => {});
        const now = Date.now();
        t.mock.method(Date, 'now', () => now + 60000);
        assert.equal(await blockReason(user.id), 'spam');
        assert.equal(await blockReason(admin.id), null);
        assert.equal(console.error.mock.callCount(), 1, 'one try, not one per request');
    });
});

describe('taking down an app', () => {
    test('closes it everywhere, and its team can\'t get around it', async () => {
        const owner = await s.user();
        const { projectId, slug } = await publish(owner);
        await call('put', `/api/deployments/${projectId}/gallery`, owner, { listed: true, forkable: true });
        const listed = async () => (await call('get', '/api/gallery')).body.items.some(a => a.slug === slug);
        assert.equal(await opens(slug), 200);
        assert.equal(await listed(), true);

        assert.equal((await mod(`/apps/${slug}/take-down`, { reason: 'copies a bank' })).status, 200);
        assert.equal(await opens(slug), 404);
        assert.equal(await listed(), false);
        assert.equal((await call('post', `/api/gallery/${slug}/like`, owner)).status, 404);
        assert.equal((await call('post', `/api/apps/${slug}/access`, owner)).status, 404);

        const again = await call('post', `/api/deployments/${projectId}/publish`, owner, { files: [{ path: 'index.html', data: page }] });
        assert.equal(again.status, 400);
        assert.match(again.body.message, /copies a bank/);
        assert.equal((await call('post', `/api/deployments/${projectId}/rollback`, owner, { version: 1 })).status, 400);
        assert.equal((await call('delete', `/api/deployments/${projectId}`, owner)).status, 403);
        const { deployment } = (await call('get', `/api/deployments/${projectId}`, owner)).body;
        assert.equal(deployment.takenDown.reason, 'copies a bank');
        assert.equal(await models('Notification').countDocuments({ user: owner.id, message: /copies a bank/ }), 1);

        assert.equal((await mod(`/apps/${slug}/restore`)).status, 200);
        assert.equal(await opens(slug), 200);
        assert.equal(await listed(), true);
        assert.equal((await mod(`/apps/${slug}/restore`)).status, 404);
    });

    test('it can be found by the address that somebody sends', async () => {
        const { slug } = await publish(await s.user());
        for (const q of [slug, `https://api.example.com/apps/${slug}/login.html`, `https://${slug}.apps.example.com/`]) {
            const { body } = await call('get', `/api/moderation/apps?q=${encodeURIComponent(q)}`, admin);
            assert.deepEqual(body.map(a => a.slug), [slug], q);
        }
        assert.deepEqual((await call('get', '/api/moderation/apps?q=(((', admin)).body, []);
    });
});

describe('reports', () => {
    test('reach the admins once per app, and close with a decision', async () => {
        const { slug } = await publish(await s.user());
        const people = [await s.user(), await s.user()];
        const tell = (user, body) => call('post', `/api/apps/${slug}/report`, user, body);
        assert.equal((await tell(null, { reason: 'phishing' })).status, 401);
        assert.equal((await tell(people[0], { reason: 'ugly' })).status, 400);
        for (const user of [people[0], people[0], people[1]]) {
            assert.equal((await tell(user, { reason: 'phishing', details: 'asks for my password' })).status, 201);
        }
        const mine = async () => (await call('get', '/api/moderation/reports', admin)).body.find(r => r.slug === slug);
        const open = await mine();
        assert.equal(open.count, 2, 'one per person');
        assert.equal(open.app.slug, slug);
        assert.equal(open.reports[0].details, 'asks for my password');
        assert.equal(await models('Notification').countDocuments({ user: admin.id, message: new RegExp(slug) }), 1);

        assert.equal((await mod(`/reports/${slug}/dismiss`)).body.dismissed, 2);
        assert.equal(await mine(), undefined);
        await tell(people[0], { reason: 'malware' });
        await mod(`/apps/${slug}/take-down`, { reason: 'malware' });
        assert.equal(await mine(), undefined);
        const { body: log } = await call('get', '/api/moderation/log', admin);
        assert.deepEqual(log.slice(0, 2).map(r => [r.action, r.target, r.by]), [['take-down', slug, admin.username], ['dismiss-reports', slug, admin.username]]);
    });

    test('a private app can\'t be probed with a report', async () => {
        const owner = await s.user();
        const { projectId, slug } = await publish(owner);
        await call('put', `/api/deployments/${projectId}/visibility`, owner, { visibility: 'private' });
        const [hidden, missing] = await Promise.all([slug, 'does-not-exist'].map(async name => call('post', `/api/apps/${name}/report`, await s.user(), { reason: 'other' })));
        assert.deepEqual([hidden.status, hidden.body], [missing.status, missing.body]);
    });
});
