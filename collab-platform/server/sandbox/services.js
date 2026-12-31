// sandbox/services.js — projects made of a front end and a back end in separate folders.
//
// Both run in one sandbox. The front end gets the preview port. Its dev server forwards /api requests
// to the back end's port, the same way it does on the student's own computer.
const fs = require('fs');
const path = require('path');
const { APP_PORT } = require('./config');

const posix = path.posix;
const LAUNCHER = Buffer.from(fs.readFileSync(path.join(__dirname, 'launcher.js'))).toString('base64');

const FRONTENDS = [
    { dep: 'next', label: 'Next.js', cmd: 'npx next dev -H 0.0.0.0 -p $PORT' },
    { dep: 'vite', label: 'Vite app', cmd: 'npx vite --host 0.0.0.0 --port $PORT --strictPort' },
    { dep: 'react-scripts', label: 'Create React App', cmd: 'BROWSER=none HOST=0.0.0.0 npx react-scripts start' }
];
const NODE_SERVERS = ['express', 'fastify', 'koa', 'hono', '@nestjs/core'];
const PYTHON_ENTRIES = ['main.py', 'app.py', 'server.py', 'app/main.py', 'src/main.py'];
// Files where a front end says which address its API requests go to
const PROXY_FILES = ['vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'next.config.js', 'next.config.mjs', 'next.config.ts',
    'src/setupProxy.js', 'package.json'];
const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/;

const read = (...parts) => {
    try { return fs.readFileSync(path.join(...parts), 'utf8'); } catch { return ''; }
};
const parse = (text) => {
    try { return JSON.parse(text) || {}; } catch { return {}; }
};
const depth = (dir) => (dir ? dir.split('/').length : 0);

function nodeService(projectDir, dir) {
    const pkg = parse(read(projectDir, dir, 'package.json'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const scripts = pkg.scripts || {};
    if (NODE_SERVERS.some(d => deps[d])) {
        const script = scripts.dev ? 'dev' : scripts.start ? 'start' : null;
        // One script that already starts everything (concurrently, "npm --prefix client ...")
        const startsMore = /concurrently|npm-run-all|run-p|--prefix|\bcd\s|[^&]&(?!&)/.test(scripts[script] || '');
        // With a front end framework in the same package.json, the server renders or serves the pages itself
        if (!script || startsMore || FRONTENDS.some(f => deps[f.dep])) return null;
        const sources = ['', 'src/'].flatMap(d => ['index', 'server', 'app', 'main'].flatMap(f => ['js', 'ts', 'mjs', 'cjs'].map(e => `${d}${f}.${e}`)));
        const code = sources.map(f => read(projectDir, dir, f)).join('\n');
        const port = code.match(/\bPORT\s*(?:\|\||\?\?)\s*['"]?(\d{2,5})/) || code.match(/\.listen\(\s*(?:\{\s*port:\s*)?(\d{2,5})/);
        return { kind: 'backend', dir, label: 'Node.js server', cmd: script === 'dev' ? 'npm run dev' : 'npm start', port: port ? Number(port[1]) : 5000 };
    }
    const framework = FRONTENDS.find(f => deps[f.dep]);
    return framework ? { kind: 'frontend', dir, label: framework.label, cmd: framework.cmd } : null;
}

function pythonService(projectDir, dir, files) {
    for (const entry of PYTHON_ENTRIES) {
        if (!files.has(posix.join(dir, entry))) continue;
        const code = read(projectDir, dir, entry);
        const found = code.match(/^(\w+)\s*(?::\s*\w+\s*)?=\s*(FastAPI|Flask)\s*\(/m);
        if (!found) continue;
        const [, variable, framework] = found;
        const module = entry.replace(/\.py$/, '').replace(/\//g, '.');
        const port = code.match(/\bport\s*=\s*(\d{2,5})/);
        return {
            kind: 'backend', dir, label: framework, python: true, port: port ? Number(port[1]) : framework === 'Flask' ? 5000 : 8000,
            cmd: framework === 'Flask'
                ? `flask --app ${module}:${variable} run --host 0.0.0.0 --port $PORT --debug`
                : `uvicorn ${module}:${variable} --host 0.0.0.0 --port $PORT --reload`
        };
    }
    return null;
}

/** The port the front end forwards API requests to, or null if it doesn't forward any. */
const proxyPort = (projectDir, dir) => {
    for (const file of PROXY_FILES) {
        const text = read(projectDir, dir, file);
        // In package.json only the "proxy" setting counts, not a URL in some script
        const match = (file === 'package.json' ? JSON.stringify(parse(text).proxy || '') : text).match(LOCAL_URL);
        if (match) return Number(match[1]);
    }
    return null;
};

/** `node -e` command for launcher.js. Base64 needs no quoting in any shell. */
const launchCommand = (services, root) => {
    const up = '../'.repeat(depth(root));
    const plan = { up, services: services.map(({ name, dir, cmd, port }) => ({ name, dir, cmd, port })) };
    return `node -e "eval(atob(process.argv[1]))" ${LAUNCHER} ${Buffer.from(JSON.stringify(plan)).toString('base64')} $PORT`;
};

/**
 * `single` is how the project would run with only its main part. Returns that config extended to run
 * everything, or null when the project isn't one front end plus one or more back ends.
 */
function detectServices(projectDir, files, single) {
    const all = new Set(files);
    // Parent folders too: backend/ may hold nothing but backend/app/main.py
    const dirs = [...new Set(files.filter(f => /(^|\/)(package\.json|\w+\.py)$/.test(f))
        .map(f => posix.dirname(f)).flatMap(d => [d, posix.dirname(d)]).map(d => (d === '.' ? '' : d)))]
        .filter(d => depth(d) <= 2)
        .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));

    const services = [];
    for (const dir of dirs) {
        // backend/app/main.py belongs to backend/, which was looked at before
        if (services.some(s => s.python && dir.startsWith(s.dir ? `${s.dir}/` : '') && !all.has(posix.join(dir, 'package.json')))) continue;
        const service = (all.has(posix.join(dir, 'package.json')) && nodeService(projectDir, dir)) || pythonService(projectDir, dir, all);
        if (service) services.push(service);
    }
    const frontends = services.filter(s => s.kind === 'frontend');
    const backends = services.filter(s => s.kind === 'backend');
    // Several front ends usually means a monorepo or a folder of exercises: running all of them would be a guess
    if (frontends.length !== 1 || backends.length < 1 || backends.length > 3) return null;

    const [frontend] = frontends;
    // A root package.json with its own start script already decides how the project runs
    const rootScripts = frontend.dir && !backends.some(b => b.dir === '') ? parse(read(projectDir, 'package.json')).scripts || {} : {};
    if (rootScripts.dev || rootScripts.start) return null;

    const forwardsTo = proxyPort(projectDir, frontend.dir);
    if (forwardsTo && backends.length === 1) backends[0].port = forwardsTo;
    const taken = new Set([APP_PORT]);
    const clash = forwardsTo === APP_PORT;
    for (const backend of backends) {
        while (taken.has(backend.port)) backend.port = backend.port === APP_PORT ? 5000 : backend.port + 1;
        taken.add(backend.port);
        backend.name = backend.dir || 'backend';
    }
    frontend.name = frontend.dir || 'frontend';

    let note = null;
    if (clash) {
        note = `The front end sends API requests to port ${APP_PORT}, which the preview itself needs. Change it to http://localhost:${backends[0].port} in ${posix.join(frontend.dir, 'vite.config.js')}.`;
    } else if (!forwardsTo) {
        note = `The page can't reach the back end yet. Add server: { proxy: { '/api': 'http://localhost:${backends[0].port}' } } to ` +
            `${posix.join(frontend.dir, 'vite.config.js')} and call addresses like /api/... in your code.`;
        if (frontend.label !== 'Vite app') note = `The page can't reach the back end yet. Forward /api to http://localhost:${backends[0].port} in the ${frontend.label} settings.`;
    }

    const ordered = [...backends, frontend];
    const python = backends.some(b => b.python);
    const install = [...single.install];
    for (const { dir } of backends.filter(b => b.python && all.has(posix.join(b.dir, 'requirements.txt')))) {
        if (install.some(s => s.dir === dir && s.sources.includes('requirements.txt'))) continue;
        install.push({
            dir, sources: ['requirements.txt'], stampFile: '.pydeps/.ss-installed',
            cmd: 'pip install --user --no-warn-script-location -r requirements.txt'
        });
    }
    // A Python project at the top only lists its Python packages
    if (!install.some(s => s.dir === frontend.dir && s.sources.includes('package.json'))) {
        install.push({
            dir: frontend.dir, sources: ['package.json', 'package-lock.json'], stampFile: 'node_modules/.ss-installed',
            cmd: 'npm install --no-audit --no-fund --loglevel=error'
        });
    }

    return {
        ...single,
        env: python ? 'fullstack' : 'node',
        label: `${frontend.label} + ${[...new Set(backends.map(b => b.label))].join(' + ')}`,
        install,
        targets: [
            {
                id: 'all', label: 'Front end + back end', preview: true, cmd: launchCommand(ordered, single.root), note,
                display: ordered.map(s => `${s.name} on port ${s.port || APP_PORT}`).join(', ')
            },
            // JupyterLab is only in the ML image
            ...single.targets.filter(t => t.id !== 'jupyter')
        ],
        services: ordered,
        single
    };
}

module.exports = { detectServices };
