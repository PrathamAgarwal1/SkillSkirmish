// Go, Rust, C/C++ and Java projects: detection, commands, and what browser mode does with them.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { detectRunConfig, listFiles } = require('../sandbox/runConfig');
const { browserPlan } = require('../sandbox/browserPlan');
const { fileCommand, packageCommand } = require('../sandbox/compiled');
const { ENVIRONMENTS, IMAGES_DIR } = require('../sandbox/config');
const { TEMPLATES } = require('../sandbox/templates');
const { isValidPackageName } = require('../utils/packageManager');

const withProject = (files, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-compiled-'));
    try {
        for (const [p, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
            fs.writeFileSync(path.join(dir, p), content);
        }
        return use(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
};
const detect = (files, type = 'React App') => withProject(files, (dir) => detectRunConfig(dir, type));
const plan = (files) => withProject(files, (dir) => browserPlan(detectRunConfig(dir, ''), dir, listFiles(dir)));
const templateFiles = (type) => Object.fromEntries(TEMPLATES[type].map(f => [f.path, f.content]));

const GO_MAIN = 'package main\n\nfunc main() {}\n';
const GO_SERVER = 'package main\nimport ("net/http"; "os")\nfunc main() { http.ListenAndServe(":"+os.Getenv("PORT"), nil) }\n';
const C_MAIN = 'int main(void) { return 0; }\n';
const RUST_MAIN = 'fn main() {}\n';
const cargo = (name, rest = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\n${rest}`;
const javaMain = (cls, pkg = '') => `${pkg ? `package ${pkg};\n` : ''}public class ${cls} { public static void main(String[] args) {} }`;

describe('templates', () => {
    const expected = {
        'Go API': ['go', 'server', true],
        'Rust Program': ['rust', null, false],
        'C++ Program': ['cpp', null, false],
        'Java Program': ['java', null, false]
    };
    for (const [type, [env, kind, preview]] of Object.entries(expected)) {
        test(`${type} runs in the ${env} environment`, () => {
            const cfg = detect(templateFiles(type), type);
            assert.equal(cfg.env, env);
            assert.equal(cfg.deploy.kind, kind);
            assert.equal(cfg.targets.length, 1);
            assert.equal(cfg.targets[0].preview, preview);
            assert.equal(cfg.targets[0].note, undefined);
        });
    }

    test('every environment has an image to build', () => {
        for (const env of Object.values(ENVIRONMENTS)) {
            assert.ok(fs.existsSync(path.join(IMAGES_DIR, env.dockerfile, 'Dockerfile')), env.id);
        }
    });

    test('project types match between the model and the templates', () => {
        const { schema } = require('../models/Project');
        assert.deepEqual([...schema.path('projectType').enumValues].sort(), Object.keys(TEMPLATES).sort());
    });
});

describe('Go', () => {
    test('a server deploys as one binary that is built once', () => {
        const cfg = detect({ 'go.mod': 'module x', 'main.go': GO_SERVER });
        assert.equal(cfg.targets[0].cmd, "go run '.'");
        assert.match(cfg.deploy.build, /go build -o \.ss\/app '\.'$/);
        assert.equal(cfg.deploy.start, './.ss/app');
    });

    test('cmd/ folders are separate programs, and only the server gets a preview', () => {
        const cfg = detect({ 'go.mod': 'module x', 'cmd/api/main.go': GO_SERVER, 'cmd/seed/main.go': GO_MAIN });
        assert.deepEqual(cfg.targets.map(t => [t.label, t.preview]), [['go run ./cmd/api', true], ['go run ./cmd/seed', false]]);
        assert.match(cfg.deploy.build, /'\.\/cmd\/api'$/);
    });

    test('a server started from another package still gets a preview', () => {
        const cfg = detect({ 'go.mod': 'module x', 'main.go': GO_MAIN, 'web/web.go': 'package web\nfunc Run() { http.ListenAndServe(":3000", nil) }' });
        assert.equal(cfg.targets[0].preview, true);
    });

    test('dependencies: go.sum decides between download and tidy', () => {
        assert.equal(detect({ 'go.mod': 'module x', 'main.go': GO_MAIN }).install[0].cmd, 'go mod tidy');
        assert.equal(detect({ 'go.mod': 'module x', 'go.sum': '', 'main.go': GO_MAIN }).install[0].cmd, 'go mod download');
    });

    test('a library runs its tests', () => {
        const cfg = detect({ 'go.mod': 'module x', 'add.go': 'package add', 'add_test.go': 'package add' });
        assert.deepEqual(cfg.targets.map(t => t.cmd), ['go test ./...']);
    });

    test('loose files work without go.mod', () => {
        const cfg = detect({ 'a.go': GO_MAIN, 'b.go': GO_MAIN });
        assert.deepEqual(cfg.targets.map(t => t.cmd), ["go run 'a.go'", "go run 'b.go'"]);
        assert.equal(cfg.install.length, 0);
    });
});

describe('a port the preview cannot reach', () => {
    const noteFor = (files) => detect(files).targets[0].note;
    const go = (code) => ({ 'go.mod': 'module x', 'main.go': `package main\nfunc main() { ${code}; http.ListenAndServe(addr, nil) }` });

    test('warns about a fixed port', () => assert.match(noteFor(go('addr := ":8080"')), /port 8080.*os\.Getenv/));
    test('warns about localhost', () => assert.match(noteFor({ 'Cargo.toml': cargo('x'), 'src/main.rs': 'fn main() { TcpListener::bind("127.0.0.1:3000"); }' }), /0\.0\.0\.0/));
    test('is quiet when the program reads PORT', () => assert.equal(noteFor(go('addr := ":" + os.Getenv("PORT"); fallback := ":8080"')), undefined));
    test('is quiet for port 3000', () => assert.equal(noteFor(go('addr := ":3000"')), undefined));
    test('ignores database ports and comments', () => assert.equal(noteFor(go('db := "localhost:5432"\n// addr := ":8080"\n')), undefined));
    test('Java', () => {
        const code = 'import com.sun.net.httpserver.*; class A { public static void main(String[] a) { HttpServer.create(new InetSocketAddress(8000), 0); } }';
        assert.match(noteFor({ 'A.java': code }), /port 8000.*System\.getenv/);
    });
});

describe('Rust', () => {
    test('one program', () => {
        assert.equal(detect({ 'Cargo.toml': cargo('my-app'), 'src/main.rs': RUST_MAIN }).targets[0].cmd, "cargo run --bin 'my-app'");
    });

    test('src/bin and [[bin]] entries are separate programs', () => {
        const cfg = detect({
            'Cargo.toml': cargo('app', '\n[[bin]]\nname = "tool"\npath = "tools/tool.rs"\n\n[dependencies]\nname = "not-a-program"\n'),
            'src/main.rs': RUST_MAIN, 'src/bin/seed.rs': RUST_MAIN, 'src/bin/import/main.rs': RUST_MAIN, 'tools/tool.rs': RUST_MAIN
        });
        assert.deepEqual(cfg.targets.map(t => t.id).sort(), ['run:app:app', 'run:app:import', 'run:app:seed', 'run:app:tool']);
    });

    test('workspaces run each member by package name', () => {
        const cfg = detect({
            'Cargo.toml': '[workspace]\nmembers = ["api", "core"]\n',
            'api/Cargo.toml': cargo('api', '[dependencies]\naxum = "0.8"\n'), 'api/src/main.rs': 'use axum::Router;\nfn main() {}',
            'core/Cargo.toml': cargo('core'), 'core/src/lib.rs': ''
        });
        assert.deepEqual(cfg.targets.map(t => [t.cmd, t.preview]), [["cargo run -p 'api' --bin 'api'", true]]);
        assert.match(cfg.deploy.build, /cargo build --release .*release\/'api' \.ss\/app$/);
    });

    test('a library runs its tests', () => {
        assert.equal(detect({ 'Cargo.toml': cargo('x'), 'src/lib.rs': '' }).targets[0].cmd, 'cargo test');
    });

    test('Rocket gets the port through its own variables', () => {
        const cfg = detect({ 'Cargo.toml': cargo('x'), 'src/main.rs': 'fn main() { rocket::build(); }' });
        assert.match(cfg.targets[0].cmd, /^ROCKET_ADDRESS=0\.0\.0\.0 ROCKET_PORT=\$PORT cargo run/);
    });
});

describe('C and C++', () => {
    const native = (files) => Object.fromEntries(detect(files).targets.map(t => [t.native.file, t.native.sources.slice(1).sort()]));

    test('one program over several folders is compiled together', () => {
        const cfg = detect({ 'src/main.cpp': C_MAIN, 'lib/util.cpp': '', 'include/util.h': '' });
        assert.match(cfg.targets[0].cmd, /g\+\+ -std=gnu\+\+20 .*-I'include' 'src\/main\.cpp' 'lib\/util\.cpp' -o \.ss\/bin\/src_main_cpp/);
    });

    test('a folder of exercises gives one program per file', () => {
        assert.deepEqual(native({ 'p1.c': C_MAIN, 'p2.c': C_MAIN, 'p10.c': C_MAIN }), { 'p1.c': [], 'p2.c': [], 'p10.c': [] });
        assert.deepEqual(detect({ 'p10.c': C_MAIN, 'p2.c': C_MAIN }).targets.map(t => t.id), ['run:p2.c', 'run:p10.c']);
    });

    test('helper files go to the program in their folder, or to all programs', () => {
        assert.deepEqual(
            native({ 'day1/main.cpp': C_MAIN, 'day1/a.cpp': '', 'day2/main.cpp': C_MAIN, 'day2/deep/b.cpp': '', 'common/c.cpp': '' }),
            { 'day1/main.cpp': ['common/c.cpp', 'day1/a.cpp'], 'day2/main.cpp': ['common/c.cpp', 'day2/deep/b.cpp'] }
        );
    });

    test('C files use the C compiler, also inside a C++ program', () => {
        assert.match(detect({ 'main.c': C_MAIN }).targets[0].cmd, /gcc -std=gnu17/);
        const mixed = detect({ 'main.cpp': C_MAIN, 'fast.c': '' }).targets[0].cmd;
        assert.match(mixed, /gcc -std=gnu17 .*-c 'fast\.c' -o \.ss\/bin\/main_cpp\.0\.o && g\+\+ .*'main\.cpp' \.ss\/bin\/main_cpp\.0\.o/);
    });

    test('a main() in a comment does not count', () => {
        assert.deepEqual(Object.keys(native({ 'main.c': C_MAIN, 'old.c': '// int main() {}\n/* int main() {} */' })), ['main.c']);
    });

    test('CMake programs, including ${PROJECT_NAME}', () => {
        const cfg = detect({ 'CMakeLists.txt': 'project(demo CXX)\n# add_executable(old old.cpp)\nadd_executable(${PROJECT_NAME} main.cpp)', 'main.cpp': C_MAIN });
        assert.equal(cfg.targets[0].id, 'cmake:demo');
        assert.match(cfg.targets[0].cmd, /exec stdbuf -i0 -oL \.\/\.ss\/bin\/'demo'$/);
    });

    test('file names are quoted for the shell', () => {
        const { cmd } = detect({ "it's; rm -rf x.c": C_MAIN }).targets[0];
        assert.ok(cmd.includes("'it'\\''s; rm -rf x.c'"), cmd);
        assert.match(cmd, /-o \.ss\/bin\/it_s_rm_rf_x_c /);
    });
});

describe('Java', () => {
    test('plain files: finds the source folder from the package name', () => {
        const { cmd } = detect({ 'src/com/shop/Main.java': javaMain('Main', 'com.shop'), 'src/com/shop/Cart.java': 'package com.shop; class Cart {}' }).targets[0];
        assert.match(cmd, /-sourcepath 'src' 'src\/com\/shop\/Main\.java' && exec java -cp \.ss\/classes 'com\.shop\.Main'$/);
    });

    test('Maven runs the main class', () => {
        const cfg = detect({ 'pom.xml': '<project/>', 'src/main/java/a/App.java': javaMain('App', 'a'), 'src/test/java/a/AppTest.java': javaMain('AppTest', 'a') });
        assert.deepEqual(cfg.targets.map(t => t.cmd), ["mvn -q -B compile exec:java -Dexec.mainClass='a.App'"]);
    });

    test('Spring Boot is a server, with Maven and with Gradle', () => {
        for (const files of [
            { 'pom.xml': '<artifactId>spring-boot-starter-parent</artifactId>', 'src/main/java/A.java': javaMain('A') },
            { 'build.gradle': "plugins { id 'org.springframework.boot' version '3.5.0' }", 'src/main/java/A.java': javaMain('A') }
        ]) {
            const cfg = detect(files);
            assert.equal(cfg.targets[0].preview, true);
            assert.match(cfg.targets[0].cmd, /SERVER_PORT=\$PORT/);
            assert.equal(cfg.deploy.kind, 'server');
        }
    });
});

describe('other projects keep working', () => {
    test('a web app with some native code is still a web app', () => {
        const cfg = detect({ 'package.json': '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"^8"}}', 'index.html': '', 'native/lib.c': C_MAIN, 'src-tauri/Cargo.toml': cargo('x'), 'src-tauri/src/main.rs': RUST_MAIN });
        assert.equal(cfg.label, 'Vite app');
    });
    test('go.mod next to a package.json: the JavaScript side runs', () => {
        const cfg = detect({ 'package.json': '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"^8"}}', 'go.mod': 'module x', 'main.go': GO_SERVER });
        assert.equal(cfg.label, 'Vite app');
    });
    test('a static site with a .c file is still a static site', () => assert.equal(detect({ 'index.html': '', 'demo.c': C_MAIN }).label, 'Static website'));
    test('Python with a .cpp file is still Python', () => assert.equal(detect({ 'main.py': 'print(1)', 'fast.cpp': C_MAIN }).env, 'python'));
    test('a Python app next to a Cargo.toml is still Python', () => assert.equal(detect({ 'requirements.txt': 'flask', 'app.py': '', 'Cargo.toml': cargo('x'), 'src/main.rs': RUST_MAIN }).env, 'python'));
    test('a Go server with a page folder is Go, not a static site', () => {
        assert.equal(detect({ 'go.mod': 'module x', 'main.go': GO_SERVER, 'static/index.html': '', 'index.html': '' }).env, 'go');
        assert.equal(detect({ 'main.go': GO_SERVER, 'static/index.html': '' }).env, 'go');
    });
    test('an uploaded folder runs from that folder', () => {
        const cfg = detect({ 'my-api/go.mod': 'module x', 'my-api/main.go': GO_SERVER, 'my-api/web/index.html': '' });
        assert.deepEqual([cfg.env, cfg.root, cfg.install[0].dir], ['go', 'my-api', 'my-api']);
    });
    test('files without anything to run are still an empty project', () => assert.equal(detect({ 'notes.txt': 'hi', 'util.h': '' }).label, 'Empty project'));
});

describe('build output is not source code', () => {
    test('target/ next to pom.xml is skipped, a normal target/ folder is not', () => {
        assert.deepEqual(withProject({ 'pom.xml': '', 'target/a.txt': '' }, listFiles), ['pom.xml']);
        assert.deepEqual(withProject({ 'x.js': '', 'target/a.txt': '' }, listFiles).sort(), ['target/a.txt', 'x.js']);
    });
});

describe('single files and packages', () => {
    test('files run only where the tools exist', () => {
        assert.equal(fileCommand('a.go', 'go').cmd, "go run 'a.go'");
        assert.equal(fileCommand('a b.py', 'node').cmd, "python3 'a b.py'");
        assert.match(fileCommand('x/a.cpp', 'python').cmd, /g\+\+ .*'x\/a\.cpp'/);
        assert.match(fileCommand('a.go', 'node', 'Node.js 22').error, /Node\.js 22 environment/);
        assert.match(fileCommand('a.js', 'python').error, /can't run \.js/);
        assert.match(fileCommand('a.css', 'node').error, /\.css/);
    });

    test('packages are added with the language\'s own tool', () => {
        assert.equal(packageCommand('go', 'github.com/gin-gonic/gin@v1.10.0').cmd, "go get 'github.com/gin-gonic/gin@v1.10.0'");
        assert.equal(packageCommand('rust', 'serde').cmd, "cargo add 'serde'");
        assert.ok(packageCommand('go', 'gin').error);
        assert.ok(packageCommand('java', 'x').error);
        assert.equal(packageCommand('node', 'axios'), null);
        assert.equal(packageCommand('python', 'numpy'), null);
    });

    test('Go package paths pass validation, shell tricks do not', () => {
        assert.equal(isValidPackageName('github.com/golang-jwt/jwt/v5'), true);
        for (const bad of ["github.com/a/b'; rm -rf /", 'github.com/a/$(id)', 'github.com/a b']) assert.equal(isValidPackageName(bad), false, bad);
    });
});

describe('browser mode', () => {
    test('C and C++ run in the browser, with their helper files', () => {
        const p = plan(templateFiles('C++ Program'));
        assert.equal(p.runtime, 'cpp');
        assert.deepEqual([p.targets[0].engine, p.targets[0].file, p.targets[0].sources], ['cpp', 'main.cpp', ['main.cpp', 'greeting.cpp']]);
    });

    test('paths are relative to the project, also from a subfolder', () => {
        const [t] = plan({ 'app/CMakeLists.txt': 'add_executable(x main.cpp)', 'app/main.cpp': C_MAIN, 'app/inc/a.h': '' }).targets;
        assert.deepEqual([t.engine, t.sources, t.includes], ['cpp', ['app/main.cpp'], ['app/inc']]);
    });

    test('Go, Rust and Java say what they need', () => {
        for (const type of ['Go API', 'Rust Program', 'Java Program']) {
            const p = plan(templateFiles(type));
            assert.equal(p.runtime, 'none');
            assert.equal(p.targets[0].engine, 'unsupported');
            assert.match(p.targets[0].reason, /server with Docker/);
            assert.equal(p.deploy.kind, null);
        }
    });
});
