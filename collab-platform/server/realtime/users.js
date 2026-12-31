// realtime/users.js — reaching people, wherever and however often they are connected.
//
// Every socket joins a Socket.IO room named after its user. So one emit reaches all of a person's
// tabs, and it keeps working when sockets are spread over several servers.
const userRoom = (userId) => `user:${userId}`;

const emitToUser = (io, userId, event, payload) => {
    if (io && userId) io.to(userRoom(userId)).emit(event, payload);
};

/** Which of these users are connected right now? Returns a Set of ids. */
const onlineAmong = async (io, userIds) => {
    if (!io || !userIds.length) return new Set();
    const sockets = await io.in(userIds.map(userRoom)).fetchSockets();
    return new Set(sockets.map(s => s.data.userId));
};

/** Everyone connected to a room, as the client shows them: [{ userId, username, socketId }] */
const roomPresence = async (io, roomId) => {
    const sockets = await io.in(String(roomId)).fetchSockets();
    return sockets
        .sort((a, b) => (a.data.joined?.[roomId] || 0) - (b.data.joined?.[roomId] || 0))
        .map(s => ({ userId: s.data.userId, username: s.data.username, socketId: s.id }));
};

module.exports = { userRoom, emitToUser, onlineAmong, roomPresence };
