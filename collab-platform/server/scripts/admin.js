#!/usr/bin/env node
// scripts/admin.js — who may open the admin page (/admin on the website).
//
//   npm run admin -- list
//   npm run admin -- grant <username>
//   npm run admin -- revoke <username>
//
// Only somebody who can reach the database (MONGO_URI) can do this. That is on purpose: a stolen
// admin account then can't make more admins.
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../models/User');

const [action, username] = process.argv.slice(2);

(async () => {
    if (!['list', 'grant', 'revoke'].includes(action) || (action !== 'list' && !username)) {
        throw new Error('Usage: npm run admin -- list | grant <username> | revoke <username>');
    }
    if (!process.env.MONGO_URI) throw new Error('Set MONGO_URI');
    await mongoose.connect(process.env.MONGO_URI);
    if (action !== 'list') {
        const change = action === 'grant' ? { $set: { isAdmin: true } } : { $unset: { isAdmin: 1 } };
        const user = await User.findOneAndUpdate({ username, 'blocked.at': { $exists: false } }, change);
        if (!user) throw new Error(`There is no account "${username}", or it is blocked`);
    }
    const admins = await User.find({ isAdmin: true }).select('username').sort('username').lean();
    console.log(admins.length ? `Admins: ${admins.map(a => a.username).join(', ')}` : 'There are no admins');
})().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
}).finally(() => mongoose.disconnect());
