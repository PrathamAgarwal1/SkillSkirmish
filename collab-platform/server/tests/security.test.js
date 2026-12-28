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

    test('a missing database stops production and only warns in development', () => {
        assert.equal(checkEnv({ ...good, MONGO_URI: '' }).errors.length, 1);
        const dev = checkEnv({ JWT_SECRET: good.JWT_SECRET });
        assert.deepEqual([dev.errors.length, dev.warnings.length], [0, 1]);
    });
});
