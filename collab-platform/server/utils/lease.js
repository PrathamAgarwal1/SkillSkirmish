// utils/lease.js — runs a scheduled job on one server only, however many are running.
//
// The database decides who goes first: taking the lease is one atomic update that matches only when
// the previous lease has run out. If a server crashes, its lease simply ends.
const os = require('os');
const Lease = require('../models/Lease');

const ME = `${os.hostname()}:${process.pid}`;

const acquire = async (name, ms, now = Date.now()) => {
    try {
        await Lease.findOneAndUpdate(
            { _id: name, until: { $lte: new Date(now) } },
            { $set: { owner: ME, until: new Date(now + ms) } },
            { upsert: true }
        );
        return true;
    } catch (err) {
        if (err.code === 11000) return false; // still held: the upsert ran into that document
        throw err;
    }
};

/** Gives a lease back early. Only the holder can. */
const release = (name) => Lease.deleteOne({ _id: name, owner: ME });

/**
 * Runs `job` unless any server started it less than `everyMs` ago. The lease is not given back when
 * the job is done: it is also what stops the next server, a second later, from repeating it.
 */
const runEvery = async (name, everyMs, job) => {
    if (!await acquire(name, everyMs)) return false;
    await job();
    return true;
};

module.exports = { acquire, release, runEvery };
