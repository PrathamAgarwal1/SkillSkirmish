// utils/lifecycle.js — stopping without losing anyone's work.
//
// A host stops a server with SIGTERM on every deploy, and kills it some seconds later. In between:
//   1. report "not ready", so new visitors are sent elsewhere
//   2. run the clean-up steps in order (save open documents, close sockets, close the database)
//   3. give up after a deadline: a stuck step must not block the next version
let draining = false;
const isDraining = () => draining;

/** steps: [[name, async fn], ...]. Every step runs, even when an earlier one failed. */
const runSteps = async (steps, { graceMs = 10000, log = console } = {}) => {
    let clean = true;
    const work = (async () => {
        for (const [name, step] of steps) {
            try {
                await step();
            } catch (err) {
                clean = false;
                log.error(`[shutdown] ${name} failed: ${err.message}`);
            }
        }
    })();
    let timer;
    const deadline = new Promise(resolve => { timer = setTimeout(() => resolve('late'), graceMs); });
    if (await Promise.race([work, deadline]) === 'late') {
        clean = false;
        log.error(`[shutdown] Not finished after ${graceMs} ms, stopping anyway`);
    }
    clearTimeout(timer);
    return clean;
};

const stopOnSignal = (steps, options) => {
    for (const signal of ['SIGTERM', 'SIGINT']) {
        process.on(signal, async () => {
            if (draining) return;
            draining = true;
            console.log(`[shutdown] ${signal}: saving and closing...`);
            const clean = await runSteps(steps, options);
            console.log('[shutdown] Done');
            process.exit(clean ? 0 : 1);
        });
    }
};

module.exports = { runSteps, stopOnSignal, isDraining };
