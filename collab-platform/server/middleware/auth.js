// server/middleware/auth.js
const { verifySession } = require('../utils/tokens');

module.exports = function (req, res, next) {
    const token = req.header('x-auth-token');
    if (!token) return res.status(401).json({ msg: 'No token, authorization denied' });

    try {
        req.user = { id: verifySession(token) };
    } catch {
        return res.status(401).json({ msg: 'Token is not valid' });
    }
    next();
};
