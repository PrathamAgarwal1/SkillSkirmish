// middleware/body.js — how large a request body may be.
//
// Reading a body costs memory before any route code runs. So by default it is small, and only the
// routes that carry project files accept large ones — after checking who is asking.
const express = require('express');
const auth = require('./auth');

const SMALL = '1mb';
const LARGE = '50mb';
// Files are stored in MongoDB, where one document can be at most 16 MB
const LARGE_PATHS = ['/api/files', '/api/execute/upload-files-json', '/api/deployments'];

const installBodyParsers = (app) => {
    // Once a parser has read the body, later ones skip the request
    app.use(LARGE_PATHS, auth, express.json({ limit: LARGE }));
    app.use(express.json({ limit: SMALL }));
    app.use(express.urlencoded({ limit: SMALL, extended: false }));
};

module.exports = { installBodyParsers };
