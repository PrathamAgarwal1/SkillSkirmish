// Runs a real project of each compiled language, and a web page with a Python API, in its Docker
// sandbox: build the image, run the template like the ▶ Run button does, and deploy it if it's a server. Needs Docker, but no database.
// Usage: npm run sandbox:test            -> go, rust, cpp, java and fullstack
//        npm run sandbox:test -- go rust -> only those
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const driver = require('../sandbox/dockerDriver');
const { APP_PORT } = require('../sandbox/config');
const { detectRunConfig } = require('../sandbox/runConfig');
const { TEMPLATES } = require('../sandbox/templates');

const template = (type) => Object.fromEntries(TEMPLATES[type].map(f => [f.path, f.content]));

const FRONT_END = (apiPort) => ({
    'frontend/package.json': '{"private":true,"type":"module","devDependencies":{"vite":"^6.0.0"}}',
    'frontend/index.html': '<h1>page</h1>',
    'frontend/vite.config.js': `export default { server: { proxy: { '/api': 'http://127.0.0.1:${apiPort}' } } }`
});

// `prompt`: must show up before `input` is sent. `page`: [path, text] the web server must answer with.
const CASES = {
    fullstack: [
        {
            name: 'Vite page with a FastAPI back end',
            files: {
                ...FRONT_END(8000), 'backend/requirements.txt': 'fastapi\nuvicorn\n',
                'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()\n\n@app.get("/api/hello")\ndef hello():\n    return {"message": "hi from python"}\n'
            },
            page: ['/api/hello', 'hi from python']
        }
    ],
    go: [{ name: 'Go API template', files: template('Go API'), page: ['/api/todos', 'Learn Go'] }],
    rust: [
        { name: 'Rust template', files: template('Rust Program'), output: 'is 18' },
        { name: 'single .rs file', files: { 'a.rs': 'fn main() { println!("one file"); }' }, output: 'one file' }
    ],
    cpp: [
        { name: 'C++ template', files: template('C++ Program'), prompt: "What's your name?", input: 'Asha', output: 'Your name has 4 letters' },
        {
            name: 'C prompt without a newline',
            files: { 'a.c': '#include <stdio.h>\nint main(void) { int n; printf("Number: "); scanf("%d", &n); printf("double %d\\n", 2 * n); }' },
            prompt: 'Number:', input: '21', output: 'double 42'
        },
        {
            name: 'CMake',
            files: { 'CMakeLists.txt': 'cmake_minimum_required(VERSION 3.16)\nproject(demo CXX)\nadd_executable(${PROJECT_NAME} main.cpp)', 'main.cpp': '#include <iostream>\nint main() { std::cout << "built with cmake\\n"; }' },
            output: 'built with cmake'
        }
    ],
    java: [
        { name: 'Java template', files: template('Java Program'), output: 'Asha has 380' },
        {
            name: 'Maven',
            files: {
                'pom.xml': '<project><modelVersion>4.0.0</modelVersion><groupId>t</groupId><artifactId>t</artifactId><version>1</version><properties><maven.compiler.release>21</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties></project>',
                'src/main/java/t/App.java': 'package t; public class App { public static void main(String[] a) { System.out.println("built with maven"); } }'
            },
            output: 'built with maven'
        },
        {
            name: 'plain Java web server',
            files: { 'Web.java': 'import com.sun.net.httpserver.*; import java.net.*; public class Web { public static void main(String[] a) throws Exception { var s = HttpServer.create(new InetSocketAddress(Integer.parseInt(System.getenv("PORT"))), 0); s.createContext("/", x -> { x.sendResponseHeaders(200, 2); x.getResponseBody().write("hi".getBytes()); x.close(); }); s.start(); } }' },
            page: ['/', 'hi']
        }
    ]
};

const MINUTE = 60 * 1000;
const withPort = (cmd) => cmd.replace(/\$PORT\b/g, String(APP_PORT));
const env = { PORT: String(APP_PORT), HOST: '0.0.0.0' };

const fetchText = (port, url) => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: url, timeout: 3000 }, (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => resolve(body));
    }).on('error', () => resolve(null)).on('timeout', function () { this.destroy(); });
});

/** Waits until check() returns something truthy; fails with `what` after `ms`. */
const until = async (check, what, ms = 3 * MINUTE) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
        const value = await check();
        if (value) return value;
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`Timed out: ${what}`);
};
const pageAnswers = (port, [url, text]) => until(async () => (await fetchText(port, url))?.includes(text), `${url} should contain "${text}"`);

async function runCase(envId, testCase, index) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-sandbox-'));
    const projectId = `test-${envId}-${index}`;
    const appName = `ss-test-app-${envId}-${index}`;
    let output = '';
    try {
        for (const [p, content] of Object.entries(testCase.files)) {
            fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
            fs.writeFileSync(path.join(dir, p), content);
        }
        const config = detectRunConfig(dir);
        if (config.env !== envId) throw new Error(`Detected as ${config.env}`);

        const port = await driver.ensureWorkspace(projectId, envId, dir);
        const exec = (cmd, cwd) => {
            const state = { code: null };
            state.handle = driver.exec({ projectId, execId: `t${Date.now()}`, cmd: withPort(cmd), cwd, env, onData: (d) => { output += d; }, onExit: (code) => { state.code = code; } });
            return state;
        };
        for (const step of config.install) {
            const run = exec(step.cmd, step.dir);
            await until(() => run.code !== null, step.cmd);
            if (run.code !== 0) throw new Error(`${step.cmd} exited with ${run.code}`);
        }

        const run = exec(config.targets[0].cmd, config.root);
        const failed = () => { if (run.code) throw new Error(`exited with ${run.code}`); };
        if (testCase.page) {
            await until(async () => { failed(); return (await fetchText(port, testCase.page[0]))?.includes(testCase.page[1]); }, 'the preview should answer');
            await run.handle.kill();
            await until(async () => (await fetchText(port, testCase.page[0])) === null, 'Stop should end the server', 15 * 1000);
        } else {
            if (testCase.prompt) {
                await until(() => { failed(); return output.includes(testCase.prompt); }, `should ask "${testCase.prompt}"`);
                run.handle.write(`${testCase.input}\n`);
            }
            await until(() => run.code !== null, 'the program should finish');
            failed();
            if (!output.includes(testCase.output)) throw new Error(`"${testCase.output}" is missing from the output`);
        }

        if (config.deploy.kind === 'server') {
            const code = await driver.runBuild({ name: `${appName}-build`, envId, dir, cmd: `set -e; ${withPort(config.deploy.build)}`, env, onData: (d) => { output += d; } });
            if (code !== 0) throw new Error(`Deploy build exited with ${code}`);
            await pageAnswers(await driver.startApp({ name: appName, envId, dir, cmd: withPort(config.deploy.start), env }), testCase.page);
        }
    } catch (err) {
        err.message += `\n--- output ---\n${output.slice(-3000)}`;
        throw err;
    } finally {
        await driver.stopApp(appName);
        await driver.removeWorkspace(projectId);
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

(async () => {
    const wanted = process.argv.slice(2);
    const unknown = wanted.filter(id => !CASES[id]);
    if (unknown.length) throw new Error(`Unknown environment: ${unknown.join(', ')}. Choose from ${Object.keys(CASES).join(', ')}.`);
    if (!(await driver.isAvailable())) throw new Error('Docker is not reachable. Start Docker and try again.');

    let failures = 0;
    for (const envId of wanted.length ? wanted : Object.keys(CASES)) {
        console.log(`\n=== ${envId}`);
        await driver.ensureImage(envId, (line) => console.log(line));
        for (const [i, testCase] of CASES[envId].entries()) {
            const started = Date.now();
            try {
                await runCase(envId, testCase, i);
                console.log(`✓ ${testCase.name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
            } catch (err) {
                failures++;
                console.log(`✗ ${testCase.name}\n${err.message}`);
            }
        }
    }
    process.exit(failures ? 1 : 0);
})().catch((err) => {
    console.error(err.message);
    process.exit(1);
});
