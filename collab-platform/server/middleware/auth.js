// server/middleware/auth.js
const { verifySession } = require('../utils/tokens');
const { blockReason, blockedMessage } = require('../utils/blocked');

module.exports = async function (req, res, next) {
    const token = req.header('x-auth-token');
    if (!token) return res.status(401).json({ msg: 'No token, authorization denied' });

    let id;
    try {
        id = verifySession(token);
    } catch {
        return res.status(401).json({ msg: 'Token is not valid' });
    }
    const reason = await blockReason(id);
    if (reason !== null) return res.status(401).json({ msg: blockedMessage(reason), blocked: true });
    req.user = { id };
    next();
};
