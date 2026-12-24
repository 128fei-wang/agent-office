#!/usr/bin/env python3
"""Tests for T2160-1: default new code run base is repository HEAD."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import code_workspace  # noqa: E402


class DefaultBaseHeadTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-default-base-"))
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("checkout", "-qb", "main")
        self.git("config", "user.name", "Code Test")
        self.git("config", "user.email", "code@example.test")
        (self.repo / "README.md").write_text("base\n", encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-qm", "base")
        self.state = self.tmp / "state"
        self.runner = self.tmp / "fake-runner.py"
        self.runner.write_text(
            "import sys\nsys.exit(0)\n", encoding="utf-8")
        self.store = code_workspace.CodeWorkspaceStore(
            self.state, runner_path=self.runner)
        self.workspace = self.store.add_workspace(
            str(self.repo), "Test Repo")
        self.pids = []

    def tearDown(self):
        for pid in self.pids:
            if not pid:
                continue
            try:
                os.waitpid(pid, 0)
            except (ChildProcessError, OSError):
                pass
        shutil.rmtree(self.tmp, ignore_errors=True)

    def git(self, *args, cwd=None):
        result = subprocess.run(
            ["git", "-C", str(cwd or self.repo), *args],
            capture_output=True, text=True, timeout=20)
        if result.returncode != 0:
            self.fail(result.stderr or result.stdout)
        return result

    def advance_dev_branch(self):
        main_head = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("checkout", "-qb", "dev")
        (self.repo / "dev-only.txt").write_text(
            "dev branch only\n", encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-qm", "dev only")
        dev_head = self.git("rev-parse", "HEAD").stdout.strip()
        self.assertNotEqual(dev_head, main_head)
        return main_head, dev_head

    def start(self, **body):
        payload = {
            "prompt": "default base test",
            "agentCmd": "true",
            "permission": "review",
        }
        payload.update(body)
        run = self.store.start_run(self.workspace["id"], payload)
        self.pids.append(int(run.get("pid") or 0))
        return run

    def test_default_base_uses_current_branch_not_stale_workspace_base(self):
        self.assertEqual(self.workspace["base"], "main")
        main_head, dev_head = self.advance_dev_branch()

        run = self.start()

        self.assertEqual(run["baseCommit"], dev_head)
        self.assertNotEqual(run["baseCommit"], main_head)
        self.assertEqual(run["baseBranch"], "")
        self.assertTrue(
            (Path(run["worktree"]) / "dev-only.txt").is_file())

    def test_explicit_base_branch_still_wins(self):
        main_head, dev_head = self.advance_dev_branch()

        run = self.start(baseBranch="main")

        self.assertEqual(run["baseCommit"], main_head)
        self.assertNotEqual(run["baseCommit"], dev_head)
        self.assertEqual(run["baseBranch"], "main")
        self.assertFalse(
            (Path(run["worktree"]) / "dev-only.txt").exists())

    def test_body_base_ref_still_honored(self):
        main_head, dev_head = self.advance_dev_branch()

        run = self.start(base="main")

        self.assertEqual(run["baseCommit"], main_head)
        self.assertNotEqual(run["baseCommit"], dev_head)


if __name__ == "__main__":
    unittest.main()
