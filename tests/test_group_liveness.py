#!/usr/bin/env python3
"""Regression tests for process-group liveness edge cases.

macOS returns EPERM from ``killpg(pgid, 0)`` when a process group contains
only zombies waiting to be reaped.  Stop proofs must not report such a group
as a live, unreadable worker group (which caused flaky 502 stop responses
under load).
"""
import os
import signal
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import code_workspace  # noqa: E402


class GroupLivenessEpermTest(unittest.TestCase):
    def test_eperm_without_readable_identity_is_treated_as_gone(self):
        with mock.patch.object(
                code_workspace.os, "killpg", side_effect=PermissionError(1, "EPERM")), \
                mock.patch.object(
                    code_workspace, "process_start_identity", return_value=None):
            info = code_workspace.group_liveness(4242, "darwin:1.000000")
        self.assertFalse(info["alive"])
        self.assertTrue(info["verified"])
        self.assertEqual(info["state"], "exited")
        self.assertEqual(info["proof"], "group_unreadable_gone")
        self.assertEqual(info["expectedStart"], "darwin:1.000000")
        self.assertEqual(info["observedStart"], "")

    def test_eperm_with_generic_oserror_eperm_is_treated_as_gone(self):
        err = OSError(1, "Operation not permitted")
        with mock.patch.object(code_workspace.os, "killpg", side_effect=err), \
                mock.patch.object(
                    code_workspace, "process_start_identity", return_value=None):
            info = code_workspace.group_liveness(4242, "darwin:1.000000")
        self.assertFalse(info["alive"])
        self.assertTrue(info["verified"])
        self.assertEqual(info["proof"], "group_unreadable_gone")

    def test_eperm_with_matching_identity_stays_alive_but_unreadable(self):
        with mock.patch.object(
                code_workspace.os, "killpg", side_effect=PermissionError(1, "EPERM")), \
                mock.patch.object(
                    code_workspace, "process_start_identity",
                    return_value="darwin:1.000000"):
            info = code_workspace.group_liveness(4242, "darwin:1.000000")
        self.assertTrue(info["alive"])
        self.assertEqual(info["state"], "unreadable")
        self.assertEqual(info["proof"], "group_unreadable")

    def test_eperm_with_reused_identity_reports_reused(self):
        with mock.patch.object(
                code_workspace.os, "killpg", side_effect=PermissionError(1, "EPERM")), \
                mock.patch.object(
                    code_workspace, "process_start_identity",
                    return_value="darwin:9.999999"):
            info = code_workspace.group_liveness(4242, "darwin:1.000000")
        self.assertFalse(info["alive"])
        self.assertTrue(info["verified"])
        self.assertEqual(info["state"], "reused")
        self.assertEqual(info["proof"], "group_pid_reused")

    def test_eperm_without_expected_identity_and_unreadable_is_gone(self):
        with mock.patch.object(
                code_workspace.os, "killpg", side_effect=PermissionError(1, "EPERM")), \
                mock.patch.object(
                    code_workspace, "process_start_identity", return_value=None):
            info = code_workspace.group_liveness(4242, "")
        self.assertFalse(info["alive"])
        self.assertTrue(info["verified"])
        self.assertEqual(info["proof"], "group_unreadable_gone")

    def test_esrch_still_reports_gone(self):
        with mock.patch.object(
                code_workspace.os, "killpg",
                side_effect=ProcessLookupError(3, "No such process")):
            info = code_workspace.group_liveness(4242, "darwin:1.000000")
        self.assertFalse(info["alive"])
        self.assertEqual(info["proof"], "group_gone")

    @unittest.skipUnless(sys.platform == "darwin", "macOS zombie EPERM behavior")
    def test_macos_unreaped_zombie_group_is_not_alive_unreadable(self):
        proc = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            start_new_session=True,
        )
        try:
            pgid = proc.pid
            expected = code_workspace.process_start_identity(pgid)
            self.assertTrue(expected)
            os.kill(proc.pid, signal.SIGKILL)
            deadline = time.time() + 3.0
            info = {}
            while time.time() < deadline:
                info = code_workspace.group_liveness(pgid, expected)
                if not info.get("alive"):
                    break
                time.sleep(0.05)
            self.assertFalse(info.get("alive"), info)
            self.assertTrue(info.get("verified"), info)
            self.assertIn(info.get("state"), ("exited", "missing", "reused"), info)
            self.assertNotEqual(info.get("proof"), "group_unreadable", info)
        finally:
            try:
                proc.kill()
            except OSError:
                pass
            try:
                proc.wait(timeout=5)
            except Exception:
                pass


if __name__ == "__main__":
    unittest.main()
