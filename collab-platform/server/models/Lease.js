// models/Lease.js — "I'm doing this job until then", so only one server does it. See utils/lease.js
const mongoose = require('mongoose');

module.exports = mongoose.model('Lease', new mongoose.Schema({
    _id: String, // the job's name
    owner: String,
    until: Date
}, { versionKey: false }));
