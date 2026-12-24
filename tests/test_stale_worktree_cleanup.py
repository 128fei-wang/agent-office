#!/usr/bin/env python3
"""Tests for T2141-1: self-heal stale prunable worktree registrations."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import code_cleanup  # noqa: E402
import code_workspace  # noqa: E402


class StaleWorktreeCleanupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-stale-worktree-"))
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

    def git(self, *args, cwd=None, check=True):
        result = subprocess.run(
            ["git", "-C", str(cwd or self.repo), *args],
            capture_output=True, text=True, timeout=20)
        if check and result.returncode != 0:
            self.fail(result.stderr or result.stdout)
        return result

    def start(self, **body):
        payload = {
            "prompt": "stale worktree cleanup",
            "agentCmd": "true",
            "permission": "review",
        }
        payload.update(body)
        run = self.store.start_run(self.workspace["id"], payload)
        self.pids.append(int(run.get("pid") or 0))
        return run

    def retire(self, run):
        pid = int(run.get("pid") or 0)
        if pid:
            try:
                os.waitpid(pid, 0)
            except (ChildProcessError, OSError):
                pass
        return self.store.get_run(run["id"])

    def branch_exists(self, branch):
        return bool(self.git(
            "branch", "--list", branch, check=False).stdout.strip())

    def worktree_porcelain(self):
        return self.git("worktree", "list", "--porcelain").stdout

    def lists_worktree(self, worktree):
        resolved = str(Path(worktree).resolve())
        return any(
            line == "worktree " + resolved
            for line in self.worktree_porcelain().splitlines()
        )

    def is_prunable(self, worktree):
        resolved = str(Path(worktree).resolve())
        for block in self.worktree_porcelain().split("\n\n"):
            lines = block.splitlines()
            if lines and lines[0] == "worktree " + resolved:
                return any(line.startswith("prunable") for line in lines)
        return False

    def add_unmerged_commit(self, run):
        # The run's worktree still owns the branch, so commit exclusive work
        # there before the directory is removed.
        worktree = Path(run["worktree"])
        (worktree / "unmerged.txt").write_text("unique\n", encoding="utf-8")
        self.git("add", "-A", cwd=worktree)
        self.git("commit", "-qm", "unmerged worker commit", cwd=worktree)
        return self.git("rev-parse", "HEAD", cwd=worktree).stdout.strip()

    def test_missing_prunable_worktree_released_and_merged_branch_deleted(self):
        run = self.start()
        self.retire(run)
        worktree = Path(run["worktree"])
        self.assertTrue(worktree.is_dir())
        self.assertTrue(self.branch_exists(run["branch"]))

        shutil.rmtree(worktree)
        # No manual prune: Git still lists the missing directory as prunable.
        self.assertTrue(self.lists_worktree(worktree), self.worktree_porcelain())
        self.assertTrue(self.is_prunable(worktree), self.worktree_porcelain())

        info = self.store.inspect_worktree(run["id"])
        self.assertIs(info["exists"], False)
        self.assertIs(info["registered"], True)
        self.assertIn("worktree_missing", info["retainReasons"])

        dry = code_cleanup.cleanup_worktrees(
            self.store, dry_run=True, now=time.time())
        self.assertEqual(dry["eligible"], 1)
        self.assertEqual(dry["plan"]["inspected"], 1)
        self.assertEqual(dry["plan"]["unknown"], 0)
        self.assertEqual(dry["plan"]["releaseWorktrees"], 0)
        self.assertEqual(dry["plan"]["alreadyReleasedWorktrees"], 1)
        self.assertEqual(dry["plan"]["deleteBranches"], 1)
        self.assertEqual(dry["plan"]["retainBranches"], 0)
        # Dry run is read-only: run state and branch stay untouched.
        stored = self.store.get_run(run["id"])
        self.assertFalse(stored.get("worktreeReleasedAt"))
        self.assertTrue(self.branch_exists(run["branch"]))

        summary = code_cleanup.cleanup_worktrees(
            self.store, now=time.time())
        self.assertNotIn("plan", summary)
        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(summary["released"], 0)
        self.assertEqual(summary["alreadyReleased"], 1)
        self.assertEqual(summary["retained"], 0)
        self.assertEqual(summary["retainReasons"], {})
        self.assertEqual(summary["branchesDeleted"], 1)
        self.assertEqual(summary["branchesRetained"], 0)
        self.assertEqual(summary["errors"], 0)
        self.assertFalse(self.branch_exists(run["branch"]))
        self.assertFalse(
            self.lists_worktree(worktree), self.worktree_porcelain())
        stored = self.store.get_run(run["id"])
        self.assertEqual(stored["worktreeState"], "released")
        self.assertTrue(stored.get("worktreeReleasedAt"))
        self.assertEqual(stored["branchCleanupState"], "deleted")

    def test_missing_unregistered_worktree_marks_released(self):
        run = self.start()
        self.retire(run)
        worktree = Path(run["worktree"])
        self.assertTrue(worktree.is_dir())

        shutil.rmtree(worktree)
        self.git("worktree", "prune")
        self.assertFalse(self.lists_worktree(worktree))

        info = self.store.inspect_worktree(run["id"])
        self.assertIs(info["exists"], False)
        self.assertIs(info["registered"], False)
        self.assertNotIn("worktree_missing", info["retainReasons"])

        released = self.store.release_run_worktree(
            run["id"], reason="test_cleanup", released_by="tester")
        self.assertTrue(released["ok"], released)
        self.assertIs(released["released"], True)
        self.assertIs(released["already"], True)
        self.assertIs(released["retained"], False)
        stored = self.store.get_run(run["id"])
        self.assertEqual(stored["worktreeState"], "released")
        self.assertTrue(stored.get("worktreeReleasedAt"))

    def test_missing_prunable_unmerged_branch_is_retained(self):
        run = self.start()
        self.retire(run)
        worktree = Path(run["worktree"])
        self.assertTrue(worktree.is_dir())
        self.add_unmerged_commit(run)

        shutil.rmtree(worktree)
        # No manual prune: the stale registration is left for cleanup.
        self.assertTrue(self.lists_worktree(worktree), self.worktree_porcelain())
        self.assertTrue(self.is_prunable(worktree), self.worktree_porcelain())

        summary = code_cleanup.cleanup_worktrees(
            self.store, now=time.time())
        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(summary["released"], 0)
        self.assertEqual(summary["alreadyReleased"], 1)
        self.assertEqual(summary["retained"], 0)
        self.assertEqual(summary["retainReasons"], {})
        self.assertEqual(summary["branchesDeleted"], 0)
        self.assertEqual(summary["branchesRetained"], 1)
        self.assertEqual(
            summary["branchRetainReasons"], {"unmerged_commits": 1})
        self.assertEqual(summary["errors"], 0)
        self.assertTrue(self.branch_exists(run["branch"]))
        # The stale registration is gone even though the branch was kept.
        self.assertFalse(
            self.lists_worktree(worktree), self.worktree_porcelain())
        stored = self.store.get_run(run["id"])
        self.assertEqual(stored["worktreeState"], "released")
        self.assertTrue(stored.get("worktreeReleasedAt"))
        self.assertNotEqual(stored.get("branchCleanupState"), "deleted")


if __name__ == "__main__":
    unittest.main()
