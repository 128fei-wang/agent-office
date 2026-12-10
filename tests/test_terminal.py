#!/usr/bin/env python3
"""Interactive PTY tests for the Workbench terminal."""
import base64
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import terminal


@unittest.skipUnless(terminal.available(), "POSIX PTY is not available")
class TerminalManagerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.manager = terminal.TerminalManager()

    def tearDown(self):
        self.manager.stop_all()
        self.tmp.cleanup()

    def read_until(self, run_id, marker, timeout=6.0):
        cursor = 0
        out = ""
        deadline = time.time() + timeout
        while time.time() < deadline:
            result = self.manager.read(run_id, cursor, 1.0)
            cursor = result["cursor"]
            out += base64.b64decode(result["data"]).decode("utf-8", "replace")
            if marker in out:
                return out
        return out

    def test_shell_roundtrip_resize_and_stop(self):
        session = self.manager.start("run-one", self.tmp.name, 100, 30)
        self.assertTrue(session.alive)
        self.assertEqual(Path(session.cwd), Path(self.tmp.name).resolve())
        self.assertIn(session.describe()["shell"], ("zsh", "bash", "sh", "fish"))
        self.manager.write("run-one", "printf 'AO_TERM_OK\\n'\n")
        output = self.read_until("run-one", "AO_TERM_OK")
        self.assertIn("AO_TERM_OK", output)
        size = self.manager.resize("run-one", 120, 40)
        self.assertEqual(size, {"cols": 120, "rows": 40})
        self.assertTrue(self.manager.stop("run-one"))
        deadline = time.time() + 5
        while time.time() < deadline and session.alive:
            time.sleep(0.05)
        self.assertFalse(session.alive)
        self.assertIsNotNone(session._exit_code)

    def test_multiple_shells_per_run_and_explicit_reuse(self):
        first = self.manager.start("run-two", self.tmp.name, 90, 24)
        second = self.manager.start("run-two", self.tmp.name, 110, 30)
        self.assertNotEqual(first.id, second.id)
        self.assertEqual(len(self.manager.list("run-two")), 2)
        again = self.manager.start("run-two", self.tmp.name, 120, 40,
                                   terminal_id=first.id)
        self.assertEqual(again.id, first.id)
        self.assertEqual((again.cols, again.rows), (120, 40))
        self.assertTrue(self.manager.stop("run-two", second.id))
        self.assertEqual([s["id"] for s in self.manager.list("run-two")], [first.id])
        self.assertFalse(self.manager.stop("run-two", second.id))

    def test_tree_pids_never_returns_pid_zero(self):
        session = terminal.PtySession.__new__(terminal.PtySession)
        session._pid = 0
        self.assertEqual(session._tree_pids(), [])

    def test_rejects_missing_worktree(self):
        with self.assertRaises(terminal.TerminalError) as ctx:
            self.manager.start("run-three", str(Path(self.tmp.name) / "missing"))
        self.assertEqual(ctx.exception.code, "worktree_missing")

    def test_child_does_not_inherit_bridge_fds(self):
        if not Path("/dev/fd").exists():
            self.skipTest("/dev/fd is not available")
        read_fd, write_fd = os.pipe()
        sentinel = 191
        try:
            os.dup2(write_fd, sentinel)
            os.close(write_fd)
            self.manager.start("run-fd", self.tmp.name, 80, 24)
            self.manager.write(
                "run-fd", "printf 'FDS:'; ls /dev/fd | tr '\\n' ','; printf 'END\\n'\n")
            output = self.read_until("run-fd", "END")
            segment = output.split("FDS:")[-1].split("END")[0]
            fds = [item.strip() for item in segment.split(",") if item.strip().isdigit()]
            self.assertNotIn(str(sentinel), fds)
        finally:
            os.close(read_fd)
            try:
                os.close(sentinel)
            except OSError:
                pass

    def test_stop_terminates_background_jobs(self):
        beat = Path(self.tmp.name) / "beat.log"
        self.manager.start("run-jobs", self.tmp.name, 80, 24)
        self.manager.write(
            "run-jobs",
            "(while true; do echo tick >> beat.log; sleep 0.2; done) &\n")
        deadline = time.time() + 6
        while time.time() < deadline and not beat.exists():
            time.sleep(0.05)
        self.assertTrue(beat.exists(), "background job never started")
        self.assertGreater(beat.stat().st_size, 0)
        self.assertTrue(self.manager.stop("run-jobs"))
        time.sleep(0.6)
        before = beat.stat().st_size
        time.sleep(1.2)
        after = beat.stat().st_size
        self.assertEqual(before, after, "background job survived terminal stop")

    def test_per_run_terminal_cap_prunes_oldest(self):
        ids = []
        for _ in range(5):
            ids.append(self.manager.start("run-cap", self.tmp.name).id)
        rows = self.manager.list("run-cap")
        self.assertEqual(len(rows), 4)
        self.assertNotIn(ids[0], [row["id"] for row in rows])
        self.assertTrue(rows[-1]["exitCode"] is None or rows[-1]["exitCode"] == 0)

    def test_cursor_is_incremental_and_bounded(self):
        self.manager.start("run-four", self.tmp.name, 80, 24)
        self.manager.write("run-four", "printf 'first\\n'\n")
        output = self.read_until("run-four", "first")
        self.assertIn("first", output)
        cursor = self.manager.read("run-four", 0, 0.2)["cursor"]
        self.assertGreater(cursor, 0)
        tail = None
        for _ in range(20):
            tail = self.manager.read("run-four", cursor, 0.3)
            cursor = tail["cursor"]
            if base64.b64decode(tail["data"]) == b"":
                break
        self.assertEqual(base64.b64decode(tail["data"]), b"")
        history = self.manager.read("run-four", 0, 0.2)
        self.assertGreater(len(history["data"]), 0)
        self.assertGreaterEqual(history["cursor"], cursor)
        ahead = self.manager.read("run-four", 10 ** 9, 0.2)
        self.assertEqual(ahead["data"], "")


if __name__ == "__main__":
    unittest.main()
