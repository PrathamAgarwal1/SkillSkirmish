// tests/helpers/redis.js — just enough of Redis to test with, for computers that don't have it.
// CI sets TEST_REDIS_URL, so the same tests also run against the real one.
const net = require('net');

/** Reads complete commands (arrays of byte strings) from a stream of chunks. */
const createParser = (onCommand) => {
    let buffer = Buffer.alloc(0);
    return (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
            let at = 0;
            const line = () => {
                const end = buffer.indexOf('\r\n', at);
                if (end < 0) return null;
                const text = buffer.toString('latin1', at, end);
                at = end + 2;
                return text;
            };
            const head = line();
            if (head === null) return;
            const args = [];
            for (let i = 0; i < Number(head.slice(1)); i++) {
                const size = line();
                if (size === null || buffer.length < at + Number(size.slice(1)) + 2) return;
                args.push(buffer.subarray(at, at + Number(size.slice(1))));
                at += Number(size.slice(1)) + 2;
            }
            buffer = buffer.subarray(at);
            onCommand(args);
        }
    };
};

const encode = (value) => {
    if (value instanceof Error) return Buffer.from(`-ERR ${value.message}\r\n`);
    if (value === null) return Buffer.from('$-1\r\n');
    if (typeof value === 'number') return Buffer.from(`:${value}\r\n`);
    if (value?.ok) return Buffer.from(`+${value.ok}\r\n`);
    if (Array.isArray(value)) return Buffer.concat([Buffer.from(`*${value.length}\r\n`), ...value.map(encode)]);
    const bytes = Buffer.from(value);
    return Buffer.concat([Buffer.from(`$${bytes.length}\r\n`), bytes, Buffer.from('\r\n')]);
};

const startFakeRedis = async () => {
    const data = new Map(); // key -> { value, until }
    const clients = new Set(); // { socket, channels, patterns }
    const get = (key) => {
        const entry = data.get(key);
        if (entry && entry.until <= Date.now()) data.delete(key);
        return data.get(key);
    };
    const add = (key, n) => {
        const entry = get(key) || { value: 0, until: Infinity };
        entry.value = Number(entry.value) + n;
        data.set(key, entry);
        return entry.value;
    };
    const matches = (pattern, channel) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(channel);

    const run = (name, args) => {
        const text = args.map(a => a.toString('latin1'));
        switch (name) {
            case 'PING': return { ok: 'PONG' };
            case 'CLIENT': case 'SELECT': case 'QUIT': return { ok: 'OK' };
            case 'SET': {
                const [key, value, ...options] = text;
                if (options.includes('NX') && get(key)) return null;
                const px = options.indexOf('PX');
                data.set(key, { value, until: px < 0 ? Infinity : Date.now() + Number(options[px + 1]) });
                return { ok: 'OK' };
            }
            case 'INCR': return add(text[0], 1);
            case 'DECR': return add(text[0], -1);
            case 'DEL': return data.delete(text[0]) ? 1 : 0;
            case 'PTTL': { const e = get(text[0]); return !e ? -2 : e.until === Infinity ? -1 : e.until - Date.now(); }
            case 'PUBSUB': return text.slice(1).flatMap(channel => [channel, [...clients].filter(c => c.channels.has(channel)).length]);
            case 'PUBLISH': {
                const [channel, message] = [text[0], args[1]];
                let receivers = 0;
                for (const c of clients) {
                    if (c.channels.has(channel)) { c.socket.write(encode(['message', channel, message])); receivers++; }
                    for (const p of c.patterns) if (matches(p, channel)) { c.socket.write(encode(['pmessage', p, channel, message])); receivers++; }
                }
                return receivers;
            }
            default: return new Error(`unknown command '${name}'`);
        }
    };

    const server = net.createServer((socket) => {
        const client = { socket, channels: new Set(), patterns: new Set() };
        clients.add(client);
        socket.on('close', () => clients.delete(client));
        socket.on('error', () => {});
        let queued = null; // commands between MULTI and EXEC
        socket.on('data', createParser(([first, ...args]) => {
            const name = first.toString().toUpperCase();
            const subscription = /^(P?)(UN)?SUBSCRIBE$/.exec(name);
            if (subscription) {
                const set = subscription[1] ? client.patterns : client.channels;
                for (const arg of args) {
                    set[subscription[2] ? 'delete' : 'add'](arg.toString('latin1'));
                    socket.write(encode([name.toLowerCase(), arg, client.channels.size + client.patterns.size]));
                }
            } else if (name === 'MULTI') {
                queued = [];
                socket.write(encode({ ok: 'OK' }));
            } else if (name === 'EXEC') {
                const results = queued.map(([n, a]) => run(n, a));
                queued = null;
                socket.write(encode(results));
            } else if (queued) {
                queued.push([name, args]);
                socket.write(encode({ ok: 'QUEUED' }));
            } else {
                socket.write(encode(run(name, args)));
            }
        }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        url: `redis://127.0.0.1:${server.address().port}`,
        stop: () => {
            for (const c of clients) c.socket.destroy();
            return new Promise(resolve => server.close(resolve));
        }
    };
};

/** The Redis from TEST_REDIS_URL, or the stand-in. */
const startRedis = async () => (process.env.TEST_REDIS_URL
    ? { url: process.env.TEST_REDIS_URL, stop: async () => {} }
    : startFakeRedis());

module.exports = { startRedis };
