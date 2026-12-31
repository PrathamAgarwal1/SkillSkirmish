// sandbox/runConfig.js — figures out how to install, run, build and deploy a project from its files.
//
// Commands run with `sh` inside the sandbox and use $PORT for the app port (substituted by the runner).
const fs = require('fs');
const path = require('path');
const { planScaffold } = require('./scaffold');
const { detectServices } = require('./services');
const { detectByManifest, detectLooseFiles, detectAnywhere, isBuildOutput } = require('./compiled');

// Folders that are never part of the project's source (installs, caches, build output)
const IGNORED_DIRS = new Set(['node_modules', '.git', '.pydeps', '.ss', '.next', '.expo', '__pycache__',
    '.ipynb_checkpoints', '.venv', 'venv', '.cache', '.ss-site', '.gradle']);

const readText = (file) => {
    try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
};
const readJson = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};

/** Walks the project (skipping IGNORED_DIRS) and returns relative posix paths, capped for huge repos. */
const listFiles = (root, limit = 5000) => {
    const out = [];
    const walk = (dir, rel) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            if (out.length >= limit) return;
            if (e.isDirectory()) {
                if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith('.') && !isBuildOutput(dir, e.name)) walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name);
            } else {
                out.push(rel ? `${rel}/${e.name}` : e.name);
            }
        }
    };
    walk(root, '');
    return out;
};

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`; // single-quote for sh

const stamp = (dir, sources, stampFile) => ({ dir, sources, stampFile });

/** Every folder with a package.json (root first), so multi-package repos get all their deps. */
const nodeInstall = (files) => {
    const dirs = files.filter(f => f.endsWith('package.json') && !f.includes('node_modules/'))
        .map(f => path.posix.dirname(f))
        .map(d => (d === '.' ? '' : d))
        .sort((a, b) => a.split('/').length - b.split('/').length)
        .slice(0, 5);
    return dirs.map(d => ({
        ...stamp(d, ['package.json', 'package-lock.json'], 'node_modules/.ss-installed'),
        cmd: 'npm install --no-audit --no-fund --loglevel=error'
    }));
};

const pythonInstall = (files) => files.includes('requirements.txt')
    ? [{ ...stamp('', ['requirements.txt'], '.pydeps/.ss-installed'), cmd: 'pip install --user --no-warn-script-location -r requirements.txt' }]
    : [];

const STREAMLIT = (entry, dev) =>
    `streamlit run ${q(entry)} --server.port $PORT --server.address 0.0.0.0 --server.headless true ` +
    `--server.enableCORS false --server.enableXsrfProtection false${dev ? ' --server.runOnSave true' : ''}`;

const JUPYTER = 'jupyter lab --ip=0.0.0.0 --port=$PORT --no-browser --ServerApp.token="" --ServerApp.password="" ' +
    '--ServerApp.allow_origin="*" --ServerApp.disable_check_xsrf=True --ServerApp.root_dir=/workspace --LabApp.news_url=None';

function detectNode(dir, files, pkgPath) {
    const pkg = readJson(path.join(dir, pkgPath)) || {};
    const root = path.posix.dirname(pkgPath) === '.' ? '' : path.posix.dirname(pkgPath);
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const scripts = pkg.scripts || {};
    const install = nodeInstall(files);
    const base = { env: 'node', root, install };

    if (deps.expo) {
        return {
            ...base,
            label: 'Expo (React Native)',
            targets: [
                { id: 'web', label: 'Web preview', preview: true, cmd: 'npx expo start --web --port $PORT' },
                { id: 'phone', label: 'Phone (Expo Go, tunnel)', preview: false, cmd: 'npx expo start --tunnel --port $PORT' }
            ],
            deploy: { kind: 'static', build: 'npx expo export --platform web', output: 'dist' }
        };
    }
    if (deps.next) {
        return {
            ...base,
            label: 'Next.js',
            targets: [{ id: 'dev', label: 'Dev server', preview: true, cmd: 'npx next dev -H 0.0.0.0 -p $PORT' }],
            deploy: { kind: 'server', build: scripts.build ? 'npm run build' : 'npx next build', start: 'npx next start -H 0.0.0.0 -p $PORT' }
        };
    }
    const serverFramework = ['express', 'fastify', 'koa', 'hono', '@nestjs/core'].some(d => deps[d]);
    if (serverFramework && (scripts.start || scripts.dev)) {
        return {
            ...base,
            label: 'Node.js server',
            targets: [{ id: 'dev', label: 'Dev server', preview: true, cmd: scripts.dev ? 'npm run dev' : 'npm start' }],
            deploy: { kind: 'server', build: scripts.build ? 'npm run build' : null, start: scripts.start ? 'npm start' : 'npm run dev' }
        };
    }
    if (deps.vite) {
        return {
            ...base,
            label: 'Vite app',
            targets: [{ id: 'dev', label: 'Dev server', preview: true, cmd: 'npx vite --host 0.0.0.0 --port $PORT --strictPort' }],
            deploy: { kind: 'static', build: 'npx vite build', output: 'dist' }
        };
    }
    if (deps['react-scripts']) {
        return {
            ...base,
            label: 'Create React App',
            targets: [{ id: 'dev', label: 'Dev server', preview: true, cmd: 'BROWSER=none HOST=0.0.0.0 npx react-scripts start' }],
            deploy: { kind: 'static', build: 'npx react-scripts build', output: 'build' }
        };
    }
    if (scripts.start || scripts.dev) {
        return {
            ...base,
            label: 'Node.js app',
            targets: [{ id: 'dev', label: scripts.dev ? 'npm run dev' : 'npm start', preview: true, cmd: scripts.dev ? 'npm run dev' : 'npm start' }],
            deploy: { kind: 'server', build: scripts.build ? 'npm run build' : null, start: scripts.start ? 'npm start' : 'npm run dev' }
        };
    }
    const entry = pkg.main || ['index.js', 'server.js', 'app.js'].find(f => files.includes(path.posix.join(root, f)));
    return {
        ...base,
        label: 'Node.js script',
        targets: [{ id: 'run', label: `node ${entry || 'index.js'}`, preview: false, cmd: `node ${q(entry || 'index.js')}` }],
        deploy: { kind: null, reason: 'Add an Express server or a "start" script to deploy this project.' }
    };
}

function detectPython(dir, files, projectType) {
    const reqs = (readText(path.join(dir, 'requirements.txt')) || '').toLowerCase();
    const notebooks = files.filter(f => f.endsWith('.ipynb'));
    const isML = projectType === 'Machine Learning (Jupyter)' || notebooks.length > 0 ||
        /\b(torch|tensorflow|scikit-learn|sklearn|pandas|streamlit|xgboost|lightgbm|kaggle)\b/.test(reqs);
    const env = isML ? 'ml' : 'python';

    const entryCandidates = ['app.py', 'main.py', 'server.py', 'streamlit_app.py'];
    const sources = Object.fromEntries(entryCandidates.filter(f => files.includes(f)).map(f => [f, readText(path.join(dir, f)) || '']));
    const find = (re) => Object.keys(sources).find(f => re.test(sources[f]));

    const streamlitEntry = find(/import\s+streamlit|from\s+streamlit/);
    const fastapiEntry = find(/FastAPI\s*\(/);
    const flaskEntry = find(/Flask\s*\(/);
    const mod = (f) => f.replace(/\.py$/, '');

    const targets = [];
    let deploy = { kind: null, reason: 'Add a Streamlit app (app.py), a FastAPI/Flask app, or a notebook to deploy.' };

    if (isML) targets.push({ id: 'jupyter', label: 'JupyterLab', preview: true, cmd: JUPYTER });

    if (streamlitEntry) {
        targets.push({ id: 'streamlit', label: `Streamlit (${streamlitEntry})`, preview: true, cmd: STREAMLIT(streamlitEntry, true) });
        deploy = { kind: 'server', build: null, start: STREAMLIT(streamlitEntry, false) };
    } else if (fastapiEntry) {
        targets.push({ id: 'api', label: `FastAPI (${fastapiEntry})`, preview: true, cmd: `uvicorn ${mod(fastapiEntry)}:app --host 0.0.0.0 --port $PORT --reload` });
        deploy = { kind: 'server', build: null, start: `uvicorn ${mod(fastapiEntry)}:app --host 0.0.0.0 --port $PORT` };
    } else if (flaskEntry) {
        targets.push({ id: 'api', label: `Flask (${flaskEntry})`, preview: true, cmd: `flask --app ${mod(flaskEntry)} run --host 0.0.0.0 --port $PORT --debug` });
        deploy = { kind: 'server', build: null, start: `flask --app ${mod(flaskEntry)} run --host 0.0.0.0 --port $PORT` };
    } else if (notebooks.length > 0) {
        deploy = { kind: 'static', build: 'python .ss-build-notebooks.py', output: '.ss-site', notebooks: true };
    }

    const script = Object.keys(sources)[0] || files.find(f => f.endsWith('.py') && !f.includes('/'));
    if (!streamlitEntry && !fastapiEntry && !flaskEntry && script) {
        targets.push({ id: 'script', label: `python ${script}`, preview: false, cmd: `python ${q(script)}` });
    }

    return {
        env,
        root: '',
        install: pythonInstall(files),
        label: isML ? 'Machine Learning (Python)' : 'Python',
        targets,
        deploy
    };
}

const staticSite = (siteDir = '') => ({
    env: 'node',
    root: '',
    install: [],
    label: siteDir ? `Static website (${siteDir}/)` : 'Static website',
    targets: [{ id: 'dev', label: 'Static server', preview: true, cmd: `http-server ${siteDir ? q(siteDir) : '.'} -p $PORT -a 0.0.0.0 -c-1 --cors` }],
    deploy: { kind: 'static', build: null, output: siteDir || '.' }
});

/**
 * The whole site sits in one folder (e.g. an uploaded "my-portfolio/" folder): that folder, if exactly
 * one top-level folder has an index.html.
 */
const nestedSiteDir = (files) => {
    const dirs = files.filter(f => /^[^/]+\/index\.html$/.test(f)).map(f => f.split('/')[0]);
    return dirs.length === 1 ? dirs[0] : '';
};

/** A package.json with no scripts, e.g. left behind by running `npm install <pkg>` in the wrong folder. */
const hasScripts = (dir) => Object.keys(readJson(path.join(dir, 'package.json'))?.scripts || {}).length > 0;

/** Notebooks, requirements.txt, or a Streamlit/FastAPI/Flask app at the top level. */
const isPythonApp = (dir, files, projectType) => {
    if (projectType.startsWith('Python') || projectType === 'Machine Learning (Jupyter)') return true;
    if (files.includes('requirements.txt') || files.some(f => f.endsWith('.ipynb'))) return true;
    return files.filter(f => f.endsWith('.py') && !f.includes('/'))
        .some(f => /import\s+streamlit|from\s+streamlit|FastAPI\s*\(|Flask\s*\(/.test(readText(path.join(dir, f)) || ''));
};

/** A JavaScript project without a package.json: one "Set up and run" target that creates it (scaffold.js). */
const scaffoldConfig = (plan) => ({
    env: 'node',
    root: '',
    install: [],
    label: plan.label,
    targets: [{ id: 'setup', label: 'Set up and run', preview: plan.kind === 'react' || !!plan.server, cmd: '', setup: true }],
    deploy: { kind: null, reason: 'Press Run once to set the project up (it creates a package.json), then deploy.' },
    scaffold: plan
});

/**
 * Returns { env, root, label, install: [{dir, cmd, sources, stampFile}], targets: [...], deploy: {...} }
 * (plus `scaffold` when the project needs a package.json created before it can run, and `services` when
 * it has a front end and a back end that run together, see services.js)
 */
function detectRunConfig(projectDir, projectType = '', projectName = 'my-app') {
    const files = listFiles(projectDir);
    const single = detectSingle(projectDir, files, projectType, projectName);
    if (single.scaffold || projectType === 'Machine Learning (Jupyter)') return single;
    return detectServices(projectDir, files, single) || single;
}

/** How the project's main part runs on its own. */
function detectSingle(projectDir, files, projectType, projectName) {
    const pkgFiles = files.filter(f => f.endsWith('package.json') && !f.includes('node_modules/'))
        .sort((a, b) => a.split('/').length - b.split('/').length);
    const hasPython = files.some(f => f.endsWith('.py') || f.endsWith('.ipynb')) || files.includes('requirements.txt');

    // go.mod, Cargo.toml, pom.xml, CMakeLists.txt... at the top: a compiled project, even if it also
    // carries web pages or scripts. (With a package.json next to it, the JavaScript side runs.)
    const pythonApp = isPythonApp(projectDir, files, projectType);
    if (!files.includes('package.json') && !pythonApp) {
        const compiled = detectByManifest(projectDir, files);
        if (compiled) return compiled;
    }

    // No package.json anywhere but JavaScript code: React apps and code that imports npm packages get
    // set up first; a plain script without imports only if nothing else (site, Python) fits
    const scaffold = pkgFiles.length === 0 && !pythonApp ? planScaffold(projectDir, files, projectName) : null;
    if (scaffold && (scaffold.kind === 'react' || scaffold.server || scaffold.deps.length)) return scaffoldConfig(scaffold);

    // A site with index.html at the top (and no package.json there) is a static website, even if it
    // carries helper scripts (serve.py) or tooling in a subfolder — unless it's clearly a Python app.
    if (files.includes('index.html') && !files.includes('package.json') && !pythonApp) {
        return staticSite();
    }
    // Loose .go, .rs, .c, .cpp or .java files with a main function
    if (pkgFiles.length === 0 && !hasPython) {
        const compiled = detectLooseFiles(projectDir, files);
        if (compiled) return compiled;
    }
    // Same, for a site inside a single folder, ignoring a script-less package.json at the top
    const siteDir = files.includes('index.html') ? '' : nestedSiteDir(files);
    if (siteDir && !files.includes(`${siteDir}/package.json`) && (!files.includes('package.json') || !hasScripts(projectDir)) &&
        !pythonApp) {
        return staticSite(siteDir);
    }

    if (pkgFiles.length > 0 && !(hasPython && projectType.startsWith('Python')) && projectType !== 'Machine Learning (Jupyter)') {
        return detectNode(projectDir, files, pkgFiles[0]);
    }
    if (hasPython) return detectPython(projectDir, files, projectType);

    // Compiled code in a subfolder, e.g. an uploaded "my-api/" folder
    const compiled = detectAnywhere(projectDir, files);
    if (compiled) return compiled;

    if (files.some(f => f.endsWith('.html'))) return staticSite();
    if (scaffold) return scaffoldConfig(scaffold);

    return {
        env: 'node',
        root: '',
        install: [],
        label: 'Empty project',
        targets: [],
        deploy: { kind: null, reason: 'Add some code to deploy this project.' }
    };
}

/** True when an install step's stamp is missing or older than its source files. */
const needsInstall = (projectDir, step) => {
    const stampPath = path.join(projectDir, step.dir, step.stampFile);
    let stampTime;
    try { stampTime = fs.statSync(stampPath).mtimeMs; } catch { return true; }
    return step.sources.some(src => {
        try { return fs.statSync(path.join(projectDir, step.dir, src)).mtimeMs > stampTime; } catch { return false; }
    });
};

const markInstalled = (projectDir, step) => {
    const stampPath = path.join(projectDir, step.dir, step.stampFile);
    fs.mkdirSync(path.dirname(stampPath), { recursive: true });
    fs.writeFileSync(stampPath, new Date().toISOString());
};

module.exports = { detectRunConfig, needsInstall, markInstalled, listFiles, IGNORED_DIRS };
