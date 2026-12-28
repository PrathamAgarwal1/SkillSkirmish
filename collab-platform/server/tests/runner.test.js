// The project runner with a pretend sandbox, to test what happens around it.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

let s;
let runner;
let driver;
before(async () => {
    s = await startServer();
    ({ driver } = require('../sandbox'));
    runner = require('../utils/projectRunner');
});
after(() => s.stop());

/** Replaces the parts of the driver that would need Docker. */
const pretendDriver = (t) => {
    const log = [];
    const open = [];
    t.mock.method(driver, 'ensureWorkspace', async (id) => { log.push(`open ${id}`); await new Promise(r => open.push(r)); });
    t.mock.method(driver, 'exec', ({ projectId, execId, onExit }) => {
        if (execId !== 'run') { setImmediate(onExit, 0); return {}; } // npm install
        log.push(`run ${projectId}`);
        return { write() {}, kill: async () => onExit(137) };
    });
    return { log, open };
};
const newProject = async () => {
    const owner = await s.user();
    const { projectId } = await s.project(owner);
    await require('../models/File').create({ name: 'index.js', path: 'index.js', project: projectId, content: 'console.log(1)' });
    return projectId;
};
const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(check()); };

describe('starting projects', () => {
    test('two people pressing Run together start it once', async (t) => {
        const { log, open } = pretendDriver(t);
        const id = await newProject();
        const first = runner.runProject(id, { io: s.io });
        const second = await runner.runProject(id, { io: s.io });
        assert.match(second.message, /already starting/);
        await until(() => open.length === 1);
        open[0]();
        assert.equal((await first).success, true);
        assert.deepEqual(log, [`open ${id}`, `run ${id}`]);
        assert.match((await runner.runProject(id, { io: s.io })).message, /already running/);
        await runner.stopProject(id, s.io);
        assert.equal(runner.isProjectRunning(id), false);
    });

    test('the fourth start waits until one of the others is ready', async (t) => {
        const { log, open } = pretendDriver(t);
        const ids = await Promise.all([1, 2, 3, 4].map(newProject));
        const runs = [];
        for (const id of ids) {
            runs.push(runner.runProject(id, { io: s.io }));
            await until(() => log.includes(`open ${id}`) || runner.getProjectPhase(id) === 'waiting');
        }
        assert.equal(log.length, 3);
        assert.equal(runner.getProjectPhase(ids[3]), 'waiting');
        open[0]();
        await until(() => log.includes(`open ${ids[3]}`));
        open.slice(1).forEach(go => go());
        assert.ok((await Promise.all(runs)).every(r => r.success));
        await Promise.all(ids.map(id => runner.stopProject(id, s.io)));
    });
});
