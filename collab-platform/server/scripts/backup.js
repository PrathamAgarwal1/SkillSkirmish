#!/usr/bin/env node
// scripts/backup.js — saves the whole database to one compressed file, and puts it back.
//
//   npm run backup                          → backups/skillskirmish-2026-01-31T03-00-00.jsonl.gz
//   npm run backup -- my-backup.jsonl.gz
//   npm run restore -- my-backup.jsonl.gz   into MONGO_URI, which must be empty
//
// Needs only MONGO_URI, so it also works with a free MongoDB Atlas cluster, which has no backups of
// its own. Every line is one document. Written while people work, it is not one exact moment: a
// project saved halfway through can be newer than its room.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { once } = require('events');
const { pipeline } = require('stream/promises');
const { PassThrough } = require('stream');
const { mongo } = require('mongoose');

const { EJSON } = mongo.BSON; // keeps ids, dates and binary data apart from plain text
const BATCH = 200;
// Not worth keeping: who holds which lock right now
const SKIP = new Set(['leases']);

const collectionsOf = async (db) => (await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray())
    .map(c => c.name).filter(n => !n.startsWith('system.') && !SKIP.has(n)).sort();

/** Returns { collection: number of documents }. The file only gets its name once it is complete. */
const backup = async (db, file) => {
    const counts = {};
    const lines = new PassThrough();
    const part = `${file}.part`;
    const saved = pipeline(lines, zlib.createGzip(), fs.createWriteStream(part, { mode: 0o600 }));
    const write = async (value) => { if (!lines.write(`${EJSON.stringify(value, { relaxed: false })}\n`)) await once(lines, 'drain'); };

    await write({ format: 'skillskirmish-backup', version: 1, at: new Date() });
    for (const name of await collectionsOf(db)) {
        counts[name] = 0;
        for await (const doc of db.collection(name).find({}, { batchSize: BATCH })) {
            await write({ c: name, d: doc });
            counts[name]++;
        }
    }
    await write({ end: true, counts });
    lines.end();
    await saved;
    fs.renameSync(part, file);
    return counts;
};

async function* readLines(file) {
    const text = zlib.createGunzip();
    fs.createReadStream(file).on('error', err => text.destroy(err)).pipe(text).setEncoding('utf8');
    let rest = '';
    for await (const chunk of text) {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop();
        yield* lines;
    }
    if (rest) yield rest;
}

/** Reads the whole file and compares it with its own counts. Throws when it is damaged or cut off. */
const verify = async (file) => {
    const counts = {};
    let end = null;
    try {
        let first = true;
        for await (const line of readLines(file)) {
            const entry = JSON.parse(line);
            if (first && entry.format !== 'skillskirmish-backup') throw new Error('it is not a backup file');
            first = false;
            if (entry.end) end = EJSON.deserialize(entry).counts;
            else if (entry.c) counts[entry.c] = (counts[entry.c] || 0) + 1;
        }
        if (!end) throw new Error('it is not complete');
        for (const [name, n] of Object.entries(end)) {
            if ((counts[name] || 0) !== n) throw new Error(`${name} should have ${n} documents, not ${counts[name] || 0}`);
        }
    } catch (err) {
        throw new Error(`The backup is damaged: ${err.message}`);
    }
    return end;
};

/** Puts a backup into an empty database. Checks the file first, so a bad one changes nothing. */
const restore = async (db, file) => {
    const counts = await verify(file);
    for (const name of await collectionsOf(db)) {
        if (await db.collection(name).findOne({}, { projection: { _id: 1 } })) {
            throw new Error(`The database is not empty (${name} has documents). Restore into a new database, then point MONGO_URI at it.`);
        }
    }
    let name = null;
    let batch = [];
    const flush = async () => {
        if (batch.length) await db.collection(name).insertMany(batch, { ordered: false });
        batch = [];
    };
    for await (const line of readLines(file)) {
        const { c, d } = EJSON.parse(line, { relaxed: false });
        if (!c) continue;
        if (c !== name || batch.length >= BATCH) await flush();
        name = c;
        batch.push(d);
    }
    await flush();
    return counts; // the server creates the indexes when it starts
};

module.exports = { backup, verify, restore };

if (require.main === module) {
    require('dotenv').config({ quiet: true });
    const [command, given] = process.argv.slice(2);
    (async () => {
        if (!['backup', 'restore'].includes(command) || (command === 'restore' && !given)) throw new Error('Usage: npm run backup [-- file]  or  npm run restore -- file');
        if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set');
        const file = path.resolve(given || path.join('backups', `skillskirmish-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.jsonl.gz`));
        if (command === 'backup') fs.mkdirSync(path.dirname(file), { recursive: true });
        const client = await new mongo.MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 }).connect();
        try {
            const counts = command === 'backup' ? await backup(client.db(), file).then(() => verify(file)) : await restore(client.db(), file);
            const total = Object.values(counts).reduce((a, b) => a + b, 0);
            console.log(`${command === 'backup' ? 'Saved' : 'Restored'} ${total} documents from ${Object.keys(counts).length} collections: ${file}`);
        } finally {
            await client.close();
        }
    })().catch((err) => {
        console.error(err.message);
        process.exit(1);
    });
}
