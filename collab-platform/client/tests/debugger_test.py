"""Tests for src/runtime/debugger.py with normal Python. Run by debugger.test.js."""
import os
import signal
import sys
import tempfile
import textwrap
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "runtime"))
sys.dont_write_bytecode = True
from debugger import Debugger, code_lines  # noqa: E402

STOPS = ("continue", "over", "in", "out")


class Session:
    """Runs a program, and gives the debugger the commands of the test one by one."""

    def __init__(self, source, commands=(), breakpoints=None, helper=None, signals=()):
        self.commands = list(commands)
        self.signals = [None, *signals]  # the first question is before the program starts
        self.events, self.where, self.error = [], [], None
        self.ns = {"__name__": "__main__", "interrupt": lambda: signal.raise_signal(signal.SIGINT)}
        with tempfile.TemporaryDirectory() as root:
            for name, text in {"main.py": source, "helper.py": helper}.items():
                if text is not None:
                    with open(os.path.join(root, name), "w") as file:
                        file.write(textwrap.dedent(text).strip() + "\n")
            sys.path.insert(0, root)
            sys.modules.pop("helper", None)
            points = {path: [p if isinstance(p, dict) else {"line": p} for p in lines] for path, lines in (breakpoints or {}).items()}
            with open(os.path.join(root, "main.py")) as file:
                code = compile(file.read(), "main.py", "exec")
            try:
                with Debugger(root, "main.py", self.wait, self.poll, self.send, points):
                    exec(code, self.ns)
            except BaseException as error:
                self.error = error
            finally:
                sys.path.remove(root)

    def wait(self):
        command = self.commands.pop(0) if self.commands else "continue"
        return {"cmd": command} if isinstance(command, str) else command

    def poll(self):
        return self.signals.pop(0) if self.signals else None

    def send(self, event):
        self.events.append(event)
        if event["kind"] == "paused":
            top = event["frames"][0]
            self.where.append((top["name"], top["line"]))

    def paused(self, n=0):
        return [e for e in self.events if e["kind"] == "paused"][n]

    def answers(self):
        return [e for e in self.events if e["kind"] == "answer"]


def variables(event, frame=0):
    return {v["name"]: v["text"] for v in event["frames"][frame]["vars"]}


ADD = """
    def add(a, b):
        total = a + b
        return total

    x = add(1, 2)
    y = add(x, 10)
    done = True
"""


class Stepping(unittest.TestCase):
    def test_stops_at_the_first_line_without_breakpoints(self):
        self.assertEqual(Session(ADD).where, [("<module>", 1)])

    def test_step_over_does_not_enter_functions(self):
        self.assertEqual(Session(ADD, ["over"] * 4).where, [("<module>", n) for n in (1, 5, 6, 7)])

    def test_step_in_and_out(self):
        s = Session(ADD, ["over", "in", "out", "over"])
        self.assertEqual(s.where, [("<module>", 1), ("<module>", 5), ("add", 2), ("<module>", 6), ("<module>", 7)])

    def test_step_over_the_last_line_goes_to_the_caller(self):
        s = Session(ADD, ["over", "over", "over"], {"main.py": [3]})
        self.assertEqual(s.where, [("add", 3), ("<module>", 6), ("add", 3), ("<module>", 7)])

    def test_step_over_recursion_stays_in_the_same_call(self):
        s = Session("""
            def f(n):
                if n:
                    f(n - 1)
                return n
            f(3)
        """, ["over", "over"], {"main.py": [{"line": 2, "condition": "n == 3"}]})
        self.assertEqual(s.where, [("f", 2), ("f", 3), ("f", 4)])
        self.assertEqual(variables(s.paused(2)), {"n": "3"})

    def test_steps_into_a_function_called_by_a_library(self):
        s = Session("""
            import functools
            def plus(a, b):
                return a + b
            r = functools.reduce(lambda a, b: plus(a, b), [1, 2, 3])
        """, ["continue"] * 2, {"main.py": [3]})
        self.assertEqual(s.where, [("plus", 3), ("plus", 3)])

    def test_never_stops_in_a_library(self):
        s = Session("import json\nx = json.dumps({'a': 1})\ny = 1", ["in", "in", "in"])
        self.assertEqual(s.where, [("<module>", 1), ("<module>", 2), ("<module>", 3)])

    def test_generator(self):
        s = Session("""
            def numbers():
                yield 1
                yield 2
            for n in numbers():
                print(end="")
        """, ["over"], {"main.py": [2]})
        self.assertEqual(s.where, [("numbers", 2), ("<module>", 5)])

    def test_step_over_await_stays_in_the_function(self):
        s = Session("""
            import asyncio
            async def work():
                await asyncio.sleep(0.001)
                return 5
            asyncio.run(work())
        """, ["over"], {"main.py": [3]})
        self.assertEqual(s.where, [("work", 3), ("work", 4)])


class Breakpoints(unittest.TestCase):
    def test_every_time(self):
        self.assertEqual(Session(ADD, [], {"main.py": [2]}).where, [("add", 2)] * 2)

    def test_condition(self):
        s = Session("for i in range(100):\n    x = i * 2", [], {"main.py": [{"line": 2, "condition": "i == 42"}]})
        self.assertEqual(len(s.where), 1)
        self.assertEqual(variables(s.paused())["i"], "42")

    def test_broken_condition_stops_and_says_why(self):
        s = Session("x = 1\ny = 2", [], {"main.py": [{"line": 2, "condition": "nope > 1"}]})
        self.assertIn("NameError", s.paused()["reason"])

    def test_on_a_comment_uses_the_next_line(self):
        s = Session("x = 1\n\n# comment\ny = 2", [], {"main.py": [2]})
        self.assertEqual(s.where, [("<module>", 4)])
        self.assertEqual(s.events[0], {"kind": "moved", "breakpoints": {"main.py": [[2, 4]]}})

    def test_after_the_last_line_never_stops(self):
        s = Session("x = 1\n# end", ["continue"], {"main.py": [1, 2]})
        self.assertEqual(s.events[0]["breakpoints"], {"main.py": [[2, None]]})
        self.assertEqual(s.where, [("<module>", 1)])

    def test_in_an_imported_file(self):
        s = Session("import helper\nhelper.go(5)", [], {"helper.py": [2]}, helper="def go(n):\n    return n + 1")
        self.assertEqual([(f["path"], f["line"]) for f in s.paused()["frames"]], [("helper.py", 2), ("main.py", 2)])

    def test_added_while_paused(self):
        s = Session(ADD, [{"cmd": "continue", "breakpoints": {"main.py": [{"line": 7}]}}], {"main.py": [5]})
        self.assertEqual(s.where, [("<module>", 5), ("<module>", 7)])

    def test_added_while_running_in_a_function_that_was_not_watched(self):
        s = Session("""
            def loop():
                interrupt()
                a = 1
                b = 2
            loop()
        """, [], {"main.py": [{"line": 5, "condition": "False"}]}, signals=[{"cmd": "breakpoints", "breakpoints": {"main.py": [{"line": 4}]}}])
        self.assertEqual(s.where, [("loop", 4)])

    def test_lines_of_a_function(self):
        self.assertEqual(code_lines('def f():\n    """Text."""\n    # c\n    return 1\n', "x"), {1, 4})


class Interrupting(unittest.TestCase):
    LOOP = "n = 0\nwhile n < 5:\n    n += 1\n    if n == 3:\n        interrupt()\nend = 1"

    def test_pause(self):
        s = Session(self.LOOP, ["continue"], {"main.py": [{"line": 6, "condition": "False"}]}, signals=[{"cmd": "pause"}])
        self.assertEqual(len(s.where), 1)
        self.assertEqual(variables(s.paused())["n"], "3")

    def test_stop_while_running(self):
        s = Session(self.LOOP, ["continue"], signals=[{"cmd": "stop"}])
        self.assertIsInstance(s.error, KeyboardInterrupt)
        self.assertNotIn("end", s.ns)

    def test_stop_while_paused(self):
        s = Session(ADD, ["over", "stop"])
        self.assertIsInstance(s.error, KeyboardInterrupt)
        self.assertNotIn("x", s.ns)

    def test_stop_before_the_start(self):
        s = Session(ADD)
        with self.assertRaises(KeyboardInterrupt), Debugger(".", "main.py", None, lambda: {"cmd": "stop"}, s.send):
            pass
        signal.signal(signal.SIGINT, signal.default_int_handler)

    def test_a_signal_without_a_command_changes_nothing(self):
        self.assertIsNone(Session(self.LOOP, ["continue"]).error)


class Values(unittest.TestCase):
    def ask(self, source, line, *commands):
        s = Session(source, [{"id": i, "frame": 0, **c} for i, c in enumerate(commands)], {"main.py": [line]})
        return s, s.answers()

    def test_open_nested_values(self):
        s = Session("data = {'a': [1, 2]}\nend = 1", [{"cmd": "children", "id": 1, "ref": 0}, {"cmd": "children", "id": 2, "ref": 1}], {"main.py": [2]})
        first, second = s.answers()
        self.assertEqual((first["value"][0]["name"], first["value"][0]["text"]), ("'a'", "[1, 2]"))
        self.assertEqual([v["text"] for v in second["value"]], ["1", "2"])

    def test_objects(self):
        s, (answer,) = self.ask("class Cat:\n    def __init__(self): self.name = 'Mia'\nc = Cat()\nend = 1", 4, {"cmd": "children", "ref": 0})
        self.assertEqual(answer["value"][0]["name"], "name")
        self.assertEqual(list(variables(s.paused())), ["c"])  # not the class

    def test_big_values_stay_short(self):
        s = Session("big = list(range(10**6))\ntext = 'x' * 10**6\nend = 1", [{"cmd": "children", "id": 1, "ref": 0}], {"main.py": [3]})
        self.assertLess(len(variables(s.paused())["big"]), 100)
        self.assertLess(len(variables(s.paused())["text"]), 200)
        self.assertEqual(len(s.answers()[0]["value"]), 100)

    def test_a_broken_repr(self):
        s = Session("class Bad:\n    def __repr__(self): raise ValueError('no')\nb = Bad()\nend = 1", [], {"main.py": [4]})
        self.assertIn("Bad", variables(s.paused())["b"])

    def test_evaluate_and_change(self):
        source = "def f():\n    a = 1\n    b = [a, 2]\n    return a\nr = f()"
        s, answers = self.ask(source, 4, {"cmd": "eval", "text": "[x + a for x in b]"}, {"cmd": "eval", "text": "nope"}, {"cmd": "eval", "text": "a = 50"}, {"cmd": "variables"})
        self.assertEqual(answers[0]["value"]["text"], "[2, 3]")
        self.assertIn("NameError", answers[1]["error"])
        if sys.version_info >= (3, 13):  # older versions can't change a local variable from outside
            self.assertEqual(answers[3]["value"][0]["text"], "50")
            self.assertEqual(s.ns["r"], 50)

    def test_evaluate_in_the_caller(self):
        s = Session(ADD, [{"cmd": "eval", "id": 1, "frame": 1, "text": "x"}], {"main.py": [{"line": 2, "condition": "b == 10"}]})
        self.assertEqual(s.answers()[0]["value"]["text"], "3")


class Errors(unittest.TestCase):
    def test_shows_the_variables_of_a_crash(self):
        s = Session("""
            def half(n):
                return 10 / n
            for i in (2, 1, 0):
                half(i)
        """, ["continue"], {"main.py": [{"line": 2, "condition": "False"}]})
        event = s.paused()
        self.assertEqual((event["reason"], event["error"]), ("error", "ZeroDivisionError: division by zero"))
        self.assertEqual([(f["name"], f["line"]) for f in event["frames"]], [("half", 2), ("<module>", 4)])
        self.assertEqual(variables(event), {"n": "0"})
        self.assertIsInstance(s.error, ZeroDivisionError)

    def test_a_caught_error_does_not_stop(self):
        s = Session("try:\n    1 / 0\nexcept ZeroDivisionError:\n    ok = True", [], {"main.py": [{"line": 4, "condition": "False"}]})
        self.assertEqual(s.where, [])
        self.assertTrue(s.ns["ok"])

    def test_exit_does_not_stop(self):
        self.assertEqual(Session("raise SystemExit(3)", ["continue"]).where, [("<module>", 1)])

    def test_everything_is_put_back(self):
        before = signal.getsignal(signal.SIGINT)
        Session("1 / 0", ["continue", "continue"])
        self.assertIsNone(sys.gettrace())
        self.assertIs(signal.getsignal(signal.SIGINT), before)


if __name__ == "__main__":
    unittest.main()
