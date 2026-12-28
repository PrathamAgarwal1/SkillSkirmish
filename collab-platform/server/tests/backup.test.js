// A backup that was never restored is only a hope.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { startServer } = require('./helpers/server');
const { backup, restore, verify } = require('../scripts/backup');

let s;
let dir;
before(async () => { s = await startServer(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-backup-')); });
after(async () => { fs.rmSync(dir, { recursive: true, force: true }); await s.stop(); });

test('everything comes back exactly as it was', async () => {
    const mongoose = require('mongoose');
    const owner = await s.user();
    const { projectId } = await s.project(owner);
    const File = require('../models/File');
    await File.insertMany(Array.from({ length: 450 }, (_, i) => ({ name: `f${i}.js`, path: `f${i}.js`, project: projectId, content: `// ünï ${i}\n{"$oid":"text, not an id"}` })));

    const db = mongoose.connection.db;
    // Types that plain JSON would lose
    await db.collection('odd').insertOne({ bytes: Buffer.from([0, 255, 10]), when: new Date(5), long: mongoose.mongo.BSON.Long.fromNumber(7), half: 0.5, nothing: null });
    const file = path.join(dir, 'a.jsonl.gz');
    const counts = await backup(db, file);
    assert.equal(counts.files, 450);
    assert.equal(fs.existsSync(`${file}.part`), false);

    const other = mongoose.connection.getClient().db('restored');
    await restore(other, file);
    for (const name of Object.keys(counts)) {
        const read = (d) => d.collection(name).find().sort({ _id: 1 }).toArray();
        assert.deepEqual(await read(other), await read(db), name);
    }
    await assert.rejects(restore(other, file), /not empty/); // never on top of something
});

test('a damaged or unfinished file is refused before anything is written', async () => {
    const good = fs.readFileSync(path.join(dir, 'a.jsonl.gz'));
    const bad = path.join(dir, 'bad.jsonl.gz');
    fs.writeFileSync(bad, good.subarray(0, good.length / 2));
    await assert.rejects(verify(bad), /damaged/);
    const lines = zlib.gunzipSync(good).toString().trim().split('\n');
    lines.splice(5, 1);
    fs.writeFileSync(bad, zlib.gzipSync(lines.join('\n')));
    await assert.rejects(verify(bad), /should have/);
    fs.writeFileSync(bad, 'hello');
    await assert.rejects(verify(bad), /damaged/);
});
