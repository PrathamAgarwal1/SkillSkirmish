const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { checkEnv } = require('../config/env');

describe('start-up settings', () => {
    const good = {
        NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40), SECRETS_KEY: 'y'.repeat(40),
        MONGO_URI: 'mongodb+srv://db.example.test/app', CLIENT_URL: 'https://site.example.test', SANDBOX_DRIVER: 'browser'
    };

    test('a complete production setup passes without warnings', () => {
        assert.deepEqual(checkEnv(good), { errors: [], warnings: [] });
    });

    test('refuses to start without a sign-in secret, everywhere', () => {
        assert.match(checkEnv({ ...good, JWT_SECRET: '' }).errors[0], /JWT_SECRET/);
        assert.match(checkEnv({ MONGO_URI: good.MONGO_URI }).errors[0], /JWT_SECRET/);
    });

    test('refuses to run users\' code unprotected in production, but allows it on a laptop', () => {
        assert.match(checkEnv({ ...good, SANDBOX_DRIVER: 'local' }).errors[0], /SANDBOX_DRIVER/);
        assert.deepEqual(checkEnv({ ...good, NODE_ENV: 'development', SANDBOX_DRIVER: 'local' }).errors, []);
    });

    test('several servers need Redis, and a role that exists', () => {
        assert.match(checkEnv({ ...good, SERVER_ROLE: 'api' }).errors[0], /REDIS_URL/);
        assert.match(checkEnv({ ...good, SERVER_ROLE: 'worker' }).errors[0], /one of all, api, live/);
        assert.deepEqual(checkEnv({ ...good, SERVER_ROLE: 'live', REDIS_URL: 'redis://localhost' }).errors, []);
    });

    test('a missing database stops production and only warns in development', () => {
        assert.equal(checkEnv({ ...good, MONGO_URI: '' }).errors.length, 1);
        const dev = checkEnv({ JWT_SECRET: good.JWT_SECRET });
        assert.deepEqual([dev.errors.length, dev.warnings.length], [0, 1]);
    });
});

describe('session tokens', () => {
    process.env.JWT_SECRET = 'test-only-secret-that-is-long-enough';
    const jwt = require('jsonwebtoken');
    const { signSession, verifySession, readSession } = require('../utils/tokens');
    const user = { user: { id: 'u1' } };

    test('round trip', () => assert.equal(verifySession(signSession('u1')), 'u1'));

    test('refuses tokens that choose another algorithm, or none', () => {
        assert.throws(() => verifySession(jwt.sign(user, process.env.JWT_SECRET, { algorithm: 'HS512' })), /invalid algorithm/);
        assert.throws(() => verifySession(jwt.sign(user, '', { algorithm: 'none' })));
    });

    test('refuses expired tokens, and passes made for one deployed app', () => {
        assert.throws(() => verifySession(jwt.sign(user, process.env.JWT_SECRET, { expiresIn: -1 })), /expired/);
        assert.throws(() => verifySession(jwt.sign({ typ: 'app', app: 'demo', sub: 'u1' }, process.env.JWT_SECRET)), /Not a session/);
        assert.equal(readSession('garbage'), null);
        assert.equal(readSession(undefined), null);
    });
});

describe('socket event limits', () => {
    const { createBucket } = require('../realtime/limits');

    test('allows a burst, then a steady rate', () => {
        const take = createBucket({ burst: 3, perSecond: 2 }, 0);
        assert.deepEqual([take(0), take(0), take(0), take(0)], [true, true, true, false]);
        assert.deepEqual([take(500), take(500)], [true, false]); // half a second gives one back
        assert.deepEqual([take(60000), take(60000), take(60000), take(60000)], [true, true, true, false]); // never more than a burst
    });
});
