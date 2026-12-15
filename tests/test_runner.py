#!/usr/bin/env python3
"""Evidence-gate parsing for CLI runner test output (RUNNER_DESIGN §12 B2)."""
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import agentdb  # noqa: E402
import runner  # noqa: E402


class ParseTestOutputTest(unittest.TestCase):
    def test_unittest_requires_positive_count(self):
        self.assertEqual(
            runner.parse_test_output("Ran 3 tests in 0.1s\n\nOK\n", 0),
            (True, 3, 0))
        self.assertEqual(
            runner.parse_test_output("Ran 0 tests in 0.0s\n\nOK\n", 0),
            (False, 0, 0))

    def test_pytest_summary(self):
        self.assertEqual(
            runner.parse_test_output("collected 2 items\n2 passed in 0.1s\n", 0),
            (True, 2, 0))
        self.assertEqual(
            runner.parse_test_output("1 passed, 1 failed in 0.2s\n", 1),
            (False, 1, 1))

    def test_node_tap_and_spec_reporters(self):
        tap = ("TAP version 13\nok 1 - math\n1..1\n"
               "# tests 1\n# pass 1\n# fail 0\n")
        spec = ("✔ math (1ms)\nℹ tests 1\nℹ suites 0\n"
                "ℹ pass 1\nℹ fail 0\n")
        self.assertEqual(runner.parse_test_output(tap, 0), (True, 1, 0))
        self.assertEqual(runner.parse_test_output(spec, 0), (True, 1, 0))
        failing = "✖ math (1ms)\nℹ tests 1\nℹ pass 0\nℹ fail 1\n"
        self.assertFalse(runner.parse_test_output(failing, 1)[0])

    def test_unknown_output_never_counts_as_passed(self):
        self.assertEqual(
            runner.parse_test_output("exit 0, no cases ran\n", 0), (False, 0, 0))




class ExpectedPathsTest(unittest.TestCase):
    def test_literal_and_directory_roots(self):
        self.assertEqual(runner.in_expected_paths(["app.py"], ["app.py"]),
                         (True, []))
        self.assertEqual(runner.in_expected_paths(["tests/test_app.py"], ["tests"]),
                         (True, []))
        ok, outside = runner.in_expected_paths(["README.md"], ["app.py"])
        self.assertFalse(ok)
        self.assertEqual(outside, ["README.md"])

    def test_glob_and_double_star(self):
        self.assertEqual(
            runner.in_expected_paths(["tests/test_app.py"], ["tests/**"]),
            (True, []))
        self.assertEqual(
            runner.in_expected_paths(["src/a/b.py"], ["src/**"]),
            (True, []))
        self.assertEqual(
            runner.in_expected_paths(["src/a/b.py"], ["*.py"]),
            (True, []))
        ok, outside = runner.in_expected_paths(
            ["tests/test_app.py", "README.md"], ["tests/**"])
        self.assertFalse(ok)
        self.assertEqual(outside, ["README.md"])

    def test_empty_policy_allows_everything(self):
        self.assertEqual(runner.in_expected_paths(["anything"], []), (True, []))


class RunnerHeartbeatTest(unittest.TestCase):
    def test_heartbeat_thread_keeps_long_runs_alive_across_bridge_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp)
            conn = agentdb.connect(agentdb.default_db_path(state_dir))
            agentdb.init_schema(conn)
            run_id = agentdb.create_run(
                conn, task_id="task-hb", worktree_path=tmp, base_commit="base")
            conn.execute(
                "UPDATE runs SET heartbeat_at=? WHERE id=?",
                ("2020-01-01T00:00:00Z", run_id))
            conn.commit()
            stop, thread = runner.start_heartbeat(state_dir, run_id, 0.1)
            time.sleep(0.45)
            stop.set()
            thread.join(timeout=2)
            row = agentdb.get_run(conn, run_id)
            self.assertNotEqual(row["heartbeat_at"], "2020-01-01T00:00:00Z")
            self.assertTrue(row["heartbeat_at"].startswith("20"))
            conn.close()


if __name__ == "__main__":
    unittest.main()
