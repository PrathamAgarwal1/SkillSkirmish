// sandbox/testPlan.js — finds out how a project's tests are run.
//
// The test program writes its results to a file in a format made for programs (RESULTS_*), next to
// the normal output for people. utils/testResults.js reads that file.
const fs = require('fs');
const path = require('path');

// Names starting with ".ss-" are never copied into the project's own files (fileSync.js)
const RESULTS_XML = '.ss-test-results.xml';
const RESULTS_JSON = '.ss-test-results.json';

// The names that `node --test` looks for by itself
const JS_TEST = /(^|\/)(test\/.*|test-[^/]*|[^/]*[._-]test|test)\.[cm]?js$/;
const PY_TEST = /(^|\/)(test_[^/]*|[^/]*_test)\.py$/;

const readJson = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};
const folder = (file) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');
const inside = (root, file) => !root || file.startsWith(`${root}/`);

const JS_FRAMEWORKS = {
    vitest: { label: 'Vitest', format: 'jest', file: RESULTS_JSON, cmd: `npx vitest run --reporter=default --reporter=json --outputFile=${RESULTS_JSON}` },
    'react-scripts': { label: 'Jest', format: 'jest', file: RESULTS_JSON, cmd: `npx react-scripts test --watchAll=false --json --outputFile=${RESULTS_JSON}` },
    jest: { label: 'Jest', format: 'jest', file: RESULTS_JSON, cmd: `npx jest --json --outputFile=${RESULTS_JSON}` }
};
const NODE_REPORTERS = `--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=${RESULTS_XML}`;
const NODE_TESTS = { label: 'Node.js tests', runtime: 'node', format: 'junit', file: RESULTS_XML, cmd: `node --test ${NODE_REPORTERS}` };

/** Tests of the package in folder `root` ('' = the project itself), or null. */
const packageTests = (dir, root, files) => {
    const pkg = readJson(path.join(dir, root, 'package.json'));
    if (!pkg) return null;
    const script = String(pkg.scripts?.test || '');
    const installed = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [name, plan] of Object.entries(JS_FRAMEWORKS)) {
        // Every Create React App project has react-scripts, with or without tests
        if (installed[name] && (name !== 'react-scripts' || script.includes(name))) return { ...plan, runtime: 'node', root };
    }
    if (/^node\s[^&|;]*--test(?![\w-])/.test(script)) {
        return { ...NODE_TESTS, root, cmd: script.replace(/--test(?![\w-])/, `--test ${NODE_REPORTERS}`) };
    }
    return files.some(f => inside(root, f) && JS_TEST.test(f.slice(root ? root.length + 1 : 0))) ? { ...NODE_TESTS, root } : null;
};

/**
 * The project's test suites: [{ id, label, cmd, root, file, format, runtime }]. A project with a front
 * end and a back end can have several. `format` says how to read `file` (null: read the output).
 */
const testPlans = (config, dir, files) => {
    const plans = [];
    if (config.env === 'go' && files.some(f => f.endsWith('_test.go'))) {
        plans.push({ label: 'go test', runtime: 'go', format: 'go', file: RESULTS_JSON, root: config.root || '', cmd: `go test -json ./... > ${RESULTS_JSON}` });
    }
    if (config.env === 'rust') {
        plans.push({ label: 'cargo test', runtime: 'rust', format: 'cargo', file: null, root: config.root || '', cmd: 'cargo test' });
    }

    const pythonTests = files.filter(f => PY_TEST.test(f));
    if (pythonTests.length && ['python', 'ml', 'fullstack'].includes(config.env)) {
        // Where the Python part lives: the folder with its requirements.txt, else the project itself
        const root = files.filter(f => /(^|\/)requirements\.txt$/.test(f)).map(folder)
            .filter(r => pythonTests.every(f => inside(r, f))).sort((a, b) => b.length - a.length)[0] || '';
        // Installed when it is missing: only the tests need it, not the project
        const install = 'python -c "import pytest" 2>/dev/null || pip install --quiet --user pytest';
        plans.push({ label: 'pytest', runtime: 'python', format: 'junit', file: RESULTS_XML, root, cmd: `${install}; python -m pytest --junitxml=${RESULTS_XML} -p no:cacheprovider` });
    }

    const roots = files.filter(f => /(^|\/)package\.json$/.test(f)).map(folder).sort((a, b) => a.length - b.length);
    for (const root of roots) {
        const plan = packageTests(dir, root, files);
        // Tests in a sub-package also match the patterns of the package around it
        if (plan && !plans.some(p => p.cmd === NODE_TESTS.cmd && inside(p.root, root))) plans.push(plan);
    }
    // Node can run the tests of plain JavaScript files without a package.json
    if (!roots.length && files.some(f => JS_TEST.test(f))) plans.push({ ...NODE_TESTS, root: '' });

    return plans.slice(0, 5).map(p => ({ id: `${p.label}:${p.root}`, ...p, label: p.root ? `${p.label} (${p.root})` : p.label }));
};

module.exports = { testPlans };
