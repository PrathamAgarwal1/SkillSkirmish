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

describe('run history', () => {
    test('a finished run is kept with its output, and shown only to members', async (t) => {
        const { open } = pretendDriver(t);
        let end;
        t.mock.method(driver, 'exec', ({ execId, onData, onExit }) => {
            if (execId !== 'run') { setImmediate(onExit, 0); return {}; }
            onData('starting\nTypeError: x is not a function\n', 'stderr');
            end = onExit;
            return { write() {}, kill: async () => onExit(137) };
        });
        const [owner, stranger] = [await s.user(), await s.user()];
        const { projectId } = await s.project(owner);
        await require('../models/File').create({ name: 'index.js', path: 'index.js', project: projectId, content: 'x()' });
        const get = (path, user = owner) => s.api.get(`/api/runs/${path}`).set('x-auth-token', user.token);

        const start = async () => {
            const running = runner.runProject(projectId, { io: s.io, userId: owner.id });
            await until(() => open.length > 0);
            open.pop()();
            assert.equal((await running).success, true);
        };
        await start();
        end(1);
        await until(() => !runner.isProjectRunning(projectId));
        await start();
        await runner.stopProject(projectId, s.io);

        const Run = require('../models/Run');
        for (let i = 0; i < 100 && await Run.countDocuments({ project: projectId }) < 2; i++) await new Promise(r => setTimeout(r, 10));
        const [stopped, crashed] = (await get(`project/${projectId}`)).body;
        assert.deepEqual([stopped.outcome, crashed.outcome, crashed.exitCode, crashed.by], ['stopped', 'failed', 1, owner.username]);
        assert.equal(crashed.output, undefined); // only when asked for
        assert.match((await get(crashed.id)).body.output, /TypeError/);
        assert.equal((await get(crashed.id, stranger)).status, 403);
    });

    test('test results are read inside the sandbox and kept with the run', async (t) => {
        const commands = [];
        t.mock.method(driver, 'ensureWorkspace', async () => {});
        t.mock.method(driver, 'exec', ({ execId, cmd, onData, onExit }) => {
            commands.push(cmd);
            if (execId.startsWith('results')) onData('<testsuites><testcase name="adds" time="0.002" classname="test" file="/workspace/sum.test.js"/></testsuites>', 'stdout');
            else onData('1 passed', 'stdout');
            setImmediate(onExit, 0);
            return { write() {}, kill() {} };
        });
        const owner = await s.user();
        const { projectId } = await s.project(owner);
        const missing = await runner.runTests(projectId, undefined, owner.id, s.io);
        assert.equal(missing.success, false);
        await require('../models/File').create({ name: 'sum.test.js', path: 'sum.test.js', project: projectId, content: '' });
        assert.equal((await runner.runTests(projectId, undefined, owner.id, s.io)).success, true);

        const get = (path) => s.api.get(`/api/runs/${path}`).set('x-auth-token', owner.token);
        let run;
        for (let i = 0; i < 100 && !run; i++) { [run] = (await get(`project/${projectId}`)).body; }
        assert.deepEqual([run.kind, run.passed, run.failed], ['tests', 1, 0]);
        const { tests } = (await get(run.id)).body;
        assert.equal(tests[0].file, 'sum.test.js');
        assert.match(commands.at(-1), /^head -c \d+ \.ss-test-results\.xml; rm -f/);
    });

    test('the browser reports its own runs, and long output is cut', async () => {
        const owner = await s.user();
        const { projectId } = await s.project(owner);
        const report = (body) => s.api.post('/api/runs').set('x-auth-token', owner.token).send({ projectId, ...body });
        const res = await report({ kind: 'file', label: 'main.py', target: 'main.py', exitCode: 1, durationMs: 40, output: `${'x'.repeat(50000)}THE END` });
        assert.equal(res.status, 201);
        assert.equal(res.body.outcome, 'failed');
        const { output } = (await s.api.get(`/api/runs/${res.body.id}`).set('x-auth-token', owner.token)).body;
        assert.ok(output.length < 33000 && output.endsWith('THE END'));
        assert.equal((await report({ kind: 'anything' })).status, 400);
        assert.equal((await report({ kind: 'tests', format: 'anything' })).status, 400);
        const tests = await report({ kind: 'tests', format: 'jest', exitCode: 1, results: JSON.stringify({ testResults: [{ name: 'a', assertionResults: [{ title: 't', status: 'failed' }] }] }) });
        assert.deepEqual([tests.body.passed, tests.body.failed], [0, 1]);
    });
});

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
