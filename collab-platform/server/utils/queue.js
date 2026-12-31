// utils/queue.js — does heavy work a few at a time, and lets the rest wait their turn.
//
// Thirty students pressing Run at the start of a class would start thirty "npm install" at once.
// That is slower for everybody than three at a time, and can use up the server's memory.
const createQueue = ({ concurrency, maxWaiting = 100 }) => {
    let active = 0;
    const waiting = []; // { start, onPosition }

    const announce = () => waiting.forEach((job, i) => job.onPosition(i + 1));

    const finished = () => {
        active--;
        const next = waiting.shift();
        if (!next) return;
        active++;
        next.start();
        announce(); // everyone moved up
    };

    /** Runs `work` when it is its turn. `onPosition(n)` tells how many places from the front it is. */
    const run = async (work, { onPosition = () => {} } = {}) => {
        if (active < concurrency) {
            active++;
        } else {
            if (waiting.length >= maxWaiting) throw new Error('The server is very busy right now. Please try again in a minute.');
            await new Promise((start) => {
                waiting.push({ start, onPosition });
                onPosition(waiting.length);
            });
        }
        try {
            return await work();
        } finally {
            finished();
        }
    };

    return { run, stats: () => ({ active, waiting: waiting.length }) };
};

module.exports = { createQueue };
