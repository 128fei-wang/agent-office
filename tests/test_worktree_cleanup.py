#!/usr/bin/env python3
"""Unit tests for T2130-1 bulk worktree/branch cleanup backend."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

try:
    from . import _bootstrap  # noqa: F401
except ImportError:
    import _bootstrap  # noqa: F401

import code_cleanup  # noqa: E402
import code_workspace  # noqa: E402
import extension_runtime  # noqa: E402
import worktree_board  # noqa: E402
from worktree_board import WorktreeBoard, WorktreeBoardError  # noqa: E402

NOW = 1_800_000_000.0


def iso(epoch):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


def run_row(run_id, status="done", ended_at="2026-01-01T00:00:00Z",
            created_at="2025-12-31T00:00:00Z"):
    return {
        "id": run_id,
        "status": status,
        "createdAt": created_at,
        "endedAt": ended_at,
        "branch": "ao/" + run_id,
        "worktree": "/tmp/nonexistent/" + run_id,
    }


def inspection(exists=True, registered=True, reasons=None, branch=None,
               project_mode="git"):
    if branch is None:
        branch = {"exists": True, "merged": True, "retainReasons": []}
    return {
        "exists": exists,
        "registered": registered,
        "projectMode": project_mode,
        "retainReasons": list(reasons or []),
        "branchResource": branch,
    }


class FakeStore:
    """In-memory store recording cleanup primitive calls."""

    def __init__(self, runs=None, release_results=None, branch_results=None,
                 release_errors=None, branch_errors=None,
                 list_error=None):
        self.runs = list(runs or [])
        self.release_results = dict(release_results or {})
        self.branch_results = dict(branch_results or {})
        self.release_errors = dict(release_errors or {})
        self.branch_errors = dict(branch_errors or {})
        self.list_error = list_error
        self.calls = []
        self.release_calls = []
        self.branch_calls = []
        self.branch_call_args = []

    def list_runs(self, workspace_id="", reconcile=True):
        self.calls.append(("list_runs", workspace_id, reconcile))
        if self.list_error is not None:
            raise self.list_error
        return [dict(row) for row in self.runs]

    def release_run_worktree(self, run_id, reason="released",
                             released_by="", extra_retain_reasons=None):
        self.calls.append(("release_run_worktree", run_id, reason, released_by))
        self.release_calls.append(run_id)
        if run_id in self.release_errors:
            raise self.release_errors[run_id]
        result = self.release_results.get(run_id)
        if result is None:
            result = {
                "ok": True, "released": True, "already": False,
                "retained": False, "state": "released", "reason": reason,
            }
        return dict(result)

    def delete_run_branch(self, run_id, released_by="",
                          allow_merged_unpushed=False):
        self.calls.append((
            "delete_run_branch", run_id, released_by,
            allow_merged_unpushed))
        self.branch_calls.append(run_id)
        self.branch_call_args.append(
            (run_id, released_by, allow_merged_unpushed))
        if run_id in self.branch_errors:
            raise self.branch_errors[run_id]
        result = self.branch_results.get(run_id)
        if result is None:
            result = {
                "ok": True, "deleted": True, "already": False,
                "retained": False, "state": "deleted", "reason": "",
            }
        return dict(result)


class FakeInspectStore:
    """In-memory store exposing the real store's read-only inspection surface.

    ``list_runs`` returns copies (like ``_public_run`` rows), while
    ``_find_run`` returns the live dict.  ``_inspect_worktree_locked`` mirrors
    the real inspector's ``other is run`` identity check: inspecting a copied
    row makes the run appear to share its own worktree.
    """

    def __init__(self, runs=None, inspections=None, inspect_errors=None):
        self.live_runs = {row["id"]: row for row in (runs or [])}
        self.inspections = dict(inspections or {})
        self.inspect_errors = dict(inspect_errors or {})
        self.lock = threading.RLock()
        self.inspect_calls = []
        self.lock_held_during_inspect = []
        self.mutating_calls = []

    def list_runs(self, workspace_id="", reconcile=True):
        return [dict(row) for row in self.live_runs.values()]

    def _find_run(self, run_id):
        return self.live_runs.get(run_id)

    def _inspect_worktree_locked(self, run):
        self.inspect_calls.append(run)
        self.lock_held_during_inspect.append(getattr(self.lock, "held", None))
        run_id = run.get("id")
        if run_id in self.inspect_errors:
            raise self.inspect_errors[run_id]
        payload = self.inspections.get(run_id)
        if payload is None:
            return {}
        if not isinstance(payload, dict):
            return payload
        result = dict(payload)
        live = self.live_runs.get(run_id)
        if live is not None and run is not live:
            reasons = list(result.get("retainReasons") or [])
            if "shared_worktree" not in reasons:
                reasons.append("shared_worktree")
            result["retainReasons"] = reasons
            branch = result.get("branchResource")
            if isinstance(branch, dict):
                branch = dict(branch)
                branch_reasons = list(branch.get("retainReasons") or [])
                if "shared_worktree" not in branch_reasons:
                    branch_reasons.append("shared_worktree")
                branch["retainReasons"] = branch_reasons
                result["branchResource"] = branch
        return result

    def release_run_worktree(self, *args, **kwargs):
        self.mutating_calls.append(("release_run_worktree", args, kwargs))
        raise AssertionError("dry run must not call release_run_worktree")

    def delete_run_branch(self, *args, **kwargs):
        self.mutating_calls.append(("delete_run_branch", args, kwargs))
        raise AssertionError("dry run must not call delete_run_branch")


class CleanupWorktreesTest(unittest.TestCase):
    def test_terminal_candidates_and_active_runs_skipped(self):
        runs = [
            run_row("cr-done", "done"),
            run_row("cr-failed", "failed"),
            run_row("cr-cancelled", "cancelled"),
            run_row("cr-waiting", "waiting_approval"),
            run_row("cr-running", "running"),
            run_row("cr-queued", "queued"),
        ]
        store = FakeStore(runs)
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertTrue(summary["ok"])
        self.assertFalse(summary["dryRun"])
        self.assertEqual(summary["scanned"], 6)
        self.assertEqual(summary["eligible"], 3)
        self.assertEqual(summary["keptActive"], 3)
        self.assertEqual(summary["keptRecent"], 0)
        self.assertEqual(summary["byStatus"],
                         {"done": 1, "failed": 1, "cancelled": 1})
        self.assertEqual(summary["released"], 3)
        self.assertEqual(summary["alreadyReleased"], 0)
        self.assertEqual(summary["branchesDeleted"], 3)
        self.assertEqual(summary["errors"], 0)
        self.assertEqual(store.release_calls,
                         ["cr-done", "cr-failed", "cr-cancelled"])
        self.assertEqual(store.branch_calls,
                         ["cr-done", "cr-failed", "cr-cancelled"])
        for call in store.calls:
            if call[0] == "release_run_worktree":
                self.assertEqual(call[2], "cleanup")
                self.assertEqual(call[3], "cleanup")
            if call[0] == "delete_run_branch":
                self.assertEqual(call[2], "cleanup")
                self.assertTrue(call[3])
        self.assertEqual(store.branch_call_args, [
            ("cr-done", "cleanup", True),
            ("cr-failed", "cleanup", True),
            ("cr-cancelled", "cleanup", True),
        ])

    def test_kept_active_by_status_breakdown(self):
        runs = [
            run_row("cr-wait-1", "waiting_approval"),
            run_row("cr-wait-2", "waiting_approval"),
            run_row("cr-run", "running"),
            run_row("cr-done", "done"),
        ]
        store = FakeStore(runs)
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["keptActive"], 3)
        self.assertEqual(summary["keptActiveByStatus"],
                         {"waiting_approval": 2, "running": 1})
        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(store.release_calls, ["cr-done"])

        dry = code_cleanup.cleanup_worktrees(
            FakeStore(runs), dry_run=True, now=NOW)
        self.assertEqual(dry["keptActive"], 3)
        self.assertEqual(dry["keptActiveByStatus"],
                         {"waiting_approval": 2, "running": 1})

    def test_kept_active_by_status_empty_when_all_terminal(self):
        runs = [
            run_row("cr-done", "done"),
            run_row("cr-failed", "failed"),
            run_row("cr-cancelled", "cancelled"),
        ]
        store = FakeStore(runs)
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["keptActive"], 0)
        self.assertEqual(summary["keptActiveByStatus"], {})
        self.assertEqual(summary["eligible"], 3)

    def test_kept_active_by_status_respects_workspace_filter(self):
        runs = []
        for run_id, workspace_id, status in (
                ("cr-a-wait", "ws-a", "waiting_approval"),
                ("cr-b-run-1", "ws-b", "running"),
                ("cr-b-run-2", "ws-b", "running")):
            row = run_row(run_id, status)
            row["workspaceId"] = workspace_id
            runs.append(row)
        store = FakeStore(runs)
        summary = code_cleanup.cleanup_worktrees(
            store, now=NOW, workspace_id="ws-a")

        self.assertEqual(summary["scanned"], 1)
        self.assertEqual(summary["keptActive"], 1)
        self.assertEqual(summary["keptActiveByStatus"],
                         {"waiting_approval": 1})
        self.assertEqual(summary["eligible"], 0)

    def test_keep_days_uses_ended_at_or_created_at_and_invalid_is_old(self):
        day = 86400
        runs = [
            run_row("cr-recent", "done",
                    ended_at=iso(NOW - 2 * day)),
            run_row("cr-edge", "failed",
                    ended_at=iso(NOW - 7 * day)),
            run_row("cr-old", "done",
                    ended_at=iso(NOW - 8 * day)),
            # endedAt missing -> fall back to createdAt
            run_row("cr-created-recent", "done", ended_at="",
                    created_at=iso(NOW - 1 * day)),
            run_row("cr-created-old", "done", ended_at="",
                    created_at=iso(NOW - 30 * day)),
            # invalid timestamp -> treated as old enough
            run_row("cr-bad-ts", "done",
                    ended_at="not-a-timestamp"),
            # date-only / offset forms parse
            run_row("cr-offset", "timeout",
                    ended_at=time.strftime(
                        "%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(NOW - 10 * day))),
        ]
        store = FakeStore(runs)
        summary = code_cleanup.cleanup_worktrees(
            store, keep_days=7, now=NOW, dry_run=True)

        self.assertEqual(summary["keepDays"], 7)
        self.assertEqual(summary["scanned"], 7)
        self.assertEqual(summary["keptRecent"], 3)
        self.assertEqual(summary["eligible"], 4)
        self.assertEqual(summary["byStatus"], {"done": 3, "timeout": 1})
        self.assertEqual(summary["released"], 0)
        self.assertEqual(store.release_calls, [])
        self.assertEqual(store.branch_calls, [])

        executed = code_cleanup.cleanup_worktrees(
            FakeStore(runs), keep_days=7, now=NOW)
        self.assertEqual(executed["eligible"], 4)
        self.assertEqual(executed["released"], 4)

    def test_dry_run_does_not_call_store_or_mutate(self):
        runs = [run_row("cr-1", "done"), run_row("cr-2", "running")]
        store = FakeStore(runs)
        before = [dict(row) for row in store.runs]
        summary = code_cleanup.cleanup_worktrees(store, dry_run=True, now=NOW)

        self.assertTrue(summary["dryRun"])
        self.assertEqual(summary["scanned"], 2)
        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(summary["keptActive"], 1)
        self.assertEqual(summary["keptRecent"], 0)
        self.assertEqual(summary["byStatus"], {"done": 1})
        self.assertEqual(summary["released"], 0)
        self.assertEqual(summary["alreadyReleased"], 0)
        self.assertEqual(summary["retained"], 0)
        self.assertEqual(summary["retainReasons"], {})
        self.assertEqual(summary["branchesDeleted"], 0)
        self.assertEqual(summary["branchesRetained"], 0)
        self.assertEqual(summary["branchesAbsent"], 0)
        self.assertEqual(summary["branchRetainReasons"], {})
        self.assertEqual(summary["errors"], 0)
        self.assertEqual(summary["errorSamples"], [])
        self.assertNotIn("plan", summary)
        self.assertNotIn("reclaimableBytes", summary)
        self.assertEqual(store.calls, [("list_runs", "", True)])
        self.assertEqual(store.runs, before)

    def test_retained_reports_reasons_and_skips_branch_delete(self):
        runs = [run_row("cr-dirty", "done"), run_row("cr-ok", "done")]
        store = FakeStore(
            runs,
            release_results={
                "cr-dirty": {
                    "ok": True, "released": False, "already": False,
                    "retained": True, "state": "retained",
                    "reason": "uncommitted_changes",
                    "reasons": ["uncommitted_changes", "unmerged_commits"],
                },
            })
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["released"], 1)
        self.assertEqual(summary["retained"], 1)
        self.assertEqual(summary["retainReasons"],
                         {"uncommitted_changes": 1})
        self.assertEqual(store.branch_calls, ["cr-ok"])
        self.assertNotIn("cr-dirty", store.branch_calls)
        self.assertEqual(summary["errors"], 0)

    def test_retained_reason_falls_back_to_reasons_list(self):
        runs = [run_row("cr-1", "done")]
        store = FakeStore(
            runs,
            release_results={
                "cr-1": {
                    "ok": True, "released": False, "already": False,
                    "retained": True, "state": "retained", "reason": "",
                    "reasons": ["active_run"],
                },
            })
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)
        self.assertEqual(summary["retainReasons"], {"active_run": 1})

    def test_release_exception_increments_errors_and_continues(self):
        runs = [
            run_row("cr-boom", "done"),
            run_row("cr-next", "failed"),
        ]
        store = FakeStore(
            runs,
            release_errors={"cr-boom": RuntimeError("release exploded")})
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["errors"], 1)
        self.assertEqual(len(summary["errorSamples"]), 1)
        self.assertIn("release exploded", summary["errorSamples"][0])
        self.assertEqual(summary["eligible"], 2)
        self.assertEqual(summary["released"], 1)
        self.assertEqual(store.release_calls, ["cr-boom", "cr-next"])
        self.assertEqual(store.branch_calls, ["cr-next"])

    def test_release_already_and_branch_outcomes(self):
        runs = [
            run_row("cr-already", "done"),
            run_row("cr-absent", "done"),
            run_row("cr-retained", "done"),
            run_row("cr-ok-false", "failed"),
            run_row("cr-boom", "failed"),
        ]
        store = FakeStore(
            runs,
            release_results={
                "cr-already": {
                    "ok": True, "released": True, "already": True,
                    "retained": False, "state": "released", "reason": "cleanup",
                },
                "cr-ok-false": {
                    "ok": False, "released": False, "retained": True,
                    "state": "release_failed", "reason": "workspace_missing",
                },
            },
            branch_results={
                "cr-already": {
                    "ok": True, "deleted": False, "already": True,
                    "retained": False, "state": "absent",
                    "reason": "branch_missing",
                },
                "cr-absent": {
                    "ok": True, "deleted": False, "already": False,
                    "retained": False, "state": "absent", "reason": "",
                },
                "cr-retained": {
                    "ok": True, "deleted": False, "already": False,
                    "retained": True, "state": "retained",
                    "reason": "branch_not_merged",
                    "reasons": ["branch_not_merged"],
                },
            },
            branch_errors={"cr-boom": RuntimeError("branch exploded")})
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        # cr-already: alreadyReleased + absent branch; cr-absent: released +
        # absent; cr-retained: released + retained branch; cr-ok-false:
        # retained (no branch delete) + error; cr-boom: release ok, branch error
        self.assertEqual(summary["released"], 3)
        self.assertEqual(summary["alreadyReleased"], 1)
        self.assertEqual(summary["retained"], 1)
        self.assertEqual(summary["retainReasons"], {"workspace_missing": 1})
        self.assertEqual(summary["branchesDeleted"], 0)
        self.assertEqual(summary["branchesAbsent"], 2)
        self.assertEqual(summary["branchesRetained"], 1)
        self.assertEqual(summary["branchRetainReasons"],
                         {"branch_not_merged": 1})
        self.assertEqual(summary["errors"], 2)
        self.assertEqual(len(summary["errorSamples"]), 2)
        self.assertNotIn("cr-ok-false", store.branch_calls)
        self.assertEqual(store.branch_calls,
                         ["cr-already", "cr-absent", "cr-retained", "cr-boom"])

    def test_release_without_explicit_flags(self):
        # A plain {"ok": False} release result counts as an error, not a
        # release or retention.
        runs = [run_row("cr-1", "done")]
        store = FakeStore(runs, release_results={
            "cr-1": {"ok": False, "released": False, "retained": False,
                     "reason": "weird_failure"},
        })
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)
        self.assertEqual(summary["released"], 0)
        self.assertEqual(summary["retained"], 0)
        self.assertEqual(summary["errors"], 1)
        self.assertEqual(store.branch_calls, [])

    def test_error_samples_bounded_and_sanitized(self):
        runs = [run_row("cr-%d" % i, "done") for i in range(8)]
        store = FakeStore(
            runs,
            release_errors={
                "cr-%d" % i: RuntimeError(
                    "line1\n\x00\x07" + ("x" * 500))
                for i in range(8)
            })
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)
        self.assertEqual(summary["errors"], 8)
        self.assertEqual(len(summary["errorSamples"]), 5)
        for sample in summary["errorSamples"]:
            self.assertLessEqual(len(sample), 200)
            self.assertNotIn("\n", sample)
            self.assertNotIn("\x00", sample)
        self.assertEqual(summary["released"], 0)

    def test_list_runs_errors_propagate_and_non_list_rejected(self):
        with self.assertRaises(RuntimeError):
            code_cleanup.cleanup_worktrees(
                FakeStore(list_error=RuntimeError("store down")))

        class BadStore:
            def list_runs(self, workspace_id="", reconcile=True):
                return "not-a-list"

        with self.assertRaises(ValueError):
            code_cleanup.cleanup_worktrees(BadStore())

    def test_reason_fields_already_released_still_attempts_branch(self):
        runs = [run_row("cr-1", "done")]
        store = FakeStore(
            runs,
            release_results={
                "cr-1": {
                    "ok": True, "released": True, "already": True,
                    "retained": False, "state": "released", "reason": "cleanup",
                },
            },
            branch_results={
                "cr-1": {
                    "ok": True, "deleted": True, "already": False,
                    "retained": False, "state": "deleted", "reason": "",
                },
            })
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)
        self.assertEqual(summary["alreadyReleased"], 1)
        self.assertEqual(summary["released"], 0)
        self.assertEqual(summary["branchesDeleted"], 1)
        self.assertEqual(store.branch_calls, ["cr-1"])

    def test_delete_run_branch_passes_allow_merged_unpushed_true(self):
        runs = [run_row("cr-merged", "done"), run_row("cr-unmerged", "done")]
        store = FakeStore(
            runs,
            branch_results={
                "cr-unmerged": {
                    "ok": True, "deleted": False, "already": False,
                    "retained": True, "state": "retained",
                    "reason": "", "reasons": ["unmerged_commits"],
                },
            })
        summary = code_cleanup.cleanup_worktrees(
            store, now=NOW, released_by="tester")

        self.assertEqual(store.branch_call_args, [
            ("cr-merged", "tester", True),
            ("cr-unmerged", "tester", True),
        ])
        self.assertEqual(summary["branchesDeleted"], 1)
        self.assertEqual(summary["branchesRetained"], 1)
        self.assertEqual(summary["branchRetainReasons"],
                         {"unmerged_commits": 1})

    def test_retained_worktree_missing_attempts_branch_delete(self):
        runs = [
            run_row("cr-gone", "done"),
            run_row("cr-gone-single", "done"),
        ]
        store = FakeStore(
            runs,
            release_results={
                "cr-gone": {
                    "ok": True, "released": False, "already": False,
                    "retained": True, "state": "retained",
                    "reason": "worktree_missing",
                    "reasons": ["worktree_missing"],
                },
                "cr-gone-single": {
                    "ok": True, "released": False, "already": False,
                    "retained": True, "state": "retained",
                    "reason": "worktree_missing",
                },
            })
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["released"], 0)
        self.assertEqual(summary["alreadyReleased"], 2)
        self.assertEqual(summary["retained"], 0)
        self.assertEqual(summary["retainReasons"], {})
        self.assertEqual(summary["branchesDeleted"], 2)
        self.assertEqual(store.branch_calls,
                         ["cr-gone", "cr-gone-single"])
        self.assertEqual(store.branch_call_args, [
            ("cr-gone", "cleanup", True),
            ("cr-gone-single", "cleanup", True),
        ])
        self.assertNotIn("plan", summary)

    def test_retained_missing_with_other_reason_stays_retained(self):
        runs = [run_row("cr-combo", "done")]
        store = FakeStore(
            runs,
            release_results={
                "cr-combo": {
                    "ok": True, "released": False, "already": False,
                    "retained": True, "state": "retained",
                    "reason": "worktree_missing",
                    "reasons": ["worktree_missing", "workspace_error"],
                },
            })
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)
        self.assertEqual(summary["alreadyReleased"], 0)
        self.assertEqual(summary["retained"], 1)
        self.assertEqual(summary["retainReasons"], {"worktree_missing": 1})
        self.assertEqual(store.branch_calls, [])

    def test_workspace_filter_limits_scan_eligible_and_release(self):
        runs = []
        for run_id, workspace_id, status in (
                ("cr-a1", "ws-a", "done"),
                ("cr-a2", "ws-a", "failed"),
                ("cr-b1", "ws-b", "done"),
                ("cr-b2", "ws-b", "cancelled")):
            row = run_row(run_id, status)
            row["workspaceId"] = workspace_id
            runs.append(row)
        store = FakeStore(runs)
        summary = code_cleanup.cleanup_worktrees(
            store, now=NOW, workspace_id="ws-a")

        self.assertEqual(
            list(summary)[:4],
            ["ok", "dryRun", "keepDays", "workspaceId"])
        self.assertEqual(summary["workspaceId"], "ws-a")
        self.assertEqual(summary["scanned"], 2)
        self.assertEqual(summary["eligible"], 2)
        self.assertEqual(summary["byStatus"], {"done": 1, "failed": 1})
        self.assertEqual(summary["released"], 2)
        self.assertEqual(summary["branchesDeleted"], 2)
        self.assertEqual(store.release_calls, ["cr-a1", "cr-a2"])
        self.assertEqual(store.branch_calls, ["cr-a1", "cr-a2"])

    def test_workspace_filter_strips_run_workspace_and_skips_missing(self):
        runs = []
        for run_id, workspace_id in (
                ("cr-padded", " ws-a "),
                ("cr-other", "ws-b"),
                ("cr-missing", None)):
            row = run_row(run_id, "done")
            if workspace_id is not None:
                row["workspaceId"] = workspace_id
            runs.append(row)
        store = FakeStore(runs)
        summary = code_cleanup.cleanup_worktrees(
            store, now=NOW, workspace_id="ws-a")

        self.assertEqual(summary["workspaceId"], "ws-a")
        self.assertEqual(summary["scanned"], 1)
        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(store.release_calls, ["cr-padded"])
        self.assertEqual(store.branch_calls, ["cr-padded"])

    def test_dry_run_workspace_filter_limits_plan(self):
        run_a = run_row("cr-a-release", "done")
        run_a["workspaceId"] = "ws-a"
        run_b = run_row("cr-b-retain", "done")
        run_b["workspaceId"] = "ws-b"
        store = FakeInspectStore(
            [run_a, run_b],
            inspections={
                "cr-a-release": inspection(
                    branch={"exists": True, "merged": True,
                            "retainReasons": ["unpushed_commits"]}),
                "cr-b-retain": inspection(
                    reasons=["uncommitted_changes"],
                    branch={"exists": True, "merged": False,
                            "retainReasons": ["unmerged_commits"]}),
            })
        summary = code_cleanup.cleanup_worktrees(
            store, dry_run=True, now=NOW, workspace_id="ws-a")

        self.assertTrue(summary["dryRun"])
        self.assertEqual(summary["workspaceId"], "ws-a")
        self.assertEqual(summary["scanned"], 1)
        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(summary["byStatus"], {"done": 1})
        self.assertEqual([row["id"] for row in store.inspect_calls],
                         ["cr-a-release"])
        self.assertEqual(summary["plan"], {
            "inspected": 1,
            "unknown": 0,
            "releaseWorktrees": 1,
            "alreadyReleasedWorktrees": 0,
            "retainWorktrees": 0,
            "retainWorktreeReasons": {},
            "deleteBranches": 1,
            "retainBranches": 0,
            "retainBranchReasons": {},
            "absentBranches": 0,
            "reclaimableBytes": 0,
        })
        self.assertEqual(store.mutating_calls, [])

    def test_default_workspace_id_covers_all_and_reports_empty(self):
        runs = []
        for run_id, workspace_id in (
                ("cr-a", "ws-a"),
                ("cr-b", "ws-b"),
                ("cr-none", None)):
            row = run_row(run_id, "done")
            if workspace_id is not None:
                row["workspaceId"] = workspace_id
            runs.append(row)
        store = FakeStore(runs)
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["workspaceId"], "")
        self.assertEqual(summary["scanned"], 3)
        self.assertEqual(summary["eligible"], 3)
        self.assertEqual(store.release_calls, ["cr-a", "cr-b", "cr-none"])
        self.assertEqual(store.branch_calls, ["cr-a", "cr-b", "cr-none"])


class SimulateRunTest(unittest.TestCase):
    def simulate(self, payload, run=None, **kwargs):
        row = run if run is not None else run_row("cr-1", "done")
        store = FakeInspectStore(
            [row], inspections={row["id"]: payload}, **kwargs)
        return store, code_cleanup._simulate_run(store, row)

    def test_release_and_delete(self):
        store, result = self.simulate(inspection(
            branch={"exists": True, "merged": True, "retainReasons": []}))
        self.assertEqual(result, {
            "worktree": "release",
            "worktreeReasons": [],
            "branch": "delete",
            "branchReasons": [],
        })
        self.assertEqual(store.mutating_calls, [])

    def test_retained_worktree_reasons_skip_branch(self):
        _, result = self.simulate(inspection(
            exists=True, registered=True, reasons=["uncommitted_changes"],
            branch={"exists": True, "merged": False,
                    "retainReasons": ["unmerged_commits"]}))
        self.assertEqual(result, {
            "worktree": "retain",
            "worktreeReasons": ["uncommitted_changes"],
            "branch": "skip",
            "branchReasons": [],
        })

    def test_worktree_missing_can_delete_merged_branch(self):
        _, result = self.simulate(inspection(
            exists=False, registered=False, reasons=["worktree_missing"],
            branch={"exists": True, "merged": True,
                    "retainReasons": ["unpushed_commits"]}))
        self.assertEqual(result, {
            "worktree": "missing",
            "worktreeReasons": [],
            "branch": "delete",
            "branchReasons": [],
        })

    def test_worktree_missing_retains_unmerged_branch(self):
        _, result = self.simulate(inspection(
            exists=False, registered=False, reasons=["worktree_missing"],
            branch={"exists": True, "merged": False,
                    "retainReasons": ["unmerged_commits", "unpushed_commits"]}))
        self.assertEqual(result, {
            "worktree": "missing",
            "worktreeReasons": [],
            "branch": "retain",
            "branchReasons": ["unmerged_commits", "unpushed_commits"],
        })

    def test_merged_branch_ignores_only_unpushed_reason(self):
        _, result = self.simulate(inspection(
            branch={"exists": True, "merged": True,
                    "retainReasons": ["unpushed_commits"]}))
        self.assertEqual(result["branch"], "delete")
        self.assertEqual(result["branchReasons"], [])

    def test_unmerged_branch_retains_unmerged_and_unpushed(self):
        _, result = self.simulate(inspection(
            branch={"exists": True, "merged": False,
                    "retainReasons": ["unmerged_commits", "unpushed_commits"]}))
        self.assertEqual(result["worktree"], "release")
        self.assertEqual(result["branch"], "retain")
        self.assertEqual(
            result["branchReasons"],
            ["unmerged_commits", "unpushed_commits"])

    def test_merged_branch_keeps_other_retain_reasons(self):
        _, result = self.simulate(inspection(
            branch={"exists": True, "merged": True,
                    "retainReasons": ["unpushed_commits", "shared_worktree"]}))
        self.assertEqual(result["branch"], "retain")
        self.assertEqual(result["branchReasons"], ["shared_worktree"])

    def test_absent_branch_resource(self):
        _, result = self.simulate(inspection(
            branch={"exists": False, "merged": False,
                    "retainReasons": ["branch_missing"]}))
        self.assertEqual(result, {
            "worktree": "release",
            "worktreeReasons": [],
            "branch": "absent",
            "branchReasons": [],
        })

    def test_folder_project_retains_branch(self):
        _, result = self.simulate(inspection(project_mode="folder"))
        self.assertEqual(result["branch"], "retain")
        self.assertEqual(result["branchReasons"], ["folder_project"])

    def test_already_released_live_run(self):
        run = run_row("cr-1", "done")
        run["worktreeState"] = "released"
        run["worktreeReleasedAt"] = "2026-01-02T00:00:00Z"
        _, result = self.simulate(
            inspection(exists=False, registered=False, reasons=[],
                       branch={"exists": True, "merged": True,
                               "retainReasons": ["unpushed_commits"]}),
            run=run)
        self.assertEqual(result["worktree"], "already")
        self.assertEqual(result["worktreeReasons"], [])
        self.assertEqual(result["branch"], "delete")

    def test_inspect_exception_returns_none(self):
        run = run_row("cr-1", "done")
        store = FakeInspectStore(
            [run],
            inspect_errors={"cr-1": RuntimeError("inspect exploded")})
        self.assertIsNone(code_cleanup._simulate_run(store, run))

    def test_non_dict_inspection_returns_none(self):
        run = run_row("cr-1", "done")
        store = FakeInspectStore(
            [run], inspections={"cr-1": ["not", "a", "dict"]})
        self.assertIsNone(code_cleanup._simulate_run(store, run))

    def test_store_without_inspect_returns_none(self):
        run = run_row("cr-1", "done")
        store = FakeStore([run])
        self.assertIsNone(code_cleanup._simulate_run(store, run))

    def test_uses_live_run_not_list_runs_copy(self):
        live = run_row("cr-1", "done")
        store = FakeInspectStore(
            [live],
            inspections={"cr-1": inspection(
                branch={"exists": True, "merged": True,
                        "retainReasons": ["unpushed_commits"]})})
        rows = store.list_runs()
        self.assertIsNot(rows[0], store.live_runs["cr-1"])

        result = code_cleanup._simulate_run(store, rows[0])

        self.assertIs(store.inspect_calls[0], store.live_runs["cr-1"])
        # A copied row would have been flagged shared_worktree by the fake.
        self.assertEqual(result, {
            "worktree": "release",
            "worktreeReasons": [],
            "branch": "delete",
            "branchReasons": [],
        })

    def test_holds_store_lock_during_inspect(self):
        class TrackingLock:
            def __init__(self):
                self.held = False
                self.entered = 0
                self.exited = 0

            def __enter__(self):
                self.held = True
                self.entered += 1
                return self

            def __exit__(self, *exc):
                self.held = False
                self.exited += 1
                return False

        run = run_row("cr-1", "done")
        store = FakeInspectStore(
            [run], inspections={"cr-1": inspection()})
        lock = TrackingLock()
        store.lock = lock

        result = code_cleanup._simulate_run(store, run)

        self.assertEqual(result["worktree"], "release")
        self.assertEqual(lock.entered, 1)
        self.assertEqual(lock.exited, 1)
        self.assertEqual(store.lock_held_during_inspect, [True])


class DirectorySizeTest(unittest.TestCase):
    def test_sums_regular_files_without_following_symlinks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "tree"
            nested = root / "nested" / "deeper"
            nested.mkdir(parents=True)
            (root / "a.bin").write_bytes(b"a" * 10)
            (root / "nested" / "b.bin").write_bytes(b"b" * 25)
            (nested / "c.bin").write_bytes(b"c" * 5)
            outside = Path(tmp) / "outside.bin"
            outside.write_bytes(b"o" * 100)
            try:
                os.symlink(outside, root / "link.bin")
            except (OSError, NotImplementedError):
                self.skipTest("symlinks unavailable")
            self.assertEqual(
                code_cleanup._directory_size(str(root)), 40)

    def test_empty_non_string_and_missing_paths_return_zero(self):
        self.assertEqual(code_cleanup._directory_size(None), 0)
        self.assertEqual(code_cleanup._directory_size(""), 0)
        self.assertEqual(code_cleanup._directory_size(123), 0)
        self.assertEqual(
            code_cleanup._directory_size("/nonexistent/xyz"), 0)

    def test_stops_after_max_files_and_returns_lower_bound(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "many"
            root.mkdir()
            for index in range(10):
                (root / "f{}.bin".format(index)).write_bytes(b"x" * 5)
            self.assertEqual(code_cleanup._directory_size(str(root)), 50)
            self.assertEqual(
                code_cleanup._directory_size(str(root), max_files=3), 15)
            self.assertEqual(
                code_cleanup._directory_size(str(root), max_files=None), 50)
            self.assertEqual(
                code_cleanup._directory_size(str(root), max_files=0), 50)
            self.assertEqual(
                code_cleanup._directory_size(str(root), max_files=-1), 50)
            self.assertEqual(
                code_cleanup._directory_size(str(root), max_files=10), 50)
            self.assertEqual(
                code_cleanup._directory_size(str(root), max_files=11), 50)


class DryRunPlanTest(unittest.TestCase):
    def _store(self):
        already = run_row("cr-already", "done")
        already["worktreeState"] = "released"
        already["worktreeReleasedAt"] = "2026-01-02T00:00:00Z"
        runs = [
            run_row("cr-release", "done"),
            run_row("cr-dirty", "failed"),
            run_row("cr-missing-del", "done"),
            run_row("cr-missing-ret", "done"),
            run_row("cr-unmerged", "done"),
            run_row("cr-absent", "done"),
            already,
            run_row("cr-unknown", "done"),
        ]
        inspections = {
            "cr-release": inspection(
                branch={"exists": True, "merged": True,
                        "retainReasons": ["unpushed_commits"]}),
            "cr-dirty": inspection(
                reasons=["uncommitted_changes"],
                branch={"exists": True, "merged": False,
                        "retainReasons": ["unmerged_commits"]}),
            "cr-missing-del": inspection(
                exists=False, registered=False,
                reasons=["worktree_missing"],
                branch={"exists": True, "merged": True,
                        "retainReasons": ["unpushed_commits"]}),
            "cr-missing-ret": inspection(
                exists=False, registered=False,
                reasons=["worktree_missing"],
                branch={"exists": True, "merged": False,
                        "retainReasons": ["unmerged_commits"]}),
            "cr-unmerged": inspection(
                branch={"exists": True, "merged": False,
                        "retainReasons": ["unmerged_commits",
                                          "unpushed_commits"]}),
            "cr-absent": inspection(
                branch={"exists": False, "merged": False,
                        "retainReasons": ["branch_missing"]}),
            "cr-already": inspection(
                exists=False, registered=False, reasons=[],
                branch={"exists": True, "merged": True,
                        "retainReasons": ["unpushed_commits"]}),
        }
        return FakeInspectStore(
            runs, inspections=inspections,
            inspect_errors={"cr-unknown": RuntimeError("inspect failed")})

    def test_dry_run_returns_plan_and_is_read_only(self):
        store = self._store()
        before = {run_id: dict(row)
                  for run_id, row in store.live_runs.items()}
        summary = code_cleanup.cleanup_worktrees(
            store, dry_run=True, now=NOW)

        self.assertTrue(summary["dryRun"])
        self.assertEqual(summary["eligible"], 8)
        self.assertEqual(summary["released"], 0)
        self.assertEqual(summary["alreadyReleased"], 0)
        self.assertEqual(summary["retained"], 0)
        self.assertEqual(summary["retainReasons"], {})
        self.assertEqual(summary["branchesDeleted"], 0)
        self.assertEqual(summary["branchesRetained"], 0)
        self.assertEqual(summary["branchesAbsent"], 0)
        self.assertEqual(summary["branchRetainReasons"], {})
        self.assertEqual(summary["errors"], 0)
        self.assertEqual(summary["plan"], {
            "inspected": 7,
            "unknown": 1,
            "releaseWorktrees": 3,
            "alreadyReleasedWorktrees": 3,
            "retainWorktrees": 1,
            "retainWorktreeReasons": {"uncommitted_changes": 1},
            "deleteBranches": 3,
            "retainBranches": 2,
            "retainBranchReasons": {"unmerged_commits": 2},
            "absentBranches": 1,
            "reclaimableBytes": 0,
        })
        self.assertEqual(store.mutating_calls, [])
        self.assertEqual(store.live_runs, before)

    def test_dry_run_reclaimable_bytes_counts_only_released_worktrees(self):
        with tempfile.TemporaryDirectory() as tmp:
            release_dir = Path(tmp) / "release"
            retained_dir = Path(tmp) / "retained"
            (release_dir / "sub").mkdir(parents=True)
            retained_dir.mkdir()
            (release_dir / "a.bin").write_bytes(b"a" * 12)
            (release_dir / "sub" / "b.bin").write_bytes(b"b" * 30)
            (retained_dir / "c.bin").write_bytes(b"c" * 77)
            release_run = run_row("cr-release-real", "done")
            release_run["worktree"] = str(release_dir)
            retained_run = run_row("cr-retain-real", "done")
            retained_run["worktree"] = str(retained_dir)
            store = FakeInspectStore(
                [release_run, retained_run],
                inspections={
                    "cr-release-real": inspection(),
                    "cr-retain-real": inspection(
                        reasons=["uncommitted_changes"],
                        branch={"exists": True, "merged": False,
                                "retainReasons": ["unmerged_commits"]}),
                })
            summary = code_cleanup.cleanup_worktrees(
                store, dry_run=True, now=NOW)

        plan = summary["plan"]
        self.assertEqual(plan["releaseWorktrees"], 1)
        self.assertEqual(plan["retainWorktrees"], 1)
        self.assertEqual(plan["deleteBranches"], 1)
        self.assertEqual(plan["reclaimableBytes"], 42)

    def test_dry_run_all_unknown_omits_plan(self):
        run = run_row("cr-unknown", "done")
        store = FakeInspectStore(
            [run],
            inspect_errors={"cr-unknown": RuntimeError("inspect failed")})
        summary = code_cleanup.cleanup_worktrees(
            store, dry_run=True, now=NOW)
        self.assertEqual(summary["eligible"], 1)
        self.assertNotIn("plan", summary)
        self.assertNotIn("reclaimableBytes", summary)

    def test_real_run_never_includes_plan(self):
        store = FakeStore([run_row("cr-1", "done")])
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)
        self.assertFalse(summary["dryRun"])
        self.assertNotIn("plan", summary)
        self.assertNotIn("reclaimableBytes", summary)


class RealShapeFakeStore(FakeStore):
    """FakeStore exposing the real CodeWorkspaceStore's read-only branch probe."""

    def __init__(self, runs=None, refs_stdout="", repo="/tmp/ao-fake-repo",
                 **kwargs):
        super().__init__(runs, **kwargs)
        self.repo = Path(repo)
        self.refs_stdout = refs_stdout
        self.git_calls = []
        self.repo_calls = []

    def _workspace_repo_for_run(self, run):
        self.repo_calls.append(run.get("id"))
        return self.repo, ""

    def _git(self, cwd, *args, timeout=30):
        self.git_calls.append((str(cwd),) + tuple(args))
        return SimpleNamespace(returncode=0, stdout=self.refs_stdout)


class CleanupLocalWorkTest(unittest.TestCase):
    def test_existing_worktree_directory_remains_eligible(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = run_row("cr-dir", "done")
            run["worktree"] = tmp
            run["branchCleanupState"] = "deleted"
            store = FakeStore([run])
            summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(summary["alreadyClean"], 0)
        self.assertEqual(summary["released"], 1)
        self.assertEqual(summary["branchesDeleted"], 1)
        self.assertEqual(store.release_calls, ["cr-dir"])
        self.assertEqual(store.branch_calls, ["cr-dir"])

    def test_deleted_branch_without_worktree_is_already_clean(self):
        run = run_row("cr-gone", "done")
        run["branchCleanupState"] = "deleted"
        store = FakeStore([run])
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["eligible"], 0)
        self.assertEqual(summary["alreadyClean"], 1)
        self.assertEqual(summary["byStatus"], {})
        self.assertEqual(summary["released"], 0)
        self.assertEqual(summary["branchesDeleted"], 0)
        self.assertEqual(store.release_calls, [])
        self.assertEqual(store.branch_calls, [])
        self.assertEqual(summary["errors"], 0)

    def test_no_directory_and_no_branch_is_already_clean(self):
        run = run_row("cr-nobranch", "done")
        run["branch"] = ""
        store = FakeStore([run])
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)
        self.assertEqual(summary["eligible"], 0)
        self.assertEqual(summary["alreadyClean"], 1)
        self.assertEqual(store.release_calls, [])

        missing_branch = run_row("cr-missing-key", "failed")
        missing_branch.pop("branch")
        store2 = FakeStore([missing_branch])
        summary2 = code_cleanup.cleanup_worktrees(store2, now=NOW)
        self.assertEqual(summary2["eligible"], 0)
        self.assertEqual(summary2["alreadyClean"], 1)
        self.assertEqual(store2.release_calls, [])

    def test_dry_run_eligible_only_counts_runs_with_local_work(self):
        with tempfile.TemporaryDirectory() as tmp:
            has_dir = run_row("cr-dir", "done")
            has_dir["worktree"] = tmp
            has_dir["branchCleanupState"] = "deleted"
            branch_gone = run_row("cr-gone", "failed")
            branch_gone["branchCleanupState"] = "deleted"
            no_branch = run_row("cr-nobranch", "cancelled")
            no_branch["branch"] = ""
            active = run_row("cr-active", "running")
            store = FakeStore([has_dir, branch_gone, no_branch, active])

            summary = code_cleanup.cleanup_worktrees(
                store, dry_run=True, now=NOW)

        self.assertEqual(summary["scanned"], 4)
        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(summary["alreadyClean"], 2)
        self.assertEqual(summary["keptActive"], 1)
        self.assertEqual(summary["byStatus"], {"done": 1})
        self.assertEqual(store.calls, [("list_runs", "", True)])
        self.assertEqual(store.release_calls, [])
        self.assertEqual(store.branch_calls, [])

    def test_real_store_probe_branch_exists_is_eligible_and_probe_cached(self):
        refs = "main\nao/cr-x\n"
        runs = [
            run_row("cr-x", "done"),
            run_row("cr-y", "done"),
        ]
        runs[0]["branch"] = "ao/cr-x"
        runs[1]["branch"] = "ao/cr-y"
        runs[1]["branchCleanupState"] = "retained"
        store = RealShapeFakeStore(runs, refs_stdout=refs)
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(summary["alreadyClean"], 1)
        self.assertEqual(summary["byStatus"], {"done": 1})
        self.assertEqual(store.release_calls, ["cr-x"])
        self.assertEqual(store.branch_calls, ["cr-x"])
        # One for-each-ref probe for the whole sweep, cached per repo.
        self.assertEqual(len(store.git_calls), 1)
        call = store.git_calls[0]
        self.assertEqual(call[0], str(store.repo))
        self.assertIn("for-each-ref", call)
        self.assertIn("refs/heads/", call)
        # Every candidate run still resolves its repo.
        self.assertEqual(store.repo_calls, ["cr-x", "cr-y"])

    def test_real_store_probe_empty_refs_means_branch_absent(self):
        run = run_row("cr-x", "done")
        run["branch"] = "ao/cr-x"
        run["branchCleanupState"] = "retained"
        store = RealShapeFakeStore([run], refs_stdout="")
        summary = code_cleanup.cleanup_worktrees(store, now=NOW)

        self.assertEqual(summary["eligible"], 0)
        self.assertEqual(summary["alreadyClean"], 1)
        self.assertEqual(store.release_calls, [])
        self.assertEqual(store.branch_calls, [])
        self.assertEqual(len(store.git_calls), 1)
        self.assertIn("for-each-ref", store.git_calls[0])


class FakeBoardWorkspaces:
    def __init__(self, runs):
        self.runs = runs
        self.calls = []

    def list_runs(self, workspace_id="", reconcile=True):
        self.calls.append(("list_runs", workspace_id))
        return [dict(row) for row in self.runs]

    def release_run_worktree(self, run_id, reason="released",
                             released_by="", extra_retain_reasons=None):
        self.calls.append(("release_run_worktree", run_id, reason))
        return {"ok": True, "released": True, "already": False,
                "retained": False, "state": "released", "reason": reason}

    def delete_run_branch(self, run_id, released_by="",
                          allow_merged_unpushed=False):
        self.calls.append(
            ("delete_run_branch", run_id, allow_merged_unpushed))
        return {"ok": True, "deleted": True, "already": False,
                "retained": False, "state": "deleted", "reason": ""}


class WorktreeBoardCleanupTest(unittest.TestCase):
    def test_workspaces_unavailable_503(self):
        board = WorktreeBoard("/tmp", workspaces=None)
        with self.assertRaises(WorktreeBoardError) as ctx:
            board.cleanup_worktrees({"dryRun": True})
        self.assertEqual(ctx.exception.code, "workbench_unavailable")
        self.assertEqual(ctx.exception.status, 503)

    def test_bad_keep_days_rejected(self):
        board = WorktreeBoard("/tmp", workspaces=FakeBoardWorkspaces([]))
        for bad in (-1, 3651, 1.5, True, False, "abc", "", None,
                    [1], {"a": 1}, "3.5", "+3", "1e2"):
            with self.subTest(value=bad):
                with self.assertRaises(WorktreeBoardError) as ctx:
                    board.cleanup_worktrees({"keepDays": bad})
                self.assertEqual(ctx.exception.code, "bad_keep_days")
                self.assertEqual(ctx.exception.status, 400)

    def test_numeric_string_keep_days_accepted(self):
        board = WorktreeBoard("/tmp", workspaces=FakeBoardWorkspaces([]))
        summary = board.cleanup_worktrees({"keepDays": "3", "dryRun": True})
        self.assertEqual(summary["keepDays"], 3)
        self.assertTrue(summary["dryRun"])

    def test_valid_keep_days_passed_to_cleanup_and_summary_returned(self):
        now = time.time()
        runs = [
            run_row("cr-recent", "done",
                    ended_at=iso(now - 1 * 86400)),
            run_row("cr-old", "done",
                    ended_at=iso(now - 10 * 86400)),
        ]
        store = FakeBoardWorkspaces(runs)
        board = WorktreeBoard("/tmp", workspaces=store)
        summary = board.cleanup_worktrees({"keepDays": 3, "dryRun": True})
        self.assertEqual(summary["keepDays"], 3)
        self.assertTrue(summary["dryRun"])
        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(summary["keptRecent"], 1)
        self.assertEqual(summary["byStatus"], {"done": 1})
        self.assertEqual(store.calls, [("list_runs", "")])

        executed = board.cleanup_worktrees({"keepDays": 3})
        self.assertFalse(executed["dryRun"])
        self.assertEqual(executed["eligible"], 1)
        self.assertEqual(executed["released"], 1)
        self.assertEqual(executed["branchesDeleted"], 1)
        self.assertIn(("release_run_worktree", "cr-old", "cleanup"),
                      store.calls)
        self.assertIn(("delete_run_branch", "cr-old", True), store.calls)

    def test_dry_run_truthiness_and_defaults(self):
        store = FakeBoardWorkspaces([run_row("cr-1", "done")])
        board = WorktreeBoard("/tmp", workspaces=store)
        self.assertFalse(board.cleanup_worktrees()["dryRun"])
        self.assertTrue(board.cleanup_worktrees({"dryRun": 1})["dryRun"])
        self.assertEqual(board.cleanup_worktrees(None)["keepDays"], 0)
        self.assertFalse(board.cleanup_worktrees("bogus")["dryRun"])

    def test_store_failure_maps_to_cleanup_failed_500(self):
        class BrokenStore:
            def list_runs(self, workspace_id="", reconcile=True):
                raise RuntimeError("boom")

        board = WorktreeBoard("/tmp", workspaces=BrokenStore())
        with self.assertRaises(WorktreeBoardError) as ctx:
            board.cleanup_worktrees({})
        self.assertEqual(ctx.exception.code, "cleanup_failed")
        self.assertEqual(ctx.exception.status, 500)

    def test_workspace_id_passed_to_cleanup(self):
        store = FakeBoardWorkspaces([])
        board = WorktreeBoard("/tmp", workspaces=store)
        sentinel = {"ok": True, "workspaceId": "ws-a"}
        with mock.patch.object(
                code_cleanup, "cleanup_worktrees",
                return_value=sentinel) as cleanup:
            result = board.cleanup_worktrees(
                {"dryRun": True, "workspaceId": " ws-a "})
        self.assertIs(result, sentinel)
        cleanup.assert_called_once_with(
            store, dry_run=True, keep_days=0, workspace_id="ws-a")

    def test_workspace_id_defaults_to_empty_when_absent(self):
        store = FakeBoardWorkspaces([run_row("cr-1", "done")])
        board = WorktreeBoard("/tmp", workspaces=store)
        summary = board.cleanup_worktrees({"dryRun": True})
        self.assertEqual(summary["workspaceId"], "")
        self.assertEqual(summary["scanned"], 1)

    def test_workspace_id_limits_board_cleanup_to_workspace(self):
        runs = []
        for run_id, workspace_id in (
                ("cr-a1", "ws-a"), ("cr-a2", "ws-a"), ("cr-b1", "ws-b")):
            row = run_row(run_id, "done")
            row["workspaceId"] = workspace_id
            runs.append(row)
        store = FakeBoardWorkspaces(runs)
        board = WorktreeBoard("/tmp", workspaces=store)
        summary = board.cleanup_worktrees({"workspaceId": "ws-a"})

        self.assertEqual(summary["workspaceId"], "ws-a")
        self.assertEqual(summary["scanned"], 2)
        self.assertEqual(summary["eligible"], 2)
        self.assertEqual(summary["released"], 2)
        self.assertEqual(store.calls, [
            ("list_runs", ""),
            ("release_run_worktree", "cr-a1", "cleanup"),
            ("delete_run_branch", "cr-a1", True),
            ("release_run_worktree", "cr-a2", "cleanup"),
            ("delete_run_branch", "cr-a2", True),
        ])


class FakeBoard:
    def __init__(self, summary=None, error=None):
        self.summary = summary
        self.error = error
        self.bodies = []

    def cleanup_worktrees(self, body):
        self.bodies.append(body)
        if self.error is not None:
            raise self.error
        return dict(self.summary)


class FakeHandler:
    def __init__(self):
        self.response = None

    def send_json(self, payload, status=200):
        self.response = (payload, status)


def make_runtime(board):
    """Minimal ExtensionRuntime without spawning the external-agent server."""
    runtime = object.__new__(extension_runtime.ExtensionRuntime)
    runtime.worktree_board = board
    return runtime


class CleanupRouteTest(unittest.TestCase):
    def test_post_cleanup_returns_ok_and_summary(self):
        summary = {
            "dryRun": True, "keepDays": 0, "scanned": 2, "eligible": 1,
            "keptActive": 1, "keptRecent": 0, "byStatus": {"done": 1},
            "released": 0, "alreadyReleased": 0, "retained": 0,
            "retainReasons": {}, "branchesDeleted": 0,
            "branchesRetained": 0, "branchesAbsent": 0,
            "branchRetainReasons": {}, "errors": 0, "errorSamples": [],
        }
        board = FakeBoard(summary=summary)
        runtime = make_runtime(board)
        payload, status = runtime._dispatch_workbench(
            "POST", ["extensions", "workbench", "cleanup"], {},
            {"dryRun": True})
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["dryRun"])
        self.assertEqual(payload["eligible"], 1)
        self.assertEqual(board.bodies, [{"dryRun": True}])

    def test_post_cleanup_passes_workspace_id_to_board(self):
        summary = {
            "dryRun": True, "keepDays": 0, "workspaceId": "ws-a",
            "scanned": 1, "eligible": 1, "keptActive": 0, "keptRecent": 0,
            "byStatus": {"done": 1}, "released": 0, "alreadyReleased": 0,
            "retained": 0, "retainReasons": {}, "branchesDeleted": 0,
            "branchesRetained": 0, "branchesAbsent": 0,
            "branchRetainReasons": {}, "errors": 0, "errorSamples": [],
        }
        board = FakeBoard(summary=summary)
        runtime = make_runtime(board)
        payload, status = runtime._dispatch_workbench(
            "POST", ["extensions", "workbench", "cleanup"], {},
            {"dryRun": True, "workspaceId": "ws-a"})
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["workspaceId"], "ws-a")
        self.assertEqual(board.bodies,
                         [{"dryRun": True, "workspaceId": "ws-a"}])

    def test_get_cleanup_is_405(self):
        runtime = make_runtime(FakeBoard(summary={}))
        with self.assertRaises(extension_runtime._extensions.ExtensionError) as ctx:
            runtime._dispatch_workbench(
                "GET", ["extensions", "workbench", "cleanup"], {}, {})
        self.assertEqual(ctx.exception.code, "method_not_allowed")
        self.assertEqual(ctx.exception.status, 405)

    def test_unknown_action_is_404(self):
        runtime = make_runtime(FakeBoard(summary={}))
        with self.assertRaises(extension_runtime._extensions.ExtensionError) as ctx:
            runtime._dispatch_workbench(
                "POST", ["extensions", "workbench", "cleanup-unknown"], {}, {})
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertEqual(ctx.exception.status, 404)

    def test_missing_board_is_503(self):
        runtime = make_runtime(None)
        with self.assertRaises(extension_runtime._extensions.ExtensionError) as ctx:
            runtime._dispatch_workbench(
                "POST", ["extensions", "workbench", "cleanup"], {}, {})
        self.assertEqual(ctx.exception.code, "workbench_unavailable")
        self.assertEqual(ctx.exception.status, 503)

    def test_handle_maps_board_error_and_success(self):
        board = FakeBoard(summary={"dryRun": True, "eligible": 0})
        runtime = make_runtime(board)
        handler = FakeHandler()
        runtime.handle(
            handler, "POST", "/extensions/workbench/cleanup", {},
            {"dryRun": True}, redact=lambda value, _s: value)
        self.assertEqual(handler.response[1], 200)
        self.assertTrue(handler.response[0]["ok"])
        self.assertTrue(handler.response[0]["dryRun"])

        board.error = worktree_board.WorktreeBoardError(
            "keepDays 必须是 0-3650 的整数", "bad_keep_days", 400)
        handler = FakeHandler()
        runtime.handle(
            handler, "POST", "/extensions/workbench/cleanup", {},
            {"keepDays": -1}, redact=lambda value, _s: value)
        self.assertEqual(handler.response[1], 400)
        self.assertEqual(handler.response[0]["code"], "bad_keep_days")

    def test_handles_cover_cleanup_path(self):
        runtime = make_runtime(FakeBoard(summary={}))
        self.assertTrue(runtime.handles(
            "POST", "/extensions/workbench/cleanup"))

    def test_real_board_through_dispatch(self):
        store = FakeBoardWorkspaces([run_row("cr-old", "done")])
        board = WorktreeBoard("/tmp", workspaces=store)
        runtime = make_runtime(board)
        payload, status = runtime._dispatch_workbench(
            "POST", ["extensions", "workbench", "cleanup"], {},
            {"dryRun": True})
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["dryRun"])
        self.assertEqual(payload["eligible"], 1)
        self.assertEqual(store.calls, [("list_runs", "")])


class RealStoreCleanupIntegrationTest(unittest.TestCase):
    """Real git repo + CodeWorkspaceStore: deleted worktree directory."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-cleanup-missing-"))
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("checkout", "-qb", "main")
        self.git("config", "user.name", "Code Test")
        self.git("config", "user.email", "code@example.test")
        (self.repo / "README.md").write_text("base\n", encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-qm", "base")
        self.runner = self.tmp / "fake-runner.py"
        self.runner.write_text(
            "import sys\nsys.exit(0)\n", encoding="utf-8")
        self.store = code_workspace.CodeWorkspaceStore(
            self.tmp / "state", runner_path=self.runner)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def git(self, *args, cwd=None, check=True):
        result = subprocess.run(
            ["git", "-C", str(cwd or self.repo), *args],
            capture_output=True, text=True, timeout=20)
        if check and result.returncode != 0:
            self.fail(result.stderr or result.stdout)
        return result

    def start_terminal_run(self):
        workspace = self.store.add_workspace(str(self.repo), "Test Repo")
        run = self.store.start_run(workspace["id"], {
            "prompt": "missing worktree cleanup",
            "agentCmd": "true",
            "permission": "review",
        })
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

    def test_deleted_worktree_directory_planned_missing_and_cleaned(self):
        run = self.start_terminal_run()
        self.assertIn(run["status"], code_cleanup.TERMINAL_RUN_STATUSES)
        worktree = Path(run["worktree"])
        self.assertTrue(worktree.is_dir())
        self.assertTrue(self.branch_exists(run["branch"]))

        shutil.rmtree(worktree)
        # Git keeps listing a deleted worktree directory until pruned; prune
        # so the run matches a worktree that is missing and unregistered.
        self.git("worktree", "prune")
        self.assertFalse(worktree.exists())

        dry = code_cleanup.cleanup_worktrees(
            self.store, dry_run=True, now=time.time())
        self.assertEqual(dry["eligible"], 1)
        self.assertEqual(dry["released"], 0)
        self.assertEqual(dry["plan"]["inspected"], 1)
        self.assertEqual(dry["plan"]["unknown"], 0)
        self.assertEqual(dry["plan"]["alreadyReleasedWorktrees"], 1)
        self.assertEqual(dry["plan"]["retainWorktrees"], 0)
        self.assertEqual(dry["plan"]["deleteBranches"], 1)
        self.assertEqual(dry["plan"]["retainBranches"], 0)
        self.assertEqual(dry["plan"]["absentBranches"], 0)
        self.assertEqual(dry["plan"]["reclaimableBytes"], 0)
        # Dry run is read-only: run state and branch stay untouched.
        stored = self.store.get_run(run["id"])
        self.assertFalse(stored.get("worktreeReleasedAt"))
        self.assertTrue(self.branch_exists(run["branch"]))

        summary = code_cleanup.cleanup_worktrees(
            self.store, now=time.time())
        self.assertNotIn("plan", summary)
        self.assertNotIn("reclaimableBytes", summary)
        self.assertEqual(summary["eligible"], 1)
        self.assertEqual(summary["alreadyReleased"], 1)
        self.assertEqual(summary["released"], 0)
        self.assertEqual(summary["retained"], 0)
        self.assertEqual(summary["retainReasons"], {})
        self.assertEqual(summary["branchesDeleted"], 1)
        self.assertEqual(summary["branchesRetained"], 0)
        self.assertEqual(summary["errors"], 0)
        self.assertFalse(self.branch_exists(run["branch"]))
        stored = self.store.get_run(run["id"])
        self.assertEqual(stored["branchCleanupState"], "deleted")


if __name__ == "__main__":
    unittest.main()
