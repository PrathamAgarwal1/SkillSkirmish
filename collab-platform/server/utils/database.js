// utils/database.js — connects to MongoDB, and keeps trying when it isn't there yet.
//
// Mongoose repairs a connection that drops, but not one that never started. A database that was a
// few seconds late used to leave the server running without one until somebody restarted it.
const mongoose = require('mongoose');

const connect = async (uri, { maxDelayMs = 30000, log = console } = {}) => {
    for (let attempt = 1; ; attempt++) {
        try {
            await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
            return attempt;
        } catch (err) {
            // Wait longer each time, and not in step with the other servers
            const delay = Math.min(maxDelayMs, 500 * 2 ** attempt) * (0.5 + Math.random() / 2);
            log.error(`[database] ${err.message}. Trying again in ${Math.round(delay / 1000)} s`);
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
};

module.exports = { connect };
