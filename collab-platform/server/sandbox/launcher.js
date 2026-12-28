// sandbox/launcher.js - runs inside the sandbox and starts all services of one project.
//
// services.js turns this file into a `node -e` command, so it needs nothing but Node.js itself.
// Keep it plain ASCII. Arguments: the services as base64 JSON, then the preview port.
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');

const [, , encoded, previewPort] = process.argv; // argv[1] is this file itself
const { up, services } = JSON.parse(Buffer.from(encoded, 'base64').toString());
const WAIT_MS = 60000;

const say = (name, text) => console.log(`[${name}] ${text}`);

const answers = (port) => new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
    socket.setTimeout(1000, () => done(false));
});

/** Prints whole lines with the service's name in front, so two outputs never mix within a line. */
const relay = (stream, out, name) => {
    let rest = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop();
        for (const line of lines) out.write(`[${name}] ${line}\n`);
    });
    stream.on('end', () => { if (rest) out.write(`[${name}] ${rest}\n`); });
};

let running = 0;
let allStarted = false;
let exitCode = 0;

const start = (service) => {
    const port = String(service.port || previewPort);
    const child = spawn(service.cmd.replace(/\$PORT\b/g, port), {
        cwd: path.resolve(up || '.', service.dir || '.'),
        env: { ...process.env, PORT: port },
        shell: true,
        // An open stdin: Create React App shuts down as soon as its input is closed
        stdio: ['pipe', 'pipe', 'pipe']
    });
    running++;
    service.alive = true;
    relay(child.stdout, process.stdout, service.name);
    relay(child.stderr, process.stderr, service.name);
    child.on('error', (err) => say(service.name, err.message));
    child.on('close', (code) => {
        running--;
        service.alive = false;
        if (code) exitCode = code;
        say(service.name, `stopped with exit code ${code}${running || !allStarted ? '. The rest of the project keeps running.' : ''}`);
        if (!running && allStarted) process.exit(exitCode);
    });
};

/** Until the port answers, the service has stopped, or the time is up. */
const waitFor = async (service) => {
    const until = Date.now() + WAIT_MS;
    while (service.alive && Date.now() < until) {
        if (await answers(service.port)) return say(service.name, `ready on port ${service.port}`);
        await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (service.alive) say(service.name, `is not answering on port ${service.port} yet. Starting the rest anyway.`);
};

(async () => {
    // Back ends first: a page that loads before its API exists only shows errors
    for (const service of services) {
        if (service.port && await answers(service.port)) say(service.name, `port ${service.port} is already in use by another program`);
        start(service);
        if (service.port) await waitFor(service);
    }
    allStarted = true;
    if (!running) process.exit(exitCode);
})();
