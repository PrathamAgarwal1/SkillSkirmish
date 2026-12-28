"""A debugger for Python programs: breakpoints, stepping, looking at variables.

Python calls a function of ours before every line (sys.settrace). When the program has to stop
there, that function simply doesn't return: it waits for the next command. The program stands
still, and all its variables are there to look at.

Runs in the browser (see pyodide.worker.js). It only needs three functions from outside, so the
tests can run it with normal Python:
  wait()  the next command, as a dict. Blocks until there is one.
  poll()  a command that came while the program was running, or None
  send(event)  tells the IDE what happened

A command is {"cmd": ..., "breakpoints": {path: [{"line", "condition"}]}}. Commands:
continue, over, in, out, pause, stop, breakpoints, eval {id, frame, text}, children {id, ref},
variables {id, frame}.
"""
import ast
import dis
import inspect
import os
import reprlib
import signal
import sys
import types

MAX_ITEMS = 100   # of a list, dict or object, when it is opened
MAX_FRAMES = 50   # endless recursion has a thousand

_short = reprlib.Repr()
_short.maxstring = _short.maxother = 160
_short.maxlist = _short.maxtuple = _short.maxset = _short.maxfrozenset = _short.maxdeque = _short.maxdict = 8
_short.maxlevel = 3


def show(value):
    """The value as one short line. (reprlib also survives a __repr__ that is broken.)"""
    text = _short.repr(value)
    return " ".join(text.split()) if "\n" in text else text


def children(value):
    """What is inside a value, as (name, value) pairs."""
    if isinstance(value, dict):
        items = ((show(k), v) for k, v in value.items())
    elif isinstance(value, (list, tuple)):
        items = ((str(i), v) for i, v in enumerate(value))
    elif isinstance(value, (set, frozenset)):
        items = (("•", v) for v in value)
    elif isinstance(value, (type, types.ModuleType, types.FunctionType)):
        return []
    else:
        items = iter(list(getattr(value, "__dict__", {}).items()))
    out = []
    for pair in items:
        if len(out) == MAX_ITEMS:
            break
        out.append(pair)
    return out


def code_lines(source, filename):
    """The lines that can stop: a comment or an empty line never runs."""
    lines = set()
    todo = [compile(source, filename, "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True)]
    while todo:
        code = todo.pop()
        first = code.co_firstlineno
        # Entering a function reports its "def" line, which is not a stop in that function
        lines.update(line for _, _, line in code.co_lines() if line and (line != first or code.co_name in ("<module>", "<lambda>")))
        todo.extend(c for c in code.co_consts if isinstance(c, types.CodeType))
    return lines


class Debugger:
    def __init__(self, root, main, wait, poll, send, breakpoints=None):
        self.root = os.path.join(root, "")
        self.main = main              # the program's file name, relative to root
        self.wait, self.poll, self.send = wait, poll, send
        self.paths = {}               # file name of code -> path in the project, or None
        self.lines = {}               # path -> lines that can stop
        self.breakpoints = {}         # path -> {line: condition}
        self.mode = "run"             # run | in | over
        self.stop_frame = None        # "over" stops in this frame only
        self.refs = []                # values shown during this pause, so they can be opened
        self.set_breakpoints(breakpoints or {})
        if not any(self.breakpoints.values()):
            self.mode = "in"          # nothing to stop at: stop at the first line

    # ---- Breakpoints ----

    def set_breakpoints(self, wanted):
        moved = {}
        self.breakpoints = {}
        for path, points in wanted.items():
            mine = self.breakpoints[path] = {}
            can_stop = self.stoppable(path)
            for point in points:
                asked = point["line"]
                # On a comment or an empty line: use the next line that runs
                line = min((n for n in can_stop if n >= asked), default=None) if can_stop is not None else asked
                if line is not None:
                    mine[line] = (point.get("condition") or "").strip()
                if line != asked:
                    moved.setdefault(path, []).append([asked, line])
        if moved:
            self.send({"kind": "moved", "breakpoints": moved})

    def stoppable(self, path):
        if path not in self.lines:
            try:
                with open(self.root + path, "rb") as file:
                    self.lines[path] = code_lines(file.read(), path)
            except (OSError, SyntaxError, ValueError):
                self.lines[path] = None  # not known
        return self.lines[path]

    # ---- Called by Python for every call, line and return ----

    def path_of(self, frame):
        """The project file this code is from. None for libraries, which are never stepped through."""
        name = frame.f_code.co_filename
        if name not in self.paths:
            path = None
            if name == self.main:
                path = name
            elif name.startswith(self.root) and "site-packages" not in name:
                path = name[len(self.root):].replace(os.sep, "/")
            self.paths[name] = path
        return self.paths[name]

    def on_call(self, frame, event, arg):
        path = self.path_of(frame)
        # Watching a function makes it slow, so only do it where the program could stop
        if path is None or (self.mode != "in" and not self.breakpoints.get(path)):
            return None
        return self.on_event

    def on_event(self, frame, event, arg):
        if event == "line":
            reason = self.why_stop(frame)
            if reason:
                self.pause(frame, reason)
        elif event == "return" and self.mode == "over" and frame is self.stop_frame and not self.suspended(frame):
            self.step_to_caller(frame)
        return self.on_event

    def suspended(self, frame):
        """An async function that waits comes back later. (Python reports it as a return.)"""
        waits = inspect.CO_COROUTINE | inspect.CO_ASYNC_GENERATOR
        code = frame.f_code
        return bool(code.co_flags & waits) and dis.opname[code.co_code[frame.f_lasti]] == "YIELD_VALUE"

    def why_stop(self, frame):
        if self.mode == "in" or (self.mode == "over" and frame is self.stop_frame):
            return "step"
        points = self.breakpoints.get(self.path_of(frame))
        if not points or frame.f_lineno not in points:
            return None
        condition = points[frame.f_lineno]
        if not condition:
            return "breakpoint"
        try:
            return "breakpoint" if self.evaluate(condition, frame) else None
        except Exception as error:
            return f"condition: {type(error).__name__}: {error}"

    def on_signal(self, number, frame):
        """Interrupts a running program: to stop it, to pause it, or with changed breakpoints."""
        command = self.poll()
        if command is None:
            return
        self.obey(command, frame)

    # ---- Stopping, and what happens next ----

    def step_to_caller(self, frame):
        caller = frame.f_back
        while caller is not None and self.path_of(caller) is None:
            caller = caller.f_back
        self.mode, self.stop_frame = ("over", caller) if caller else ("run", None)

    def watch(self, frame):
        """Functions that are already running have to be watched too."""
        while frame is not None:
            if self.path_of(frame) is not None:
                frame.f_trace = self.on_event
            frame = frame.f_back

    def obey(self, command, frame):
        """Does a command. True: the program goes on."""
        cmd = command["cmd"]
        if "breakpoints" in command:
            self.set_breakpoints(command["breakpoints"])
        if cmd == "stop":
            sys.settrace(None)
            raise KeyboardInterrupt
        if cmd == "breakpoints":
            self.watch(frame)
            return False
        if cmd == "out":
            self.step_to_caller(frame)
        else:
            self.mode = {"continue": "run", "over": "over", "in": "in", "pause": "in"}[cmd]
            self.stop_frame = frame if cmd == "over" else None
        self.watch(frame)
        return True

    def stack(self, frame):
        frames = []
        while frame is not None and len(frames) < MAX_FRAMES:
            if self.path_of(frame) is not None:
                frames.append((frame, frame.f_lineno))
            frame = frame.f_back
        return frames

    def pause(self, frame, reason):
        self.talk(self.stack(frame), {"reason": reason}, frame)

    def crashed(self, error):
        """The program ended with an error. Its variables still exist, so show them."""
        frames, tb = [], error.__traceback__
        while tb is not None:
            if self.path_of(tb.tb_frame) is not None:
                frames.append((tb.tb_frame, tb.tb_lineno))
            tb = tb.tb_next
        if frames:
            self.talk(frames[::-1][:MAX_FRAMES], {"reason": "error", "error": f"{type(error).__name__}: {error}"}, None)

    def talk(self, stack, info, frame):
        """Waits for commands until one of them lets the program go on."""
        self.refs = []
        self.send({"kind": "paused", **info, "frames": [
            {"name": f.f_code.co_name, "path": self.path_of(f), "line": line, "vars": self.variables(f)} for f, line in stack
        ]})
        while True:
            command = self.wait()
            cmd = command["cmd"]
            if cmd == "eval":
                self.answer(command, lambda: self.describe("", self.evaluate(command["text"], stack[command["frame"]][0], True)))
            elif cmd == "children":
                self.answer(command, lambda: [self.describe(n, v) for n, v in children(self.refs[command["ref"]])])
            elif cmd == "variables":
                self.answer(command, lambda: self.variables(stack[command["frame"]][0]))
            elif cmd == "pause":
                continue
            elif frame is None and cmd != "breakpoints":
                break  # after an error there is nothing to go on with
            elif frame is not None and self.obey(command, frame):
                break
        self.refs = []
        self.send({"kind": "running"})

    def answer(self, command, work):
        try:
            self.send({"kind": "answer", "id": command["id"], "value": work()})
        except Exception as error:
            self.send({"kind": "answer", "id": command["id"], "error": f"{type(error).__name__}: {error}"})

    # ---- Values ----

    def describe(self, name, value):
        about = {"name": name, "type": type(value).__name__, "text": show(value)}
        if children(value):
            self.refs.append(value)
            about["ref"] = len(self.refs) - 1
        return about

    def variables(self, frame):
        top = frame.f_locals is frame.f_globals or frame.f_code.co_name == "<module>"
        skip = (types.ModuleType, types.FunctionType, type) if top else types.ModuleType
        return [self.describe(name, value) for name, value in list(frame.f_locals.items())
                if not name.startswith(("__", ".")) and not isinstance(value, skip)]

    def evaluate(self, text, frame, statements=False):
        try:
            code = compile(text.strip(), "<debugger>", "eval")
        except SyntaxError:
            if not statements:
                raise
            exec(compile(text.strip(), "<debugger>", "exec"), frame.f_globals, frame.f_locals)  # x = 5
            return None
        # One scope for all names, so that "lambda" and "[... for ...]" find the local ones too
        return eval(code, {**frame.f_globals, **frame.f_locals})

    # ---- Start and end ----

    def __enter__(self):
        self.old_signal = signal.signal(signal.SIGINT, self.on_signal)
        command = self.poll()  # sent while Python was still loading
        if command:
            self.obey(command, None)
        self.send({"kind": "running"})
        sys.settrace(self.on_call)
        return self

    def __exit__(self, kind, error, tb):
        sys.settrace(None)
        self.stop_frame = None
        try:
            if error is not None and not isinstance(error, (SystemExit, KeyboardInterrupt)):
                self.crashed(error)
        finally:
            signal.signal(signal.SIGINT, self.old_signal)
            self.refs = []
        return False
