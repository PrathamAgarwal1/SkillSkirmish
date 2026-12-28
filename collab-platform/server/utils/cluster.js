// utils/cluster.js — running more than one server.
//
// SERVER_ROLE says what this one does:
//   all   everything (default: one server)
//   api   only requests that need nothing but the database. Run as many as you like.
//   live  what is kept in memory: sockets, open files, voice, battles and sandboxes. Run one.
//
// Sometimes an api server needs the live one, for example to stop a sandbox when its project is
// deleted. It then asks over Redis. Where the code runs is hidden: callers use `ask` either way.
const ROLES = ['all', 'api', 'live'];
const role = () => process.env.SERVER_ROLE || 'all';
const isLive = () => role() !== 'api';

let liveIo = null; // the live server's sockets
const handlers = {
    /** Edits a file that people have open right now. Null when nobody has: then the database is enough. */
    'file:edit': (projectId, fileId, edits) => {
        const key = `${projectId}:${fileId}`;
        const result = require('../services/collabManager').editDoc(key, JSON.parse(edits));
        if (!result) return null;
        liveIo?.to(`collab:${key}`).emit('collab:sync-update', { update: Buffer.from(result.update), senderId: 'server' });
        return result.content;
    },
    'project:stop': (id) => require('./projectRunner').stopAllForProject(id),
    'deployment:halt': (id) => require('../services/deployService').halt(id),
    'deployment:resume': (id) => require('../services/deployService').resume(id),
    'deployment:destroy': (id) => require('../services/deployService').destroyDeployment(id),
    'voice:state': (roomId) => require('../voice/voiceManager').roomState(roomId),
    /** The room's channels were edited in the database: reload them and tell everyone in the room */
    'voice:changed': async (roomId, deletedChannelId) => {
        const voice = require('../voice/voiceManager');
        if (deletedChannelId) voice.closeChannel(deletedChannelId);
        voice.invalidateRoom(roomId);
        await voice.broadcastRoom(roomId);
        return voice.roomState(roomId);
    }
};

const ask = async (io, name, ...args) => {
    if (!Object.hasOwn(handlers, name)) throw new Error(`Unknown request "${name}"`);
    if (isLive()) {
        liveIo = io || liveIo;
        return handlers[name](...args.map(a => (a == null ? a : String(a))));
    }

    const answers = await io.serverSideEmitWithAck('cluster:ask', { name, args: args.map(a => (a == null ? null : String(a))) });
    const answer = answers.find(Boolean); // the other api servers answer null
    if (!answer) throw Object.assign(new Error('The live server is not running'), { status: 503 });
    if (answer.error) throw Object.assign(new Error(answer.error), { status: answer.status });
    return answer.result;
};

/** Answers requests from other servers. */
const listen = (io) => {
    if (isLive()) liveIo = io;
    io.on('cluster:ask', async ({ name, args } = {}, reply) => {
        if (!isLive()) return reply(null);
        try {
            reply({ result: (await handlers[name](...args)) ?? null });
        } catch (err) {
            console.error(`[cluster] ${name}:`, err.message);
            reply({ error: err.message, status: err.status });
        }
    });
};

/** Middleware for routes that only the live server can answer. The proxy should never send them here. */
const liveOnly = (req, res, next) => {
    if (isLive()) return next();
    res.status(421).json({ success: false, msg: 'This request belongs to the live server. Check the proxy\'s routes.' });
};

module.exports = { ROLES, role, isLive, ask, listen, liveOnly };
