// middleware/asyncErrors.js — sends errors from async route handlers to the error handler.
//
// Express 4 doesn't look at the promise an async handler returns. When one failed outside a
// try/catch, nobody answered and the browser waited until it gave up. (Express 5 does this itself.)
const Layer = require('express/lib/router/layer');

const wrapped = Symbol('asyncErrors');

const install = () => {
    if (Layer.prototype[wrapped]) return;
    Layer.prototype[wrapped] = true;
    Layer.prototype.handle_request = function (req, res, next) {
        const fn = this.handle;
        if (fn.length > 3) return next(); // an error handler: not for normal requests
        try {
            const result = fn(req, res, next);
            if (result && typeof result.catch === 'function') {
                result.catch(err => next(err || new Error('Unknown error')));
            }
        } catch (err) {
            next(err);
        }
    };
};

module.exports = { install };
