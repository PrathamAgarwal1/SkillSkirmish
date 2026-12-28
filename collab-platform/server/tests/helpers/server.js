// tests/helpers/server.js — runs the real API and Socket.IO server against a throwaway MongoDB.
// The database is downloaded on first use; set MONGOMS_SYSTEM_BINARY to use an installed mongod.
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret-that-is-long-enough';
process.env.SANDBOX_DRIVER = 'browser';
process.env.PROJECTS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-projects-'));

const mongoose = require('mongoose');
const request = require('supertest');
const { io: connect } = require('socket.io-client');
const { MongoMemoryServer } = require('mongodb-memory-server-core');

const startServer = async () => {
    const mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());

    const { createApp } = require('../../app');
    const { createRealtime } = require('../../realtime');
    const app = createApp();
    const server = http.createServer(app);
    const { io, userSocketMap } = createRealtime(server);
    app.set('socketio', io);
    app.set('userSocketMap', userSocketMap);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}`;

    const sockets = [];
    let users = 0;
    return {
        url,
        io,
        api: request(url),
        /** Creates an account straight in the database: { id, username, token } */
        async user(name = `user${++users}`) {
            const User = require('../../models/User');
            const jwt = require('jsonwebtoken');
            const doc = await User.create({ username: name, email: `${name}@example.test` });
            const token = jwt.sign({ user: { id: doc.id } }, process.env.JWT_SECRET, { expiresIn: '1h' });
            return { id: doc.id, username: name, token };
        },
        /** A room owned by `owner`, with one empty project in it. */
        async project(owner, members = []) {
            const Room = require('../../models/Room');
            const Project = require('../../models/Project');
            const room = await Room.create({ name: 'Test room', owner: owner.id, members: members.map(m => m.id) });
            const project = await Project.create({
                name: 'Test project', projectType: 'Node.js API', room: room._id, members: [owner, ...members].map(m => m.id)
            });
            return { roomId: room.id, projectId: project.id };
        },
        /** A connected Socket.IO client. */
        async socket(token) {
            const socket = connect(url, { transports: ['websocket'], auth: { token }, reconnection: false, forceNew: true });
            sockets.push(socket);
            await new Promise((resolve, reject) => {
                socket.once('connect', resolve);
                socket.once('connect_error', reject);
            });
            return socket;
        },
        async stop() {
            sockets.forEach(s => s.disconnect());
            await io.close();
            await mongoose.disconnect();
            await mongo.stop();
            fs.rmSync(process.env.PROJECTS_DIR, { recursive: true, force: true });
        }
    };
};

/** Resolves with the next `event`, or rejects after `ms`. */
const nextEvent = (socket, event, ms = 3000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No "${event}" within ${ms} ms`)), ms);
    socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
});

module.exports = { startServer, nextEvent };
