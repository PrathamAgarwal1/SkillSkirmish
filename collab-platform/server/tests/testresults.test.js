// How a project's tests are found, and how what test programs write is read.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { testPlans } = require('../sandbox/testPlan');
const { parseResults } = require('../utils/testResults');

let dir;
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-tests-')); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const write = (files) => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
    }
    return Object.keys(files);
};
const plans = (env, files) => testPlans({ env }, dir, write(files));

describe('finding tests', () => {
    test('uses the framework that the project uses', () => {
        assert.equal(plans('node', { 'package.json': { devDependencies: { vitest: '3' } } })[0].label, 'Vitest');
        assert.equal(plans('node', { 'package.json': { devDependencies: { jest: '30' } } })[0].label, 'Jest');
        assert.equal(plans('node', { 'package.json': {}, 'sum.test.js': '' })[0].label, 'Node.js tests');
        assert.equal(plans('python', { 'app.py': '', 'tests/test_app.py': '' })[0].label, 'pytest');
        assert.equal(plans('go', { 'go.mod': '', 'main_test.go': '' })[0].label, 'go test');
    });

    test('keeps the files that a test script names', () => {
        const [plan] = plans('node', { 'package.json': { scripts: { test: 'node --test --test-timeout=5000 checks/*.js' } } });
        assert.match(plan.cmd, /^node --test --test-reporter=spec .* --test-timeout=5000 checks\/\*\.js$/);
    });

    test('a front end and a back end have a suite each', () => {
        const found = plans('fullstack', {
            'web/package.json': { devDependencies: { vitest: '3' } }, 'api/requirements.txt': '', 'api/tests/test_api.py': ''
        });
        assert.deepEqual(found.map(p => [p.label, p.root]), [['pytest (api)', 'api'], ['Vitest (web)', 'web']]);
    });

    test('a project without tests has none', () => {
        assert.deepEqual(plans('node', { 'package.json': { scripts: { test: 'echo "no test specified" && exit 1' } }, 'latest.js': '' }), []);
    });
});

describe('reading results', () => {
    test('node --test, really run', () => {
        const files = write({
            'package.json': {},
            'lib/sum.test.js': `const { test, describe } = require('node:test'); const assert = require('node:assert');
describe('sums', () => { test('adds', () => {}); test('carries <10> & "more"', () => assert.equal(9 + 1, 11)); test.skip('later', () => {}); });`
        });
        const [plan] = testPlans({ env: 'node' }, dir, files);
        const { NODE_TEST_CONTEXT, ...env } = process.env; // this test runs inside a test runner itself
        assert.throws(() => execFileSync(process.execPath, plan.cmd.split(' ').slice(1), { cwd: dir, env, stdio: 'pipe' }));
        const results = parseResults(plan.format, fs.readFileSync(path.join(dir, plan.file), 'utf8'), { files });
        assert.deepEqual(results.map(t => [t.name, t.suite, t.file, t.status]), [
            ['adds', 'sums', 'lib/sum.test.js', 'passed'],
            ['carries <10> & "more"', 'sums', 'lib/sum.test.js', 'failed'],
            ['later', 'sums', 'lib/sum.test.js', 'skipped']
        ]);
        assert.match(results[1].message, /10 == 11/);
        assert.equal(results[1].line, 2);
    });

    test('node --test of Node 22, which leaves out the files', () => {
        const xml = `<?xml version="1.0" encoding="utf-8"?><testsuites>
<testcase name="says &amp;quot;hi&amp;quot;" time="0.001" classname="test"/>
<testcase name="bad" time="0.002" classname="test" failure="1 == 2"><failure type="testCodeFailure" message="1 == 2">
[Error: 1 == 2] { cause: AssertionError: 1 == 2
    at check (/home/project/lib/check.js:9:3)
    at TestContext.&lt;anonymous> (file:///home/project/lib/b.test.js:7:5) }
</failure></testcase></testsuites>`;
        const read = (files) => parseResults('junit', xml, { files }).map(t => [t.name, t.file, t.line]);
        assert.deepEqual(read(['lib/check.js', 'a.test.js', 'lib/b.test.js']), [['says "hi"', '', null], ['bad', 'lib/b.test.js', 7]]);
        assert.deepEqual(read(['lib/check.js', 'lib/b.test.js']), [['says "hi"', 'lib/b.test.js', null], ['bad', 'lib/b.test.js', 7]]);
    });

    test('pytest', () => {
        const xml = `<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="0" failures="1" skipped="1" tests="3" time="0.159"><testcase classname="tests.test_x.TestA" name="test_ok" time="0.001" /><testcase classname="tests.test_x" name="test_bad" time="0.028"><failure message="AssertionError: a &lt; b&#10;assert #x1B[94m1#x1B[39;49;00m == 2">def test_bad():
&gt;       assert 1 == 2
E       AssertionError: a &lt; b

tests/test_x.py:4: AssertionError</failure></testcase><testcase classname="tests.test_x" name="test_s" time="0.000"><skipped type="pytest.skip" message="later">x</skipped></testcase></testsuite></testsuites>`;
        const [ok, bad, skipped] = parseResults('junit', xml, { root: 'api', files: ['api/tests/test_x.py', 'web/x.js'] });
        assert.deepEqual([ok.suite, ok.file, ok.status], ['TestA', 'api/tests/test_x.py', 'passed']);
        assert.deepEqual([bad.suite, bad.status, bad.line], ['', 'failed', 4]);
        assert.match(bad.message, /^AssertionError: a < b\nassert 1 == 2/);
        assert.equal(skipped.status, 'skipped');
    });

    test('Jest and Vitest, with a file that could not start', () => {
        const report = { testResults: [
            { name: '/home/project/src/a.test.js', status: 'failed', assertionResults: [
                { title: 'works', ancestorTitles: ['a', 'b'], status: 'passed', duration: 2.4 },
                { title: 'breaks', ancestorTitles: [], status: 'failed', failureMessages: ['\u001b[31mError: no\u001b[39m\n at src/a.test.js:7:3'] }
            ] },
            { name: '/home/project/src/b.test.js', status: 'failed', assertionResults: [], message: 'Cannot find module' }
        ] };
        const results = parseResults('jest', JSON.stringify(report), { files: ['src/a.test.js', 'src/b.test.js'] });
        assert.deepEqual(results.map(t => [t.name, t.suite, t.file, t.status, t.line]), [
            ['works', 'a › b', 'src/a.test.js', 'passed', null],
            ['breaks', '', 'src/a.test.js', 'failed', 7],
            ['The file could not be run', '', 'src/b.test.js', 'failed', null]
        ]);
        assert.doesNotMatch(results[1].message, /\u001b/);
    });

    test('go test and cargo test', () => {
        const event = (e) => JSON.stringify({ Package: 'demo', ...e });
        const go = [event({ Action: 'run', Test: 'TestAdd' }), event({ Action: 'output', Test: 'TestAdd', Output: '    add_test.go:9: got 3\n' }),
            event({ Action: 'fail', Test: 'TestAdd', Elapsed: 0.02 }), event({ Action: 'pass', Test: 'TestOk', Elapsed: 0 }), event({ Action: 'fail' })].join('\n');
        assert.deepEqual(parseResults('go', go).map(t => [t.name, t.status, t.ms]), [['TestAdd', 'failed', 20], ['TestOk', 'passed', 0]]);

        const cargo = 'running 3 tests\ntest math::adds ... ok\ntest math::breaks ... FAILED\ntest slow ... ignored\n\nfailures:\n\n---- math::breaks stdout ----\nthread panicked at src/lib.rs:12:9:\nleft: 1\n\n\nfailures:\n    math::breaks\n';
        const results = parseResults('cargo', cargo);
        assert.deepEqual(results.map(t => [t.suite, t.name, t.status]), [['math', 'adds', 'passed'], ['math', 'breaks', 'failed'], ['', 'slow', 'skipped']]);
        assert.match(results[1].message, /^thread panicked[\s\S]*left: 1$/);
    });

    test('anything unreadable is an empty list', () => {
        for (const format of ['jest', 'junit', 'go', 'cargo', 'nothing']) assert.deepEqual(parseResults(format, '{broken'), []);
    });
});
