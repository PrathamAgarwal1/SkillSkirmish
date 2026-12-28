# How SkillSkirmish works, and why

This is about the decisions: what each part does, what happens when it breaks, and what limits how many people can use it. To install it, see [DEPLOYMENT.md](DEPLOYMENT.md). To launch and run it, see [LAUNCH.md](LAUNCH.md).

## The whole picture

```mermaid
flowchart LR
    B[Browser: IDE, WebContainer, Pyodide, Clang] -->|HTTPS| P[Caddy]
    P -->|website| S[(static files)]
    P -->|most requests| A[api servers, any number]
    P -->|sockets, runs, battles, deploys| L[live server, one]
    A --> M[(MongoDB)]
    L --> M
    A <-->|messages, counters| R[(Redis)]
    L <--> R
    L --> D[Docker sandboxes, optional]
    B <-->|voice and video| B2[Other browsers]
```

One program plays all the server parts. `SERVER_ROLE` picks one: `all` (default: one server does everything, no Redis needed), `api` or `live`.

| Part | Keeps in memory | When it stops |
|---|---|---|
| Caddy | Nothing | Nobody gets in. Restarts in about a second. |
| api server | Nothing that matters | The others take over. Nobody notices. |
| live server | Sockets, open files, voice rooms, battles, the sandbox list | See [below](#when-the-live-server-stops) |
| Redis | Messages on their way, rate-limit counters | Each server counts for itself. Messages between servers stop until it is back. |
| MongoDB | Everything that must last | Servers report "not ready" and keep trying to connect. |

## Why two kinds of servers

Most requests only read or write the database, so any server can answer them. Those are easy to scale: start more. A file that five people are typing in is different: it lives in one server's memory, and every keystroke has to pass through it.

Mixing both in one server means that the easy part can't grow without the hard part. So they are split, and Caddy decides by the address of a request (`deploy/Caddyfile`). A test fails when the code and that list no longer agree.

Sometimes an api server needs the live one. For example, an AI fix changes a file that people have open. It asks over Redis (`utils/cluster.js`). The code that asks doesn't know whether the answer comes from this process or another one.

### What limits it

**The live server is one process, so it is the limit.** Measured on a laptop with 10 people typing in the same file: about 65 edits a second come in, about 600 copies go out, and 95% arrive within 11 ms. That is not its maximum, which nobody has measured yet. The number of copies grows with the square of the people in one file, so one very busy file costs more than many quiet ones.

The next step would be several live servers, with every project on exactly one of them: Caddy can pick the server from a hash of the project's id. It isn't built, because nothing shows yet that one server is too small, and it would make voice rooms and battles harder too. Watch `nodejs_eventloop_lag_p99_seconds` of the live server to know when it is time.

## Live editing

Files use [Yjs](https://yjs.dev), a CRDT: every change can be merged in any order and everyone ends up with the same text, so nobody waits for a lock.

1. The browser changes its own copy right away and collects changes for up to 40 ms.
2. The group goes to the live server as a few bytes, not as the whole file.
3. The live server merges it and passes it on.
4. Open files are saved to MongoDB every 30 seconds, when the last person leaves, and before the server stops.

Changing the database alone isn't enough when a file is open: the open copy would be saved over it later. So the AI fix changes the open copy itself.

Every save is also kept as a version (`utils/fileHistory.js`, the last 50, for 90 days).

### When the live server stops

- **On purpose** (a new version): it reports "not ready", saves all open files, then closes the connections. Browsers reconnect by themselves.
- **By a crash:** up to 30 seconds of typing isn't in the database. The browsers that have the file open still have it, but a file reloaded before it is saved loses those seconds. Battles and calls that are going on end.

## Running people's code

Code from strangers is the most dangerous thing here. There are two ways, with the same IDE:

- **In the browser** (default for `deploy/`): JavaScript in a WebContainer, Python in Pyodide, C and C++ with Clang as WebAssembly. The server never runs any of it. Free, and it scales by itself, because everybody brings their own computer.
- **In Docker sandboxes** on a server of your own: one container per project, no root, no Linux capabilities, limits on memory, CPU and processes, no way to private networks. Needed for Go, Rust, Java and PyTorch.

Starting a sandbox and installing packages is the heaviest work of all. At most three start at once (`SANDBOX_PARALLEL_STARTS`). The others wait in line and see their place in it. Thirty at once would make all thirty slow.

The server doesn't trust files from a sandbox either. Test results are read by a command inside it. If the server opened the file itself, a project could make it a link to one of the server's own files.

## Security

| Danger | What stops it |
|---|---|
| Reading someone else's project | Every route checks the membership in the database. Sockets check it when joining, and only accept edits to files they opened. |
| A published app stealing sign-in tokens | Apps are served from another address than the website, so the browser keeps them apart. |
| Guessing passwords | Failed sign-ins are counted per account and per address, shared by all servers. |
| Flooding | A limit per person for anything that costs CPU, disk, bandwidth or AI. Small request bodies, except where files are uploaded, and there only after signing in. |
| Harmful published apps | Anyone signed in can report one. Admins take it down, and its team can't publish it again or delete it to get a new address. |
| A harmful account that is already signed in | See [below](#taking-back-a-sign-in). |
| Stolen database | Passwords are hashed. Projects' variables are encrypted (AES-256-GCM) with a key that isn't in the database. |
| Secrets reaching an AI service | "Fix with AI" leaves out `.env` and key files, and hides the values of the project's variables. |
| Instructions hidden in code for the AI | It can only propose. Its answer must be exact edits of files it was given, and a person applies them. |
| A break-in in a server | No root, read-only disk, no capabilities. MongoDB and Redis can't be reached from outside. |

### Taking back a sign-in

A sign-in token says who you are and is valid for 10 hours. No server has to look anything up, which is fast, but also means that nobody can take it back. So blocking an account needs one more question per request: is it blocked?

| Way | Cost | A block works after |
|---|---|---|
| Ask the database every time | One more query for every request | At once |
| Tokens that last a few minutes, and are renewed | A second kind of token, and more to get wrong | Minutes |
| **Keep the list of blocked accounts in memory** | One small query per server every 10 seconds | At once on one server, 10 seconds on the others |

The list is short, because few accounts are blocked, so the third way costs almost nothing. When the database is away, the last list still counts. Open connections are closed at once on all servers, through Redis.

Admin rights are the opposite: rarely needed and dangerous. They are read from the database every time, and only a command with access to the database can give them.

## The Python debugger

Python can call a function before every line it runs (`sys.settrace`). When the program has to stop, our function doesn't return: it waits for the next command. So the program stands still, with all its variables in place.

That needs a thread that may stand still. Python already runs in a Web Worker, so the page keeps working. The page writes a command into memory that both share (`SharedArrayBuffer`), and wakes the worker up with `Atomics.notify`. Normal messages wouldn't do, because a worker that waits can't receive any.

- **Speed:** calling a function for every line is slow. So functions in files without a breakpoint aren't watched, and libraries never are.
- **A running program** doesn't ask for commands. "Pause" and new breakpoints interrupt it, in the way Ctrl+C does in a terminal.
- **Limits:** only Python, and always in the browser, also on a server with Docker. Packages that Pyodide doesn't have can't be debugged.

The debugger itself (`client/src/runtime/debugger.py`) knows nothing about the browser. It gets three functions from outside, so its tests run with normal Python.

## Things that must happen once

With several servers, "every hour" would happen several times. Before the daily skill check, a server takes a lease in MongoDB (`utils/lease.js`). Only one gets it, and it expires if that server dies. The same lease stops a double click from grading an assessment twice.

## Speed

Measured on one laptop with 50 people at once (`npm run loadtest`), before and after:

| | Before | After | What changed |
|---|---|---|---|
| List a project with 200 files | 71/s, 1,850 KB | 366/s, 47 KB | The list no longer contains the files' contents, and answers are compressed |
| First visit to the website | 1,672 KB | 232 KB | The editor and each page are downloaded when they are opened. CI fails above 300 KB. |
| "Who am I" | – | about 900/s, p95 74 ms | |
| An edit reaching the others | – | p95 7 to 11 ms | |

Pages that people open all the time have indexes, and tests ask MongoDB for its plan to prove that they are used.

## Knowing what is going on

- **Logs:** in production one JSON object per line. Every request has an id that Caddy makes, that all servers write down, and that comes back in `X-Request-Id` and in error answers.
- **Metrics:** `GET /api/metrics` for Prometheus. The label is the route's pattern (`/api/files/:fileId`), never the address, or every project would add to Prometheus' memory for good.
- **Alerts:** `deploy/alerts.yml`. Each one says what people notice and what to do first.
- **Health:** `/api/health/live` ("restart me if this fails") and `/api/health/ready` ("send me nobody right now") are different questions. Restarting servers because the database is down only makes it worse.
