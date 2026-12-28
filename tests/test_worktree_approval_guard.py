#!/usr/bin/env python3
"""Approval/worktree lifecycle guard regression tests.

Covers the two defects found in the 2026-12-28 engineering review:

1. A run waiting for approval must keep its worktree — releasing it leaves an
   approval that can never be merged.
2. A run that already lost its worktree must not stay in ``waiting_approval``;
   the startup repair marks it failed with a reason the owner can act on.
"""
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import code_workspace


def _git(cwd, *args):
    return subprocess.run(
        ["git", *args], cwd=str(cwd), capture_output=True, text=True)


class ApprovalWorktreeGuardTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-approval-guard-"))
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        _git(self.repo, "init", "-q")
        _git(self.repo, "config", "user.name", "Guard Test")
        _git(self.repo, "config", "user.email", "guard@example.test")
        (self.repo / "base.txt").write_text("base\n", encoding="utf-8")
        _git(self.repo, "add", "-A")
        _git(self.repo, "commit", "-qm", "base")
        self.base = _git(
            self.repo, "rev-parse", "HEAD").stdout.strip()
        self.state = self.tmp / "state"
        self.state.mkdir()
        self.store = code_workspace.CodeWorkspaceStore(self.state)
        self.workspace = self.store.add_workspace(str(self.repo), "Repo")

    def _add_run(self, run_id, worktree, status="waiting_approval",
                 head=None):
        run = {
            "id": run_id,
            "workspaceId": self.workspace["id"],
            "branch": "ao/" + run_id,
            "worktree": str(worktree),
            "baseCommit": self.base,
            "headCommit": head or self.base,
            "status": status,
            "projectMode": "git",
            "createdAt": "2026-12-28T00:00:00Z",
            "updatedAt": "2026-12-28T00:00:00Z",
        }
        self.store.data["runs"].append(run)
        self.store._save()
        return run

    def test_waiting_approval_worktree_is_retained(self):
        worktree = self.tmp / "wt-keep"
        worktree.mkdir()
        self._add_run("cr-keep", worktree)

        inspection = self.store.inspect_worktree("cr-keep")
        self.assertIn("pending_approval", inspection["retainReasons"])
        self.assertFalse(inspection["safeToRelease"])

        result = self.store.release_run_worktree(
            "cr-keep", reason="auto_release", released_by="test")
        self.assertTrue(result.get("retained"), result)
        self.assertFalse(result.get("released"), result)
        self.assertTrue(worktree.is_dir(), "worktree must survive approval")
        run = self.store.run("cr-keep") if hasattr(self.store, "run") else None
        if run is None:
            run = [r for r in self.store.data["runs"]
                   if r["id"] == "cr-keep"][0]
        self.assertEqual(run["status"], "waiting_approval")

    def test_released_worktree_expires_pending_approval(self):
        worktree = self.tmp / "wt-gone"
        self._add_run("cr-gone", worktree)
        self.assertFalse(worktree.exists())

        # A fresh store (bridge startup) repairs the impossible approval.
        reopened = code_workspace.CodeWorkspaceStore(self.state)
        self.assertIn("cr-gone", reopened.orphanApprovalsExpired)
        run = [r for r in reopened.data["runs"] if r["id"] == "cr-gone"][0]
        self.assertEqual(run["status"], "failed")
        self.assertEqual(
            run["failReason"], "worktree_released_before_approval")
        self.assertEqual(run["approvalExpiredReason"], "worktree_missing")
        self.assertTrue(run.get("approvalExpiredAt"))

        # Idempotent: a second boot changes nothing and reports nothing.
        again = code_workspace.CodeWorkspaceStore(self.state)
        self.assertEqual(again.orphanApprovalsExpired, [])
        run = [r for r in again.data["runs"] if r["id"] == "cr-gone"][0]
        self.assertEqual(run["status"], "failed")

    def test_existing_worktree_approval_not_expired(self):
        worktree = self.tmp / "wt-live"
        worktree.mkdir()
        self._add_run("cr-live", worktree)
        reopened = code_workspace.CodeWorkspaceStore(self.state)
        self.assertEqual(reopened.orphanApprovalsExpired, [])
        run = [r for r in reopened.data["runs"] if r["id"] == "cr-live"][0]
        self.assertEqual(run["status"], "waiting_approval")

    def test_terminal_run_is_never_touched(self):
        missing = self.tmp / "wt-done"
        self._add_run("cr-done", missing, status="done")
        reopened = code_workspace.CodeWorkspaceStore(self.state)
        run = [r for r in reopened.data["runs"] if r["id"] == "cr-done"][0]
        self.assertEqual(run["status"], "done")
        self.assertNotIn("approvalExpiredAt", run)


if __name__ == "__main__":
    unittest.main()
