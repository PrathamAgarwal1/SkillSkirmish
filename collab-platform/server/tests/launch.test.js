// The launch files repeat a few things that the code decides. These tests keep them the same.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '../../..', ...parts), 'utf8');

test('the proxy sends exactly the live server\'s routes to the live server', () => {
    const inCode = [...read('collab-platform/server/app.js').matchAll(/app\.use\('([^']+)', liveOnly,/g)].flatMap(m => [m[1], `${m[1]}/*`]);
    const inProxy = read('deploy/Caddyfile').match(/@live path (.+)/)[1].trim().split(/\s+/);
    assert.ok(inCode.length >= 6);
    assert.deepEqual(inProxy.sort(), ['/socket.io/*', ...inCode].sort());
});

test('the alerts only use metrics that exist', () => {
    const { register, watchLive } = require('../utils/metrics');
    watchLive({ of: () => ({ sockets: new Map() }) });
    const known = new Set(register.getMetricsAsArray().map(m => m.name));
    const used = read('deploy/alerts.yml').match(/\b(ss_|http_|nodejs_)[a-z0-9_]+/g).map(n => n.replace(/_(count|bucket|sum)$/, ''));
    assert.ok(used.length >= 5);
    for (const name of used) assert.ok(known.has(name), `${name} is not a metric of this server`);
});

test('every setting of the example is used by the compose file', () => {
    const compose = read('deploy/compose.yml');
    for (const [, name] of read('deploy/.env.example').matchAll(/^([A-Z0-9_]+)=/gm)) assert.ok(compose.includes(`\${${name}`) || compose.includes(`environment: ${name}`), name);
});

test('the website gets the same headers on Vercel and behind the proxy', () => {
    const caddy = read('deploy/Caddyfile');
    for (const { key, value } of JSON.parse(read('collab-platform/client/vercel.json')).headers[0].headers) {
        assert.ok(caddy.includes(`${key} ${value}`) || caddy.includes(`${key} "${value}"`), key);
    }
});
