// sandbox/compiled.js — how to run and deploy Go, Rust, C/C++ and Java projects.
//
// Used by runConfig.js. Everything here only reads files and builds shell commands; nothing is executed.
// Commands run from the project's root folder. Programs are built into .ss/ (never synced to the
// editor), and downloaded packages are cached in .cache/ (see sandbox/images/*/Dockerfile).
const fs = require('fs');
const path = require('path');

const { posix } = path;
const MAX_SOURCES = 400;
const MAX_SOURCE_BYTES = 256 * 1024;
const MAX_TARGETS = 20;

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`; // single-quote for sh

const readSource = (file) => {
    try { return fs.statSync(file).size > MAX_SOURCE_BYTES ? '' : fs.readFileSync(file, 'utf8'); } catch { return ''; }
};
const dirOf = (file) => (posix.dirname(file) === '.' ? '' : posix.dirname(file));
const isUnder = (file, dir) => dir === '' || file.startsWith(`${dir}/`);
const depth = (file) => file.split('/').length;
const withoutComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1');
const slug = (s) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'app';

/** Main files first, then the ones closest to the top, then by name. */
const byImportance = (a, b) => {
    const isMain = (f) => (/^(main|app)\.\w+$/i.test(posix.basename(f)) ? 0 : 1);
    return depth(a) - depth(b) || isMain(a) - isMain(b) || a.localeCompare(b, 'en', { numeric: true });
};

/** [{ file, code }] for the files with these extensions, without comments. */
const loadSources = (dir, files, extensions) => files
    .filter(f => extensions.some(e => f.endsWith(e)))
    .sort(byImportance)
    .slice(0, MAX_SOURCES)
    .map(file => {
        const raw = readSource(path.join(dir, file));
        return { file, raw, code: withoutComments(raw) };
    });

const terminalOnly = (hint) => ({ kind: null, reason: `This program runs in the terminal. To deploy it, add a web server that listens on the PORT environment variable (${hint}).` });

/**
 * The preview only reaches one port ($PORT), on all network interfaces. A server with its own fixed
 * port, or one that only listens on localhost, would start fine but never show up: say so up front.
 */
const DATABASE_PORTS = new Set(['5432', '3306', '27017', '6379']);
const portNote = (sources, readPort) => {
    const code = sources.map(s => s.code).join('\n');
    if (/(listen|bind|serve|start|run|new)\w*\s*\(\s*&?["'](127\.0\.0\.1|localhost)\b/i.test(code)) {
        return 'This server only listens on localhost, so the preview can\'t reach it. Listen on 0.0.0.0 instead.';
    }
    if (/\bPORT\b/.test(code)) return null;
    const ports = [
        ...code.matchAll(/["'][\w.]*:(\d{4,5})["']/g), // ":8080", "0.0.0.0:8080"
        ...code.matchAll(/\b(?:port|listen|bind|run|start|htons|InetSocketAddress|ServerSocket)\w*\b[^\n;{}]{0,30}?\b(\d{4,5})\b/gi)
    ].map(m => m[1]).filter(p => !DATABASE_PORTS.has(p));
    const port = ports[0];
    if (!port || ports.includes('3000')) return null;
    return `This server seems to use port ${port}, but the preview only reaches the port in the PORT environment variable. Read it with ${readPort}.`;
};

const withNote = (target, note) => (target.preview && note ? { ...target, note } : target);

/* ── Go ─────────────────────────────────────────────────── */
const GO_SERVER = /\.ListenAndServe|http\.Serve\(|gin\.(Default|New)\(|echo\.New\(|fiber\.New\(|chi\.NewRouter\(|mux\.NewRouter\(/;

function detectGo(dir, root, files) {
    const sources = loadSources(dir, files, ['.go']).filter(s => !s.file.endsWith('_test.go') && !/^\/\/go:build ignore\b/m.test(s.raw));
    const hasModule = files.includes('go.mod');
    const mains = sources.filter(s => /^\s*package\s+main\b/m.test(s.code) && /\bfunc\s+main\s*\(\s*\)/.test(s.code));
    const usesServer = (list) => list.some(s => GO_SERVER.test(s.code));
    const note = portNote(sources, 'os.Getenv("PORT")');

    // With a go.mod, every folder with a main() is one program. Without it, each file is.
    const programs = hasModule
        ? [...new Set(mains.map(s => dirOf(s.file)))].map(d => ({ id: d, path: d ? `./${d}` : '.', arg: q(d ? `./${d}` : '.'), own: sources.filter(s => dirOf(s.file) === d) }))
        : mains.map(s => ({ id: s.file, path: s.file, arg: q(s.file), own: [s] }));
    const anyOwnServer = programs.some(p => usesServer(p.own));
    // The server may be started from another package: then every program could be the web server
    const isServer = (p) => usesServer(p.own) || (!anyOwnServer && usesServer(sources));

    const targets = programs.slice(0, MAX_TARGETS).map(p => withNote({
        id: programs.length === 1 ? 'run' : `run:${p.id || '.'}`,
        label: `go run ${p.path}`,
        preview: isServer(p),
        cmd: `go run ${p.arg}`
    }, note));
    const server = programs.find(isServer);
    if (!targets.length && hasModule && sources.length) targets.push({ id: 'test', label: 'go test', preview: false, cmd: 'go test ./...' });

    return {
        env: 'go',
        root,
        label: 'Go',
        // `go mod tidy` also finds packages that are imported but not listed yet
        install: hasModule ? [{
            dir: root, sources: ['go.mod', 'go.sum'], stampFile: '.ss/go-installed',
            cmd: files.includes('go.sum') ? 'go mod download' : 'go mod tidy'
        }] : [],
        targets,
        deploy: server
            ? { kind: 'server', build: `mkdir -p .ss && CGO_ENABLED=0 go build -o .ss/app ${server.arg}`, start: './.ss/app' }
            : terminalOnly('for example with net/http')
    };
}

/* ── Rust ───────────────────────────────────────────────── */
const RUST_SERVER = /\b(actix_web|axum|warp|rocket|tiny_http|poem|salvo)\b|TcpListener::bind/;
const section = (toml, name) => toml.match(new RegExp(`^\\s*\\[${name}\\]\\s*$([\\s\\S]*?)(?=^\\s*\\[|$(?![\\s\\S]))`, 'm'))?.[1] || '';
const tomlName = (text) => text.match(/^\s*name\s*=\s*["']([\w-]+)["']/m)?.[1] || null;

/** Programs one Cargo package builds: src/main.rs, src/bin/* and [[bin]] entries. */
function cargoPrograms(dir, files, crate) {
    const at = (p) => (crate ? `${crate}/${p}` : p);
    const toml = readSource(path.join(dir, at('Cargo.toml')));
    const name = tomlName(section(toml, 'package'));
    if (!name) return [];
    const bins = new Set();
    const declared = toml.split(/^\s*\[\[bin\]\]\s*$/m).slice(1).map(b => b.split(/^\s*\[/m)[0]);
    declared.map(tomlName).filter(Boolean).forEach(b => bins.add(b));
    if (files.includes(at('src/main.rs')) && !declared.some(b => /src\/main\.rs/.test(b))) bins.add(name);
    for (const f of files) {
        const m = f.startsWith(at('src/bin/')) && f.slice(at('src/bin/').length).match(/^([\w-]+)(\.rs|\/main\.rs)$/);
        if (m) bins.add(m[1]);
    }
    return [...bins].map(bin => ({ pkg: name, bin, crate }));
}

function detectRust(dir, root, files) {
    const sources = loadSources(dir, files, ['.rs']);
    const note = portNote(sources, 'std::env::var("PORT")');

    if (!files.includes('Cargo.toml')) {
        const targets = sources.filter(s => /\bfn\s+main\s*\(\s*\)/.test(s.code)).slice(0, MAX_TARGETS).map(({ file }, _, all) => ({
            id: all.length === 1 ? 'run' : `run:${file}`,
            label: `rustc ${file}`,
            preview: false,
            cmd: rustFile(q(file), slug(file))
        }));
        return { env: 'rust', root, label: 'Rust', install: [], targets, deploy: terminalOnly('create a Cargo project first, then add for example axum') };
    }

    const crates = files.filter(f => posix.basename(f) === 'Cargo.toml').sort(byImportance).map(dirOf);
    const programs = crates.flatMap(c => cargoPrograms(dir, files, c));
    const isServer = (p) => sources.some(s => isUnder(s.file, p.crate) && RUST_SERVER.test(s.code));
    // Rocket reads its own variables instead of PORT
    const rocket = sources.some(s => /\brocket::/.test(s.code)) ? 'ROCKET_ADDRESS=0.0.0.0 ROCKET_PORT=$PORT ' : '';
    const select = (p) => `${crates.length > 1 ? `-p ${q(p.pkg)} ` : ''}--bin ${q(p.bin)}`;

    const targets = programs.slice(0, MAX_TARGETS).map(p => withNote({
        id: programs.length === 1 ? 'run' : `run:${p.pkg}:${p.bin}`,
        label: programs.length === 1 ? 'cargo run' : `cargo run (${p.bin})`,
        preview: isServer(p),
        cmd: `${rocket}cargo run ${select(p)}`
    }, rocket ? null : note));
    if (!targets.length && sources.length) targets.push({ id: 'test', label: 'cargo test', preview: false, cmd: 'cargo test' });

    const server = programs.find(isServer);
    return {
        env: 'rust',
        root,
        label: 'Rust',
        install: [], // cargo downloads what it needs when it builds
        targets,
        deploy: server
            ? {
                kind: 'server',
                build: `mkdir -p .ss && cargo build --release ${select(server)} && cp "\${CARGO_TARGET_DIR:-target}"/release/${q(server.bin)} .ss/app`,
                start: `${rocket}./.ss/app`
            }
            : terminalOnly('for example with axum')
    };
}

const rustFile = (quoted, out) => `mkdir -p .ss/bin && rustc --edition 2021 -o .ss/bin/${out} ${quoted} && exec ./.ss/bin/${out}`;

/* ── C and C++ ──────────────────────────────────────────── */
const CPP_EXTS = ['.cpp', '.cc', '.cxx'];
const HEADER_EXTS = ['.h', '.hpp', '.hh', '.hxx'];
const isCpp = (f) => CPP_EXTS.some(e => f.endsWith(e));
const NATIVE_SERVER = /\bcrow::|httplib::Server|\bdrogon::|sys\/socket\.h[\s\S]*\blisten\s*\(/;
// Reading input also flushes the output (-i0), so a prompt without a newline shows before the program waits
const START = 'exec stdbuf -i0 -oL ';

/**
 * Programs in a folder of C/C++ files: one per file with a main(). Files without a main() are helpers:
 * they belong to the programs in the closest folder above them, or to every program if there is none.
 * That handles both one program split over many files and a folder with many small exercises.
 */
function nativePrograms(sources, headerDirs) {
    const mains = sources.filter(s => /\b(int|void|auto)\s+main\s*\(/.test(s.code));
    const mainDirs = new Set(mains.map(m => dirOf(m.file)));
    const ownerOf = (file) => {
        for (let d = dirOf(file); ; d = dirOf(d)) {
            if (mainDirs.has(d)) return d;
            if (d === '') return null;
        }
    };
    const helpers = sources.filter(s => !mains.includes(s)).map(s => ({ file: s.file, owner: ownerOf(s.file) }));
    return mains.map(({ file }) => ({
        file,
        sources: [file, ...helpers.filter(h => h.owner === null || h.owner === dirOf(file)).map(h => h.file)],
        includes: headerDirs,
        language: isCpp(file) ? 'cpp' : 'c'
    }));
}

/** Shell command that compiles one program (C files with gcc, C++ files with g++) and starts it. */
const compileNative = ({ file, sources, includes }) => {
    const out = `.ss/bin/${slug(file)}`;
    const flags = `-g -O1 -Wall ${includes.map(d => `-I${q(d || '.')} `).join('')}`;
    const c = sources.filter(f => !isCpp(f));
    const cpp = sources.filter(isCpp);
    const link = `-o ${out} -lm -pthread`;
    if (!cpp.length) return { out, cmd: `mkdir -p .ss/bin && gcc -std=gnu17 ${flags}${c.map(q).join(' ')} ${link}` };
    // C files in a C++ program still need the C compiler
    const objects = c.map((f, i) => ({ f, o: `${out}.${i}.o` }));
    const steps = objects.map(({ f, o }) => `gcc -std=gnu17 ${flags}-c ${q(f)} -o ${o}`);
    return { out, cmd: ['mkdir -p .ss/bin', ...steps, `g++ -std=gnu++20 ${flags}${[...cpp.map(q), ...objects.map(x => x.o)].join(' ')} ${link}`].join(' && ') };
};

function detectNative(dir, root, files) {
    const sources = loadSources(dir, files, ['.c', ...CPP_EXTS]);
    const headerDirs = [...new Set(files.filter(f => HEADER_EXTS.some(e => f.endsWith(e))).map(dirOf))].slice(0, 20);
    const programs = nativePrograms(sources, headerDirs);
    const isServer = sources.some(s => NATIVE_SERVER.test(s.raw));
    const note = portNote(sources, 'getenv("PORT")');
    const targets = [];
    let deployCmd = null;

    const cmake = files.includes('CMakeLists.txt') ? withoutHash(readSource(path.join(dir, 'CMakeLists.txt'))) : '';
    const project = cmake.match(/\bproject\s*\(\s*([\w.-]+)/i)?.[1] || '';
    const cmakePrograms = [...cmake.matchAll(/\badd_executable\s*\(\s*([\w.${}-]+)/gi)]
        .map(m => m[1].replace(/\$\{(PROJECT_NAME|CMAKE_PROJECT_NAME)\}/g, project))
        .filter(name => /^[\w.-]+$/.test(name));
    for (const name of new Set(cmakePrograms)) {
        const build = 'cmake -S . -B .cache/cmake -DCMAKE_RUNTIME_OUTPUT_DIRECTORY="$PWD/.ss/bin" && ' +
            `cmake --build .cache/cmake --target ${q(name)} --parallel 2`;
        targets.push({ id: `cmake:${name}`, label: `CMake (${name})`, preview: isServer, cmd: `${build} && ${START}./.ss/bin/${q(name)}` });
        deployCmd = deployCmd || { build, start: `./.ss/bin/${q(name)}` };
    }

    const makefile = files.find(f => f === 'Makefile' || f === 'makefile');
    if (makefile && /^run\s*:/m.test(readSource(path.join(dir, makefile)))) {
        targets.push({ id: 'make', label: 'make run', preview: isServer, cmd: 'make run' });
    }

    for (const program of programs) {
        const { cmd, out } = compileNative(program);
        targets.push({
            id: programs.length === 1 ? 'run' : `run:${program.file}`,
            label: `${program.language === 'cpp' ? 'C++' : 'C'} (${program.file})`,
            preview: isServer,
            cmd: `${cmd} && ${START}./${out}`,
            native: { ...program, sources: program.sources.map(f => posix.join(root, f)), includes: program.includes.map(d => posix.join(root, d)), file: posix.join(root, program.file) }
        });
        deployCmd = deployCmd || { build: cmd, start: `./${out}` };
    }

    return {
        env: 'cpp',
        root,
        label: sources.some(s => isCpp(s.file)) ? 'C++' : 'C',
        install: [],
        targets: targets.slice(0, MAX_TARGETS).map(t => withNote(t, note)),
        deploy: isServer && deployCmd ? { kind: 'server', ...deployCmd } : terminalOnly('for example with cpp-httplib')
    };
}
const withoutHash = (text) => text.replace(/#.*$/gm, '');

/* ── Java ───────────────────────────────────────────────── */
const JAVA_SERVER = /com\.sun\.net\.httpserver|io\.javalin|\bspark\.Spark\b|new\s+ServerSocket\s*\(/;

function detectJava(dir, root, files) {
    const sources = loadSources(dir, files, ['.java']).filter(s => !/(^|\/)src\/test\//.test(s.file));
    const mains = sources.filter(s => /\bstatic\s+(final\s+)?void\s+main\s*\(/.test(s.code)).map(s => {
        const pkg = s.code.match(/^\s*package\s+([\w.]+)\s*;/m)?.[1] || '';
        const pkgPath = pkg.replace(/\./g, '/');
        const folder = dirOf(s.file);
        // Sources of package a.b live in <source root>/a/b
        const srcRoot = pkgPath && (folder === pkgPath || folder.endsWith(`/${pkgPath}`)) ? folder.slice(0, -pkgPath.length).replace(/\/$/, '') : folder;
        const cls = posix.basename(s.file, '.java');
        return { file: s.file, cls: pkg ? `${pkg}.${cls}` : cls, srcRoot };
    });
    const isServer = sources.some(s => JAVA_SERVER.test(s.code));
    const note = portNote(sources, 'System.getenv("PORT")');
    const many = mains.length > 1;
    const config = (label, targets, deploy) => ({ env: 'java', root, label, install: [], targets, deploy });
    const run = (m, cmd) => withNote({ id: many ? `run:${m.cls}` : 'run', label: `Java (${m.cls})`, preview: isServer, cmd }, note);
    const noDeploy = terminalOnly('for example with Spring Boot or Javalin');

    // Spring Boot reads SERVER_PORT / SERVER_ADDRESS
    const springEnv = 'SERVER_PORT=$PORT SERVER_ADDRESS=0.0.0.0 ';
    const pom = files.includes('pom.xml') ? readSource(path.join(dir, 'pom.xml')) : null;
    const gradleFile = ['build.gradle', 'build.gradle.kts'].find(f => files.includes(f));
    const gradle = gradleFile ? readSource(path.join(dir, gradleFile)) : null;

    if (pom !== null) {
        const mvn = 'mvn -q -B';
        if (/spring-boot/.test(pom)) {
            return config('Spring Boot (Maven)',
                [{ id: 'dev', label: 'Spring Boot', preview: true, cmd: `${springEnv}${mvn} spring-boot:run` }],
                { kind: 'server', build: `mkdir -p .ss && ${mvn} -DskipTests package && cp "$(ls target/*.jar | head -n 1)" .ss/app.jar`, start: `${springEnv}java -jar .ss/app.jar` });
        }
        const targets = mains.slice(0, MAX_TARGETS).map(m => run(m, `${mvn} compile exec:java -Dexec.mainClass=${q(m.cls)}`));
        if (!targets.length) targets.push({ id: 'build', label: 'mvn package', preview: false, cmd: 'mvn -B package' });
        return config('Java (Maven)', targets, isServer && mains.length
            ? {
                kind: 'server',
                build: `${mvn} -DskipTests compile dependency:copy-dependencies -DincludeScope=runtime -DoutputDirectory=.ss/lib`,
                start: `java -cp 'target/classes:.ss/lib/*' ${q(mains[0].cls)}`
            }
            : noDeploy);
    }

    if (gradle !== null) {
        const g = 'gradle --no-daemon -q --console=plain';
        if (/spring-?boot|org\.springframework\.boot/.test(gradle)) {
            return config('Spring Boot (Gradle)',
                [{ id: 'dev', label: 'Spring Boot', preview: true, cmd: `${springEnv}${g} bootRun` }],
                { kind: 'server', build: `mkdir -p .ss && ${g} bootJar && cp "$(ls build/libs/*.jar | head -n 1)" .ss/app.jar`, start: `${springEnv}java -jar .ss/app.jar` });
        }
        if (/['"`(\s]application\b/.test(gradle)) {
            return config('Java (Gradle)', [withNote({ id: 'run', label: 'gradle run', preview: isServer, cmd: `${g} run` }, note)],
                { kind: null, reason: 'Only Spring Boot projects can be deployed with Gradle for now.' });
        }
    }

    // Plain .java files: javac compiles the main class and finds the classes it uses by itself
    const compile = (m) => `mkdir -p .ss/classes && javac -encoding UTF-8 -d .ss/classes -sourcepath ${q(m.srcRoot || '.')} ${q(m.file)}`;
    return config('Java', mains.slice(0, MAX_TARGETS).map(m => run(m, `${compile(m)} && exec java -cp .ss/classes ${q(m.cls)}`)),
        isServer && mains.length ? { kind: 'server', build: compile(mains[0]), start: `java -cp .ss/classes ${q(mains[0].cls)}` } : noDeploy);
}

/* ── Choosing the language ──────────────────────────────── */
const LANGUAGES = [
    { manifests: ['go.mod'], extensions: ['.go'], detect: detectGo },
    { manifests: ['Cargo.toml'], extensions: ['.rs'], detect: detectRust },
    { manifests: ['pom.xml', 'build.gradle', 'build.gradle.kts'], extensions: ['.java'], detect: detectJava },
    { manifests: ['CMakeLists.txt'], extensions: ['.c', ...CPP_EXTS], detect: detectNative }
];

/** Run config of a compiled project in the folder `root` ('' = top), or null if there's nothing to run. */
const detectIn = (language, dir, files, root) => {
    const inside = files.filter(f => isUnder(f, root)).map(f => (root ? f.slice(root.length + 1) : f));
    const config = language.detect(path.join(dir, root), root, inside);
    return config.targets.length ? config : null;
};

/** A project file (go.mod, Cargo.toml, pom.xml, CMakeLists.txt...) at the top level. */
function detectByManifest(dir, files) {
    const language = LANGUAGES.find(l => l.manifests.some(m => files.includes(m)));
    return language ? detectIn(language, dir, files, '') : null;
}

/** Source files at the top level, without a project file. */
function detectLooseFiles(dir, files) {
    const top = files.filter(f => !f.includes('/'));
    const language = LANGUAGES.find(l => top.some(f => l.extensions.some(e => f.endsWith(e))));
    return language ? detectIn(language, dir, files, '') : null;
}

/** Compiled code anywhere, e.g. an uploaded "my-api/" folder: runs from the folder with the project file. */
function detectAnywhere(dir, files) {
    const manifests = files.filter(f => LANGUAGES.some(l => l.manifests.includes(posix.basename(f)))).sort(byImportance);
    for (const m of manifests.slice(0, 5)) {
        const config = detectIn(LANGUAGES.find(l => l.manifests.includes(posix.basename(m))), dir, files, dirOf(m));
        if (config) return config;
    }
    for (const language of LANGUAGES) {
        if (!files.some(f => language.extensions.some(e => f.endsWith(e)))) continue;
        const config = detectIn(language, dir, files, '');
        if (config) return config;
    }
    return null;
}

/* ── Single files and packages ──────────────────────────── */
const NODE = ['node', 'fullstack'];
const PYTHON = ['python', 'ml', 'node', 'fullstack'];
const GCC = ['cpp', 'node', 'python', 'ml', 'fullstack', 'rust']; // images that include gcc and g++
const nativeFile = (f, raw) => {
    const { cmd, out } = compileNative({ file: raw, sources: [raw], includes: [dirOf(raw)] });
    return `${cmd} && ${START}./${out}`;
};
const FILE_RUNNERS = {
    '.js': { envs: NODE, cmd: (f) => `node ${f}` },
    '.mjs': { envs: NODE, cmd: (f) => `node ${f}` },
    '.cjs': { envs: NODE, cmd: (f) => `node ${f}` },
    '.ts': { envs: NODE, cmd: (f) => `npx --yes tsx ${f}` },
    '.py': { envs: PYTHON, cmd: (f) => `python3 ${f}` },
    '.sh': { envs: null, cmd: (f) => `sh ${f}` },
    '.go': { envs: ['go'], cmd: (f) => `go run ${f}` },
    '.rs': { envs: ['rust'], cmd: (f, raw) => rustFile(f, slug(raw)) },
    '.java': { envs: ['java'], cmd: (f) => `java ${f}` },
    '.c': { envs: GCC, cmd: nativeFile },
    ...Object.fromEntries(CPP_EXTS.map(e => [e, { envs: GCC, cmd: nativeFile }]))
};

/** Command that runs one file in the project's environment: { cmd } or { error }. */
function fileCommand(filePath, env, envLabel = env) {
    const ext = posix.extname(filePath).toLowerCase();
    const runner = FILE_RUNNERS[ext];
    if (!runner) return { error: `Can't run ${ext || 'this'} files directly — use ▶ Run Project for web apps.` };
    if (runner.envs && !runner.envs.includes(env)) {
        return { error: `This project runs in the ${envLabel} environment, which can't run ${ext} files.` };
    }
    return { cmd: runner.cmd(q(filePath), filePath) };
}

const GO_PACKAGE = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~-]+)*(@[A-Za-z0-9.+-]+)?$/;
const CARGO_PACKAGE = /^[A-Za-z][A-Za-z0-9_-]*(@[0-9][A-Za-z0-9.+-]*)?$/;

/** Command that adds a package to a compiled project: { cmd } or { error }; null for npm and pip projects. */
function packageCommand(env, name) {
    if (env === 'go') return GO_PACKAGE.test(name) ? { cmd: `go get ${q(name)}` } : { error: 'Use the full path of a Go package, like github.com/gin-gonic/gin' };
    if (env === 'rust') return CARGO_PACKAGE.test(name) ? { cmd: `cargo add ${q(name)}` } : { error: 'Invalid crate name' };
    if (env === 'java') return { error: 'Add the package to the dependencies in pom.xml or build.gradle, then run the project.' };
    if (env === 'cpp') return { error: 'C and C++ have no package installer here. Add the library\'s source files to the project.' };
    return null;
}

/** target/ next to pom.xml or Cargo.toml, build/ next to build.gradle: generated, not source code. */
const BUILD_OUTPUT = { target: ['pom.xml', 'Cargo.toml'], build: ['build.gradle', 'build.gradle.kts'] };
const isBuildOutput = (parentDir, name) => Object.hasOwn(BUILD_OUTPUT, name) && BUILD_OUTPUT[name].some(f => fs.existsSync(path.join(parentDir, f)));

const COMPILED_ENVS = new Set(['go', 'rust', 'cpp', 'java']);

module.exports = { detectByManifest, detectLooseFiles, detectAnywhere, fileCommand, packageCommand, isBuildOutput, GO_PACKAGE, COMPILED_ENVS };
