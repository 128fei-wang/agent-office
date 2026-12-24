#!/usr/bin/env python3
"""Unit tests for T2130-1 bulk worktree/branch cleanup backend."""
from __future__ import annotations

import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

try:
    from . import _bootstrap  # noqa: F401
except ImportError:
    import _bootstrap  # noqa: F401

import code_cleanup  # noqa: E402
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


if __name__ == "__main__":
    unittest.main()
