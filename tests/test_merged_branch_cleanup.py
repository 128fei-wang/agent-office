#!/usr/bin/env python3
"""Tests for T2131-1: delete merged local branches that were never pushed."""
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


class MergedBranchCleanupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-merged-branch-"))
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
            "prompt": "merged branch cleanup",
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

    def release_worktree(self, run):
        released = self.store.release_run_worktree(
            run["id"], reason="test_cleanup", released_by="tester")
        self.assertTrue(released["ok"], released)
        self.assertTrue(released["released"], released)
        self.assertFalse(Path(run["worktree"]).exists())
        return released

    def branch_exists(self, branch):
        return bool(self.git(
            "branch", "--list", branch, check=False).stdout.strip())

    def add_unmerged_commit(self, branch):
        # The worktree has been released, so the branch is free to check out
        # in the main repository for adding a commit exclusive to the branch.
        self.git("checkout", "-q", branch)
        (self.repo / "unmerged.txt").write_text("unique\n", encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-qm", "unmerged worker commit")
        head = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("checkout", "-q", "main")
        return head

    def test_default_retains_merged_unpushed_branch(self):
        run = self.start()
        self.retire(run)
        self.release_worktree(run)

        result = self.store.delete_run_branch(
            run["id"], released_by="tester")

        self.assertTrue(result["ok"], result)
        self.assertFalse(result["deleted"])
        self.assertTrue(result["retained"])
        self.assertEqual(result["state"], "retained")
        self.assertIn("unpushed_commits", result["reasons"])
        self.assertEqual(result["reason"], "unpushed_commits")
        self.assertTrue(result["branchResource"]["merged"])
        self.assertTrue(result["branchResource"]["unpushed"])
        self.assertTrue(self.branch_exists(run["branch"]))

    def test_allow_merged_unpushed_deletes_merged_local_branch(self):
        run = self.start()
        self.retire(run)
        self.release_worktree(run)
        branch = run["branch"]

        result = self.store.delete_run_branch(
            run["id"], released_by="tester",
            allow_merged_unpushed=True)

        self.assertTrue(result["ok"], result)
        self.assertTrue(result["deleted"], result)
        self.assertFalse(result["retained"])
        self.assertEqual(result["state"], "deleted")
        self.assertFalse(self.branch_exists(branch))
        stored = self.store.get_run(run["id"])
        self.assertEqual(stored["branchCleanupState"], "deleted")
        self.assertEqual(stored["branchCleanupBy"], "tester")

    def test_allow_merged_unpushed_still_retains_unmerged_branch(self):
        run = self.start()
        self.retire(run)
        self.release_worktree(run)
        self.add_unmerged_commit(run["branch"])

        result = self.store.delete_run_branch(
            run["id"], released_by="tester",
            allow_merged_unpushed=True)

        self.assertTrue(result["ok"], result)
        self.assertFalse(result["deleted"])
        self.assertTrue(result["retained"])
        self.assertEqual(result["state"], "retained")
        self.assertIn("unmerged_commits", result["reasons"])
        self.assertEqual(result["reason"], "unmerged_commits")
        self.assertFalse(result["branchResource"]["merged"])
        self.assertTrue(self.branch_exists(run["branch"]))

    def test_allow_merged_unpushed_retains_branch_in_use_worktree(self):
        run = self.start()
        self.retire(run)
        worktree = Path(run["worktree"])
        self.assertTrue(worktree.is_dir())

        result = self.store.delete_run_branch(
            run["id"], released_by="tester",
            allow_merged_unpushed=True)

        self.assertTrue(result["ok"], result)
        self.assertFalse(result["deleted"])
        self.assertTrue(result["retained"])
        self.assertEqual(result["state"], "retained")
        self.assertIn(
            result["reason"], ("worktree_present", "branch_in_use"))
        self.assertTrue(worktree.is_dir())
        self.assertTrue(self.branch_exists(run["branch"]))

    def test_allow_merged_unpushed_retains_shared_worktree_reference(self):
        first = self.start()
        self.retire(first)
        self.release_worktree(first)
        second = self.start(
            worktreeMode="reuse", branch=first["branch"])
        self.retire(second)
        self.assertTrue(Path(second["worktree"]).is_dir())

        result = self.store.delete_run_branch(
            first["id"], released_by="tester",
            allow_merged_unpushed=True)

        self.assertTrue(result["ok"], result)
        self.assertFalse(result["deleted"])
        self.assertTrue(result["retained"])
        self.assertEqual(result["state"], "retained")
        self.assertIn("shared_worktree", result["reasons"])
        self.assertNotIn("unpushed_commits", result["reasons"])
        self.assertTrue(self.branch_exists(first["branch"]))


if __name__ == "__main__":
    unittest.main()
