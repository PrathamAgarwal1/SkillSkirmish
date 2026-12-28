// utils/tokens.js — the only place that signs and checks sign-in tokens (REST, sockets, gallery).
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const SESSION_SECONDS = 10 * 60 * 60;
// Always name the algorithm: otherwise the token itself gets a say in how it is checked
const ALGORITHM = 'HS256';

const signSession = (userId) => jwt.sign({ user: { id: String(userId) } }, process.env.JWT_SECRET, {
    algorithm: ALGORITHM, expiresIn: SESSION_SECONDS
});

/** The user id a session token belongs to. Throws when the token is invalid, expired or not a session. */
const verifySession = (token) => {
    const { user } = jwt.verify(String(token), process.env.JWT_SECRET, { algorithms: [ALGORITHM] });
    if (!user || typeof user.id !== 'string') throw new Error('Not a session token');
    return user.id;
};

/** Same, for pages that also work signed out: null instead of an error. */
const readSession = (token) => {
    try { return token ? verifySession(token) : null; } catch { return null; }
};

/** Compares two secrets in constant time, so the answer's speed doesn't tell how much was right. */
const sameSecret = (given, expected) => {
    const [a, b] = [given, expected].map(s => crypto.createHash('sha256').update(String(s)).digest());
    return crypto.timingSafeEqual(a, b);
};

module.exports = { signSession, verifySession, readSession, sameSecret, ALGORITHM };
