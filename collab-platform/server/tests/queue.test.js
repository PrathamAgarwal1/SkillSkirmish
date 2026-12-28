const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createQueue } = require('../utils/queue');

const tick = () => new Promise(resolve => setImmediate(resolve));
/** A job that ends when we say so. */
const job = () => {
    const j = { started: false };
    j.work = () => { j.started = true; return new Promise((resolve, reject) => { j.finish = resolve; j.fail = reject; }); };
    return j;
};

describe('work queue', () => {
    test('runs a few at a time, in order, and tells the others their place', async () => {
        const queue = createQueue({ concurrency: 2 });
        const jobs = [job(), job(), job(), job()];
        const places = [[], [], [], []];
        const results = jobs.map((j, i) => queue.run(j.work, { onPosition: n => places[i].push(n) }));
        await tick();
        assert.deepEqual(jobs.map(j => j.started), [true, true, false, false]);
        assert.deepEqual(places, [[], [], [1], [2]]);

        jobs[1].finish('b');
        await tick();
        assert.deepEqual(jobs.map(j => j.started), [true, true, true, false]);
        assert.deepEqual(places[3], [2, 1]);

        jobs[0].finish('a'); jobs[2].finish('c');
        await tick();
        jobs[3].finish('d');
        assert.deepEqual(await Promise.all(results), ['a', 'b', 'c', 'd']);
        assert.deepEqual(queue.stats(), { active: 0, waiting: 0 });
    });

    test('a failed job makes room for the next one', async () => {
        const queue = createQueue({ concurrency: 1 });
        const [bad, good] = [job(), job()];
        const failed = assert.rejects(queue.run(bad.work), /broken/);
        const ok = queue.run(good.work);
        await tick();
        bad.fail(new Error('broken'));
        await failed;
        await tick();
        good.finish('fine');
        assert.equal(await ok, 'fine');
    });

    test('refuses new work when the line is too long', async () => {
        const queue = createQueue({ concurrency: 1, maxWaiting: 1 });
        const [a, b] = [job(), job()];
        const running = [queue.run(a.work), queue.run(b.work)];
        await assert.rejects(queue.run(job().work), /very busy/);
        a.finish(); await tick(); b.finish();
        await Promise.all(running);
    });
});
