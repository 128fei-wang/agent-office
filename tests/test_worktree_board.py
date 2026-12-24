#!/usr/bin/env python3
"""Unit tests for the v1.94 worktree board aggregation and race backend."""
import json
import re
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:
    from . import _bootstrap  # noqa: F401
except ImportError:
    import _bootstrap  # noqa: F401

import orchestration  # noqa: E402
import worktree_board  # noqa: E402
from worktree_board import (  # noqa: E402
    WorktreeBoard,
    WorktreeBoardError,
    derive_status,
)


CARD_KEYS = {
    "id", "codeRunId", "runId", "dispatchId", "taskId", "workspaceId",
    "workspaceName", "title", "branch", "worktree", "agentName", "agentKind",
    "model", "status", "statusReason", "prUrl", "pr", "commentsCount",
    "sessionId", "createdAt", "updatedAt", "endedAt",
}
ITEM_KEYS = {
    "agentKind", "agentName", "status", "taskId", "dispatchId",
    "codeRunId", "error",
}


def make_code_run(run_id="cr-1", **overrides):
    base = {
        "id": run_id,
        "workspaceId": "ws-1",
        "projectMode": "git",
        "branch": "ao/" + run_id,
        "worktree": "/tmp/wt/" + run_id,
        "status": "running",
        "prompt": "Prompt for " + run_id,
        "agentCmd": "",
        "model": "",
        "createdAt": "2026-12-20T10:00:00Z",
        "updatedAt": "2026-12-20T10:00:00Z",
        "endedAt": "",
        "prUrl": "",
        "reviewComments": [],
    }
    base.update(overrides)
    return base


def make_watch(watch_id="pw-1", run_id="run-1", code_run_id="cr-1", **overrides):
    base = {
        "id": watch_id,
        "runId": run_id,
        "codeRunId": code_run_id,
        "prUrl": "https://github.com/o/r/pull/1",
        "branch": "ao/cr-1",
        "createdAt": "2026-12-20T10:05:00Z",
        "updatedAt": "2026-12-20T10:06:00Z",
        "lastStatus": {
            "state": "OPEN",
            "mergeable": "MERGEABLE",
            "reviewDecision": "APPROVED",
            "checks": {
                "total": 3, "passing": 2, "failing": 1,
                "pending": 0, "skipped": 0,
            },
            "failingChecks": [
                {"name": "unit", "status": "COMPLETED",
                 "conclusion": "FAILURE"},
            ],
            "commentsCount": 0,
        },
    }
    base.update(overrides)
    return base


class FakeWorkspaces:
    def __init__(self, workspaces=None, runs=None):
        self.workspaces = list(workspaces or [])
        self.runs = list(runs or [])
        self.calls = []

    def list_workspaces(self):
        return [dict(row) for row in self.workspaces]

    def list_runs(self, workspace_id=""):
        self.calls.append(("list_runs", workspace_id))
        rows = [
            dict(row) for row in self.runs
            if not workspace_id or row.get("workspaceId") == workspace_id
        ]
        rows.sort(key=lambda row: row.get("createdAt") or "", reverse=True)
        return rows

    def get_workspace(self, workspace_id):
        self.calls.append(("get_workspace", workspace_id))
        for row in self.workspaces:
            if row.get("id") == workspace_id:
                return dict(row)
        return None


class FakeOrchStore:
    """Public-shaped orchestration surface used by list_cards tests."""

    def __init__(self, runs=None, tasks=None, dispatches=None, gates=None):
        self.runs = [dict(row) for row in (runs or [])]
        self.tasks = [dict(row) for row in (tasks or [])]
        self.dispatches = [dict(row) for row in (dispatches or [])]
        self.gates = [dict(row) for row in (gates or [])]
        self.gate_calls = []

    def list_runs(self):
        return [dict(row) for row in self.runs]

    def tasks_for_run(self, run_id):
        out = []
        for task in self.tasks:
            if task.get("runId") != run_id:
                continue
            row = dict(task)
            row["dispatches"] = [
                dict(dispatch) for dispatch in self.dispatches
                if dispatch.get("taskId") == task.get("id")
            ]
            out.append(row)
        return out

    def list_gates(self, run_id):
        self.gate_calls.append(run_id)
        return [
            dict(gate) for gate in self.gates
            if gate.get("runId") == run_id
        ]


class FakePrWatches:
    def __init__(self, watches=None):
        self.watches = list(watches or [])

    def list_watches(self):
        return [dict(row) for row in self.watches]


def make_agent_entry(agent_id, name=None, command=None, **overrides):
    base = {
        "id": agent_id,
        "name": name or agent_id.capitalize(),
        "found": True,
        "available": True,
        "versionOk": True,
        "version": "1.0.0",
        "path": "/usr/local/bin/" + agent_id,
        "command": (command if command is not None
                    else "/usr/local/bin/%s --flag" % agent_id),
    }
    base.update(overrides)
    return base


class FakeLocalAgents:
    def __init__(self, entries=None, states=None):
        self.entries = entries if entries is not None else [
            make_agent_entry(
                "claude", "Claude Code", "/usr/local/bin/claude -p x"),
            make_agent_entry(
                "codex", "Codex CLI", "/usr/local/bin/codex exec x"),
        ]
        self.states = dict(states or {})

    def detect(self):
        return [dict(row) for row in self.entries]

    def readiness(self, entry, force=False, provider_ready=False):
        agent_id = entry.get("id")
        state = self.states.get(agent_id, "ready")
        return {
            "state": state,
            "available": state == "ready",
            "reason": ("原因-" + agent_id) if state != "ready" else "",
        }


class FakeAgentChatModule:
    def __init__(self, ready=None):
        self.ready = set(ready or [])
        self.calls = []

    def _agent_provider_ready(self, agent_kind):
        self.calls.append(agent_kind)
        return agent_kind in self.ready


class DeriveStatusTest(unittest.TestCase):
    def test_gate_open_wins_over_everything(self):
        result = derive_status(
            run={"status": "failed"},
            dispatch={"status": "running", "taskStatus": "done"},
            pr_watch={"lastStatus": {"state": "MERGED"}},
            gate_open=True,
        )
        self.assertEqual(result, {"status": "blocked", "reason": "gate_open"})

    def test_dispatch_status_branches(self):
        cases = [
            ("queued", "idle", "queued"),
            ("starting", "working", "starting"),
            ("running", "working", "running"),
            ("idle", "blocked", "idle"),
            ("waiting", "blocked", "waiting"),
            ("waiting_input", "blocked", "waiting_input"),
            ("waiting_approval", "blocked", "waiting_approval"),
            ("failed", "failed", "dispatch_failed"),
            ("stopped", "idle", "stopped"),
            ("superseded", "idle", "superseded"),
            ("something_else", "idle", "unknown"),
        ]
        for status, expected_status, expected_reason in cases:
            with self.subTest(status=status):
                result = derive_status(
                    run={"status": "done"},
                    dispatch={"status": status, "taskStatus": "done"},
                    pr_watch={"lastStatus": {"state": "MERGED"}},
                )
                self.assertEqual(
                    result,
                    {"status": expected_status, "reason": expected_reason})

    def test_completed_with_task_done_is_accepted_first(self):
        result = derive_status(
            dispatch={"status": "completed", "taskStatus": "done"},
            pr_watch={"lastStatus": {
                "checks": {"failing": 2},
                "mergeable": "CONFLICTING",
                "reviewDecision": "CHANGES_REQUESTED",
                "state": "MERGED",
            }},
        )
        self.assertEqual(result, {"status": "done", "reason": "accepted"})

    def test_completed_pr_status_order(self):
        base_watch = {
            "lastStatus": {
                "state": "OPEN",
                "mergeable": "MERGEABLE",
                "reviewDecision": "REVIEW_REQUIRED",
                "checks": {"failing": 0},
            },
        }
        cases = [
            ("check_failing_wins", {
                "checks": {"failing": 1},
                "mergeable": "CONFLICTING",
                "reviewDecision": "CHANGES_REQUESTED",
                "state": "MERGED",
            }, "blocked", "pr_checks_failing"),
            ("conflict_wins_over_review_and_merge", {
                "checks": {"failing": 0},
                "mergeable": "CONFLICTING",
                "reviewDecision": "CHANGES_REQUESTED",
                "state": "MERGED",
            }, "blocked", "pr_conflict"),
            ("changes_requested_wins_over_merge", {
                "checks": {"failing": 0},
                "mergeable": "MERGEABLE",
                "reviewDecision": "CHANGES_REQUESTED",
                "state": "MERGED",
            }, "blocked", "pr_changes_requested"),
            ("merged", {
                "checks": {"failing": 0},
                "mergeable": "MERGEABLE",
                "reviewDecision": "APPROVED",
                "state": "MERGED",
            }, "done", "pr_merged"),
            ("awaiting", {
                "checks": {"failing": 0},
                "mergeable": "MERGEABLE",
                "reviewDecision": "APPROVED",
                "state": "OPEN",
            }, "review", "awaiting_acceptance"),
        ]
        for name, last_status, expected_status, expected_reason in cases:
            with self.subTest(name=name):
                result = derive_status(
                    dispatch={"status": "completed", "taskStatus": "review"},
                    pr_watch={"lastStatus": last_status},
                )
                self.assertEqual(
                    result,
                    {"status": expected_status, "reason": expected_reason})
        self.assertEqual(
            derive_status(dispatch={"status": "completed"}),
            {"status": "review", "reason": "awaiting_acceptance"})
        self.assertEqual(
            derive_status(
                dispatch={"status": "completed"}, pr_watch=base_watch),
            {"status": "review", "reason": "awaiting_acceptance"})
        self.assertEqual(
            derive_status(
                dispatch={"status": "completed"},
                pr_watch={"lastStatus": {"state": "CLOSED"}}),
            {"status": "review", "reason": "awaiting_acceptance"})

    def test_run_without_dispatch_branches(self):
        cases = [
            ("starting", "working", "starting"),
            ("running", "working", "running"),
            ("queued", "working", "queued"),
            ("waiting_approval", "review", "awaiting_acceptance"),
            ("done", "done", "done"),
            ("committed", "done", "committed"),
            ("failed", "failed", "run_failed"),
            ("stopped", "idle", "stopped"),
            ("mystery", "idle", "unknown"),
            ("", "idle", "unknown"),
        ]
        for status, expected_status, expected_reason in cases:
            with self.subTest(status=status):
                result = derive_status(
                    run={"status": status},
                    pr_watch={"lastStatus": {"state": "MERGED"}},
                )
                self.assertEqual(
                    result,
                    {"status": expected_status, "reason": expected_reason})

    def test_empty_inputs_are_idle_unknown(self):
        expected = {"status": "idle", "reason": "unknown"}
        self.assertEqual(derive_status(), expected)
        self.assertEqual(derive_status(run={}, dispatch={}), expected)
        self.assertEqual(derive_status(gate_open=False), expected)


class ListCardsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-wt-board-test-"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_aggregates_dispatch_and_pr_into_card(self):
        workspaces = FakeWorkspaces(
            workspaces=[
                {"id": "ws-1", "name": "Repo One"},
                {"id": "ws-2", "name": "Repo Two"},
            ],
            runs=[make_code_run(
                "cr-1",
                workspaceId="ws-1",
                branch="ao/cr-1",
                worktree="/tmp/wt/cr-1",
                model="claude-sonnet",
                createdAt="2026-12-20T10:00:00Z",
                updatedAt="2026-12-20T10:02:00Z",
                endedAt="2026-12-20T10:04:00Z",
                reviewComments=[{"id": "c1"}, {"id": "c2"}],
            )],
        )
        orch = FakeOrchStore(
            runs=[{
                "id": "run-1",
                "objective": "Run objective",
                "workspaceId": "ws-1",
                "mainSessionId": "ags-1",
                "agentName": "Run Agent",
                "model": "run-model",
                "updatedAt": "2026-12-20T10:03:00Z",
            }],
            tasks=[{
                "id": "otask-1",
                "runId": "run-1",
                "title": "Task Title",
                "status": "review",
                "gateOpen": False,
            }],
            dispatches=[{
                "id": "disp-1",
                "runId": "run-1",
                "taskId": "otask-1",
                "codeRunId": "cr-1",
                "status": "completed",
                "agentName": "Claude Code",
                "agentCmd": "/usr/local/bin/claude -p x",
                "model": "dispatch-model",
                "createdAt": "2026-12-20T10:01:00Z",
                "updatedAt": "2026-12-20T10:07:00Z",
            }],
        )
        watches = FakePrWatches([make_watch(
            "pw-1", "run-1", "cr-1",
            prUrl="https://github.com/o/r/pull/7",
            updatedAt="2026-12-20T10:06:00Z",
            lastStatus={
                "state": "OPEN",
                "mergeable": "MERGEABLE",
                "reviewDecision": "REVIEW_REQUIRED",
                "checks": {
                    "total": 3, "passing": 2, "failing": 0,
                    "pending": 1, "skipped": 0,
                },
                "failingChecks": [],
                "commentsCount": 4,
            },
        )])
        board = WorktreeBoard(
            self.tmp, orchestration=orch, workspaces=workspaces,
            pr_watches=lambda: watches,
        )
        result = board.list_cards()
        self.assertEqual(result["count"], 1)
        self.assertEqual(len(result["cards"]), 1)
        self.assertRegex(
            result["generatedAt"],
            r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        card = result["cards"][0]
        self.assertEqual(set(card.keys()), CARD_KEYS)
        self.assertEqual(card["id"], "cr-1")
        self.assertEqual(card["codeRunId"], "cr-1")
        self.assertEqual(card["runId"], "run-1")
        self.assertEqual(card["dispatchId"], "disp-1")
        self.assertEqual(card["taskId"], "otask-1")
        self.assertEqual(card["workspaceId"], "ws-1")
        self.assertEqual(card["workspaceName"], "Repo One")
        self.assertEqual(card["title"], "Task Title")
        self.assertEqual(card["branch"], "ao/cr-1")
        self.assertEqual(card["worktree"], "/tmp/wt/cr-1")
        self.assertEqual(card["agentName"], "Claude Code")
        self.assertEqual(card["agentKind"], "claude")
        self.assertEqual(card["model"], "dispatch-model")
        self.assertEqual(card["status"], "review")
        self.assertEqual(card["statusReason"], "awaiting_acceptance")
        self.assertEqual(card["prUrl"], "https://github.com/o/r/pull/7")
        self.assertEqual(card["pr"], {
            "url": "https://github.com/o/r/pull/7",
            "state": "OPEN",
            "mergeable": "MERGEABLE",
            "reviewDecision": "REVIEW_REQUIRED",
            "checks": {
                "total": 3, "passing": 2, "failing": 0,
                "pending": 1, "skipped": 0,
            },
            "failingChecks": [],
            "watchId": "pw-1",
            "updatedAt": "2026-12-20T10:06:00Z",
        })
        self.assertEqual(card["commentsCount"], 4)
        self.assertEqual(card["sessionId"], "ags-1")
        self.assertEqual(card["createdAt"], "2026-12-20T10:00:00Z")
        self.assertEqual(card["endedAt"], "2026-12-20T10:04:00Z")
        self.assertEqual(card["updatedAt"], "2026-12-20T10:07:00Z")

    def test_pr_watch_precedence_and_comments_fallback(self):
        workspaces = FakeWorkspaces(
            workspaces=[{"id": "ws-1", "name": "Repo One"}],
            runs=[
                make_code_run(
                    "cr-1", reviewComments=[
                        {"id": "c1"}, {"id": "c2"}, {"id": "c3"}],
                    updatedAt="2026-12-20T11:00:00Z"),
                make_code_run(
                    "cr-2", updatedAt="2026-12-20T11:10:00Z"),
                make_code_run(
                    "cr-3", status="running", prUrl="https://x/pull/code",
                    reviewComments=[{"id": "a"}],
                    updatedAt="2026-12-20T11:20:00Z"),
                make_code_run(
                    "cr-4", status="failed",
                    reviewComments=[{"id": "b"}, {"id": "c"}],
                    updatedAt="2026-12-20T11:30:00Z"),
            ],
        )
        orch = FakeOrchStore(
            runs=[
                {"id": "run-1", "updatedAt": "2026-12-20T09:00:00Z"},
                {"id": "run-2", "updatedAt": "2026-12-20T09:00:00Z"},
            ],
            tasks=[
                {"id": "t-1", "runId": "run-1", "title": "T1",
                 "status": "review"},
                {"id": "t-2", "runId": "run-2", "title": "T2",
                 "status": "review"},
            ],
            dispatches=[
                {"id": "d-1", "taskId": "t-1", "codeRunId": "cr-1",
                 "status": "completed", "createdAt": "2026-12-20T11:01:00Z"},
                {"id": "d-2", "taskId": "t-2", "codeRunId": "cr-2",
                 "status": "completed", "createdAt": "2026-12-20T11:11:00Z"},
            ],
        )
        watches = FakePrWatches([
            make_watch(
                "w-run", "run-1", "",
                prUrl="https://x/pull/run",
                createdAt="2026-12-20T11:03:00Z",
                lastStatus={"commentsCount": 9}),
            make_watch(
                "w-code-old", "run-1", "cr-1",
                prUrl="https://x/pull/old",
                createdAt="2026-12-20T11:01:00Z",
                lastStatus={"commentsCount": 2}),
            make_watch(
                "w-code-new", "run-1", "cr-1",
                prUrl="https://x/pull/new",
                createdAt="2026-12-20T11:02:00Z",
                lastStatus={
                    "state": "OPEN", "mergeable": "MERGEABLE",
                    "reviewDecision": "APPROVED",
                    "checks": {"total": 1, "passing": 1, "failing": 0,
                               "pending": 0},
                    "failingChecks": [], "commentsCount": 0,
                }),
            make_watch(
                "w-run-2", "run-2", "",
                prUrl="https://x/pull/run2",
                createdAt="2026-12-20T11:12:00Z",
                lastStatus={"commentsCount": 1}),
            make_watch(
                "w-cr-3", "", "cr-3",
                prUrl="https://x/pull/watch3",
                createdAt="2026-12-20T11:21:00Z",
                lastStatus={"commentsCount": 0}),
            {
                "id": "w-cr-4", "runId": "", "codeRunId": "cr-4",
                "prUrl": "https://x/pull/watch4", "createdAt":
                "2026-12-20T11:31:00Z", "updatedAt": "2026-12-20T11:32:00Z",
            },
        ])
        board = WorktreeBoard(
            self.tmp, orchestration=orch, workspaces=workspaces,
            pr_watches=watches,
        )
        cards = {card["codeRunId"]: card
                 for card in board.list_cards()["cards"]}

        first = cards["cr-1"]
        self.assertEqual(first["prUrl"], "https://x/pull/new")
        self.assertEqual(first["pr"]["watchId"], "w-code-new")
        self.assertEqual(first["pr"]["url"], "https://x/pull/new")
        self.assertEqual(first["commentsCount"], 3)

        second = cards["cr-2"]
        self.assertEqual(second["prUrl"], "https://x/pull/run2")
        self.assertEqual(second["pr"]["watchId"], "w-run-2")
        self.assertEqual(second["commentsCount"], 1)

        third = cards["cr-3"]
        self.assertEqual(third["prUrl"], "https://x/pull/code")
        self.assertEqual(third["pr"]["url"], "https://x/pull/watch3")
        self.assertEqual(third["pr"]["watchId"], "w-cr-3")
        self.assertEqual(third["commentsCount"], 1)
        self.assertEqual(third["status"], "working")
        self.assertEqual(third["statusReason"], "running")

        fourth = cards["cr-4"]
        self.assertEqual(fourth["prUrl"], "https://x/pull/watch4")
        self.assertEqual(fourth["pr"]["watchId"], "w-cr-4")
        self.assertEqual(fourth["pr"]["url"], "https://x/pull/watch4")
        self.assertEqual(fourth["pr"]["state"], "")
        self.assertEqual(fourth["pr"]["mergeable"], "")
        self.assertEqual(fourth["pr"]["reviewDecision"], "")
        self.assertEqual(fourth["pr"]["checks"], {
            "total": 0, "passing": 0, "failing": 0, "pending": 0,
        })
        self.assertEqual(fourth["pr"]["failingChecks"], [])
        self.assertEqual(fourth["pr"]["updatedAt"], "2026-12-20T11:32:00Z")
        self.assertEqual(fourth["commentsCount"], 2)
        self.assertEqual(fourth["status"], "failed")
        self.assertEqual(fourth["statusReason"], "run_failed")

    def test_gate_open_variants(self):
        code_ids = ["cr-g1", "cr-g2", "cr-g3", "cr-g4", "cr-g5"]
        workspaces = FakeWorkspaces(
            workspaces=[{"id": "ws-1", "name": "Repo One"}],
            runs=[make_code_run(cid) for cid in code_ids],
        )
        tasks = []
        dispatches = []
        for index, cid in enumerate(code_ids, start=1):
            tasks.append({
                "id": "t-g%d" % index,
                "runId": "run-g",
                "title": "Task %d" % index,
                "status": "dispatched",
                "gateOpen": index == 5,
            })
            dispatches.append({
                "id": "d-g%d" % index,
                "taskId": "t-g%d" % index,
                "codeRunId": cid,
                "status": "running",
                "createdAt": "2026-12-20T10:0%d:00Z" % index,
            })
        orch = FakeOrchStore(
            runs=[{"id": "run-g", "updatedAt": "2026-12-20T09:00:00Z"}],
            tasks=tasks,
            dispatches=dispatches,
            gates=[
                {"id": "g1", "runId": "run-g", "taskId": "t-g1",
                 "dispatchId": "d-g1", "status": "open"},
                {"id": "g2", "runId": "run-g", "taskId": "t-g2",
                 "dispatchId": "", "status": "open"},
                {"id": "g3", "runId": "run-g", "taskId": "t-g3",
                 "dispatchId": "d-other", "status": "open"},
                {"id": "g4", "runId": "run-g", "taskId": "t-g4",
                 "dispatchId": "d-g4", "status": "resolved"},
            ],
        )
        board = WorktreeBoard(
            self.tmp, orchestration=orch, workspaces=workspaces)
        cards = {card["codeRunId"]: card
                 for card in board.list_cards()["cards"]}
        self.assertEqual(
            (cards["cr-g1"]["status"], cards["cr-g1"]["statusReason"]),
            ("blocked", "gate_open"))
        self.assertEqual(
            (cards["cr-g2"]["status"], cards["cr-g2"]["statusReason"]),
            ("blocked", "gate_open"))
        self.assertEqual(
            (cards["cr-g3"]["status"], cards["cr-g3"]["statusReason"]),
            ("working", "running"))
        self.assertEqual(
            (cards["cr-g4"]["status"], cards["cr-g4"]["statusReason"]),
            ("working", "running"))
        self.assertEqual(
            (cards["cr-g5"]["status"], cards["cr-g5"]["statusReason"]),
            ("blocked", "gate_open"))

    def test_removed_and_archived_records_are_skipped(self):
        code_ids = [
            "cr-rm-run", "cr-rm-run-arch", "cr-rm-task", "cr-rm-task-arch",
            "cr-rm-disp", "cr-rm-disp-arch",
        ]
        workspaces = FakeWorkspaces(
            workspaces=[{"id": "ws-1", "name": "Repo One"}],
            runs=[make_code_run(cid) for cid in code_ids],
        )
        orch = FakeOrchStore(
            runs=[
                {"id": "run-removed", "removed": True},
                {"id": "run-archived", "archived": True},
                {"id": "run-live", "updatedAt": "2026-12-20T09:00:00Z"},
            ],
            tasks=[
                {"id": "t-rm-run", "runId": "run-removed",
                 "title": "Hidden"},
                {"id": "t-rm-run-arch", "runId": "run-archived",
                 "title": "Hidden"},
                {"id": "t-rm-task", "runId": "run-live",
                 "title": "Hidden task", "removed": True},
                {"id": "t-rm-task-arch", "runId": "run-live",
                 "title": "Hidden task arch", "archived": True},
                {"id": "t-disp", "runId": "run-live", "title": "Task"},
                {"id": "t-disp-arch", "runId": "run-live",
                 "title": "Task arch"},
            ],
            dispatches=[
                {"id": "d-rm-run", "taskId": "t-rm-run",
                 "codeRunId": "cr-rm-run", "status": "failed"},
                {"id": "d-rm-run-arch", "taskId": "t-rm-run-arch",
                 "codeRunId": "cr-rm-run-arch", "status": "failed"},
                {"id": "d-rm-task", "taskId": "t-rm-task",
                 "codeRunId": "cr-rm-task", "status": "failed"},
                {"id": "d-rm-task-arch", "taskId": "t-rm-task-arch",
                 "codeRunId": "cr-rm-task-arch", "status": "failed"},
                {"id": "d-rm-disp", "taskId": "t-disp",
                 "codeRunId": "cr-rm-disp", "status": "failed",
                 "removed": True},
                {"id": "d-rm-disp-arch", "taskId": "t-disp-arch",
                 "codeRunId": "cr-rm-disp-arch", "status": "failed",
                 "archived": True},
                {"id": "d-empty", "taskId": "t-disp",
                 "codeRunId": "", "status": "failed"},
            ],
        )
        board = WorktreeBoard(
            self.tmp, orchestration=orch, workspaces=workspaces)
        result = board.list_cards()
        self.assertEqual(result["count"], len(code_ids))
        cards = {card["codeRunId"]: card for card in result["cards"]}
        self.assertEqual(set(cards.keys()), set(code_ids))
        for cid in code_ids:
            with self.subTest(codeRunId=cid):
                card = cards[cid]
                self.assertEqual(card["runId"], "")
                self.assertEqual(card["taskId"], "")
                self.assertEqual(card["dispatchId"], "")
                self.assertEqual(card["status"], "working")
                self.assertEqual(card["statusReason"], "running")

    def test_sorting_and_limit(self):
        entries = [
            ("cr-blocked", "blocked", True, "2026-12-20T01:00:00Z",
             "running", "done"),
            ("cr-review", "review", False, "2026-12-20T02:00:00Z",
             "completed", "review"),
            ("cr-working", "working", False, "2026-12-20T03:00:00Z",
             "running", "dispatched"),
            ("cr-failed", "failed", False, "2026-12-20T04:00:00Z",
             "failed", "failed"),
            ("cr-done", "done", False, "2026-12-20T05:00:00Z",
             "completed", "done"),
            ("cr-idle", "idle", False, "2026-12-20T06:00:00Z",
             "queued", "dispatched"),
            ("cr-review2", "review", False, "2026-12-20T07:00:00Z",
             "completed", "review"),
            ("cr-done2", "done", False, "2026-12-20T08:00:00Z",
             "completed", "done"),
        ]
        workspaces = FakeWorkspaces(
            workspaces=[{"id": "ws-1", "name": "Repo One"}],
            runs=[
                make_code_run(
                    cid, updatedAt=updated, endedAt="",
                    createdAt="2026-12-20T00:00:00Z")
                for cid, _, _, updated, _, _ in entries
            ],
        )
        tasks = []
        dispatches = []
        for cid, _, gate_open, _, dstatus, tstatus in entries:
            task_id = "t-" + cid
            tasks.append({
                "id": task_id, "runId": "run-s", "title": cid,
                "status": tstatus, "gateOpen": gate_open,
            })
            dispatches.append({
                "id": "d-" + cid, "taskId": task_id, "codeRunId": cid,
                "status": dstatus,
            })
        orch = FakeOrchStore(
            runs=[{"id": "run-s", "updatedAt": "2026-12-20T00:00:00Z"}],
            tasks=tasks, dispatches=dispatches,
        )
        board = WorktreeBoard(
            self.tmp, orchestration=orch, workspaces=workspaces)
        result = board.list_cards()
        self.assertEqual(
            [card["codeRunId"] for card in result["cards"]],
            [
                "cr-blocked", "cr-review2", "cr-review", "cr-working",
                "cr-failed", "cr-done2", "cr-done", "cr-idle",
            ])
        self.assertEqual(result["count"], 8)
        self.assertEqual(result["total"], 8)
        self.assertIs(result["hasMore"], False)
        limited = board.list_cards(limit=3)
        self.assertEqual(limited["count"], 3)
        self.assertEqual(limited["total"], 8)
        self.assertIs(limited["hasMore"], True)
        self.assertEqual(
            [card["codeRunId"] for card in limited["cards"]],
            ["cr-blocked", "cr-review2", "cr-review"])
        clamped_low = board.list_cards(limit=0)
        self.assertEqual(clamped_low["count"], 1)
        self.assertEqual(clamped_low["total"], 8)
        self.assertIs(clamped_low["hasMore"], True)
        self.assertEqual(
            [card["codeRunId"] for card in clamped_low["cards"]],
            ["cr-blocked"])
        self.assertEqual(
            [card["codeRunId"] for card in board.list_cards(limit=-9)["cards"]],
            ["cr-blocked"])

        many_runs = [
            make_code_run(
                "cr-many-%03d" % index, status="done",
                createdAt="2026-12-20T00:%02d:%02dZ" % (
                    index // 60 % 60, index % 60))
            for index in range(205)
        ]
        many_board = WorktreeBoard(
            self.tmp,
            orchestration=FakeOrchStore(),
            workspaces=FakeWorkspaces(
                workspaces=[{"id": "ws-1", "name": "Repo One"}],
                runs=many_runs),
        )
        clamped_high = many_board.list_cards(limit=999)
        self.assertEqual(clamped_high["count"], 200)
        self.assertEqual(len(clamped_high["cards"]), 200)
        self.assertEqual(clamped_high["total"], 205)
        self.assertIs(clamped_high["hasMore"], True)
        exact_limit = many_board.list_cards(limit=205)
        self.assertEqual(exact_limit["count"], 200)
        self.assertEqual(len(exact_limit["cards"]), 200)
        self.assertEqual(exact_limit["total"], 205)
        self.assertIs(exact_limit["hasMore"], True)

    def test_folder_project_and_standalone_cards(self):
        workspaces = FakeWorkspaces(
            workspaces=[
                {"id": "ws-f", "name": "Folder Project",
                 "projectMode": "folder"},
            ],
            runs=[
                make_code_run(
                    "cr-folder", workspaceId="ws-f",
                    projectMode="folder", branch="", worktree="/tmp/folder",
                    status="done", prompt="第一行\n第二行说明",
                    agentCmd="/usr/bin/gemini -p x", model="gemini-2",
                    createdAt="2026-12-20T09:00:00Z",
                    updatedAt="2026-12-20T09:01:00Z",
                    endedAt="2026-12-20T09:02:00Z"),
                make_code_run(
                    "cr-folder-disp", workspaceId="ws-f",
                    projectMode="folder", branch="", worktree="/tmp/folder2",
                    prompt="Folder race", agentCmd="",
                    createdAt="2026-12-20T09:10:00Z",
                    updatedAt="2026-12-20T09:11:00Z"),
            ],
        )
        orch = FakeOrchStore(
            runs=[{"id": "run-f", "workspaceId": "ws-f",
                   "updatedAt": "2026-12-20T09:00:00Z"}],
            tasks=[{"id": "t-f", "runId": "run-f", "title": "Folder task",
                    "status": "dispatched"}],
            dispatches=[{"id": "d-f", "taskId": "t-f",
                         "codeRunId": "cr-folder-disp", "status": "running",
                         "agentName": "Codex CLI"}],
        )
        board = WorktreeBoard(
            self.tmp, orchestration=orch, workspaces=workspaces,
            pr_watches=None)
        cards = {card["codeRunId"]: card
                 for card in board.list_cards()["cards"]}
        folder = cards["cr-folder"]
        self.assertEqual(folder["workspaceName"], "Folder Project")
        self.assertEqual(folder["title"], "第一行")
        self.assertEqual(folder["status"], "done")
        self.assertEqual(folder["statusReason"], "done")
        self.assertEqual(folder["branch"], "")
        self.assertEqual(folder["worktree"], "/tmp/folder")
        self.assertEqual(folder["agentName"], "")
        self.assertEqual(folder["agentKind"], "gemini")
        self.assertEqual(folder["model"], "gemini-2")
        self.assertEqual(folder["runId"], "")
        self.assertEqual(folder["dispatchId"], "")
        self.assertEqual(folder["taskId"], "")
        self.assertIsNone(folder["pr"])
        self.assertEqual(folder["prUrl"], "")
        self.assertEqual(folder["commentsCount"], 0)
        self.assertEqual(folder["sessionId"], "")
        self.assertEqual(folder["createdAt"], "2026-12-20T09:00:00Z")
        self.assertEqual(folder["endedAt"], "2026-12-20T09:02:00Z")
        self.assertEqual(folder["updatedAt"], "2026-12-20T09:02:00Z")

        associated = cards["cr-folder-disp"]
        self.assertEqual(associated["dispatchId"], "d-f")
        self.assertEqual(associated["runId"], "run-f")
        self.assertEqual(associated["status"], "working")
        self.assertEqual(associated["statusReason"], "running")
        self.assertEqual(associated["agentName"], "Codex CLI")
        self.assertEqual(associated["agentKind"], "codex")

    def test_field_fallbacks_and_minimal_fields(self):
        workspaces = FakeWorkspaces(
            workspaces=[{"id": "ws-1", "name": "Repo One"}],
            runs=[
                make_code_run(
                    "cr-f1", workspaceId="", branch="", worktree="",
                    model="code-model", agentCmd="/usr/bin/codex exec",
                    prompt="Code prompt", createdAt="", updatedAt="",
                    endedAt=""),
                make_code_run(
                    "cr-f2", prompt="\n  First prompt line\nSecond line",
                    agentCmd="cursor-agent --print",
                    model="cursor-model", createdAt="2026-12-20T08:30:00Z",
                    updatedAt="2026-12-20T08:30:00Z",
                    worktree="/tmp/wt/f2", branch="ao/f2"),
                make_code_run(
                    "cr-f3", prompt="z" * 200,
                    createdAt="2026-12-20T08:40:00Z",
                    updatedAt="2026-12-20T08:40:00Z",
                    worktree="/tmp/wt/f3", branch="ao/f3"),
                {"id": "cr-min", "workspaceId": "ws-1"},
            ],
        )
        orch = FakeOrchStore(
            runs=[{
                "id": "run-f1", "objective": "Run Objective",
                "workspaceId": "ws-1", "mainSessionId": "ags-f1",
                "agentName": "Run Agent", "model": "run-model",
                "agentCmd": "opencode run",
                "updatedAt": "2026-12-20T08:12:00Z",
            }],
            tasks=[{
                "id": "t-f1", "runId": "run-f1", "title": "",
                "status": "dispatched",
            }],
            dispatches=[{
                "id": "d-f1", "taskId": "t-f1", "codeRunId": "cr-f1",
                "status": "running", "agentName": "", "agentCmd": "",
                "model": "", "createdAt": "2026-12-20T08:00:00Z",
                "updatedAt": "2026-12-20T08:05:00Z",
                "endedAt": "2026-12-20T08:10:00Z",
            }],
        )
        board = WorktreeBoard(
            self.tmp, orchestration=orch, workspaces=workspaces)
        result = board.list_cards()
        cards = {card["codeRunId"]: card for card in result["cards"]}
        first = cards["cr-f1"]
        self.assertEqual(first["title"], "Run Objective")
        self.assertEqual(first["workspaceId"], "ws-1")
        self.assertEqual(first["workspaceName"], "Repo One")
        self.assertEqual(first["agentName"], "Run Agent")
        self.assertEqual(first["agentKind"], "opencode")
        self.assertEqual(first["model"], "run-model")
        self.assertEqual(first["sessionId"], "ags-f1")
        self.assertEqual(first["createdAt"], "2026-12-20T08:00:00Z")
        self.assertEqual(first["endedAt"], "2026-12-20T08:10:00Z")
        self.assertEqual(first["updatedAt"], "2026-12-20T08:12:00Z")

        second = cards["cr-f2"]
        self.assertEqual(second["title"], "First prompt line")
        self.assertEqual(second["agentKind"], "cursor-agent")
        self.assertEqual(second["model"], "cursor-model")
        self.assertEqual(second["agentName"], "")
        self.assertEqual(second["status"], "working")
        self.assertEqual(second["statusReason"], "running")

        third = cards["cr-f3"]
        self.assertEqual(third["title"], "z" * 120)

        minimal = cards["cr-min"]
        self.assertEqual(set(minimal.keys()), CARD_KEYS)
        self.assertEqual(minimal["title"], "")
        self.assertEqual(minimal["branch"], "")
        self.assertEqual(minimal["worktree"], "")
        self.assertEqual(minimal["agentName"], "")
        self.assertEqual(minimal["agentKind"], "")
        self.assertEqual(minimal["model"], "")
        self.assertEqual(minimal["status"], "idle")
        self.assertEqual(minimal["statusReason"], "unknown")
        self.assertEqual(minimal["prUrl"], "")
        self.assertIsNone(minimal["pr"])
        self.assertEqual(minimal["commentsCount"], 0)
        self.assertEqual(minimal["sessionId"], "")
        self.assertEqual(minimal["createdAt"], "")
        self.assertEqual(minimal["updatedAt"], "")
        self.assertEqual(minimal["endedAt"], "")
        self.assertEqual(minimal["runId"], "")
        self.assertEqual(minimal["taskId"], "")
        self.assertEqual(minimal["dispatchId"], "")

    def test_workspace_filter_passes_workspace_id(self):
        workspaces = FakeWorkspaces(
            workspaces=[
                {"id": "ws-1", "name": "Repo One"},
                {"id": "ws-2", "name": "Repo Two"},
            ],
            runs=[
                make_code_run("cr-1", workspaceId="ws-1"),
                make_code_run("cr-2", workspaceId="ws-2"),
            ],
        )
        board = WorktreeBoard(
            self.tmp, orchestration=FakeOrchStore(), workspaces=workspaces)
        result = board.list_cards("ws-2")
        self.assertEqual(result["count"], 1)
        self.assertEqual(result["total"], 1)
        self.assertIs(result["hasMore"], False)
        self.assertEqual(result["cards"][0]["codeRunId"], "cr-2")
        self.assertEqual(result["cards"][0]["workspaceName"], "Repo Two")
        self.assertIn(("list_runs", "ws-2"), workspaces.calls)

    def test_missing_stores_return_empty_and_constructor_kwargs(self):
        workspaces = FakeWorkspaces(
            workspaces=[{"id": "ws-1", "name": "Repo One"}])
        empty_board = WorktreeBoard(self.tmp, orchestration=None,
                                    workspaces=workspaces)
        result = empty_board.list_cards()
        self.assertEqual(result["cards"], [])
        self.assertEqual(result["count"], 0)
        self.assertEqual(result["total"], 0)
        self.assertIs(result["hasMore"], False)
        self.assertRegex(result["generatedAt"], r"T\d{2}:\d{2}:\d{2}Z$")
        none_ws = WorktreeBoard(
            self.tmp, orchestration=FakeOrchStore(), workspaces=None)
        none_ws_result = none_ws.list_cards()
        self.assertEqual(none_ws_result["cards"], [])
        self.assertEqual(none_ws_result["total"], 0)
        self.assertIs(none_ws_result["hasMore"], False)

        full_board = WorktreeBoard(
            self.tmp,
            orchestration=FakeOrchStore(),
            workspaces=FakeWorkspaces(),
            pr_watches=lambda: FakePrWatches(),
            workflows=object(),
            agent_chat_module=FakeAgentChatModule(),
            local_agents=FakeLocalAgents(),
            worker_hooks_getter=lambda: {},
            provider_chat_fn=lambda *args, **kwargs: None,
        )
        self.assertEqual(full_board.list_cards()["count"], 0)

    def test_real_orchestration_store_integration(self):
        store = orchestration.OrchestrationStore(
            self.tmp / "orchestration.json")
        run = store.create_run({
            "objective": "Real run", "workspaceId": "ws-1",
            "mainSessionId": "ags-real", "agentName": "Claude Code",
            "agentCmd": "/usr/local/bin/claude -p x",
        })
        task = store.add_task(run["id"], {
            "title": "Real task", "spec": "spec"})
        dispatch = store.create_dispatch(task["id"], {
            "agentName": "Claude Code",
            "agentCmd": "/usr/local/bin/claude -p x",
        })
        code_run = make_code_run(
            "cr-real", branch="ao/cr-real", worktree="/tmp/wt-real",
            status="running", createdAt="2026-12-20T12:00:00Z",
            updatedAt="2026-12-20T12:01:00Z", prompt="Real run")
        store.attach_code_run(dispatch["id"], code_run)
        watch = make_watch(
            "pw-real", run["id"], "cr-real",
            prUrl="https://github.com/o/r/pull/real",
            lastStatus={
                "state": "OPEN", "mergeable": "MERGEABLE",
                "reviewDecision": "APPROVED",
                "checks": {"total": 1, "passing": 1, "failing": 0,
                           "pending": 0, "skipped": 0},
                "failingChecks": [
                    {"name": "lint", "status": "COMPLETED",
                     "conclusion": "FAILURE"},
                ],
                "commentsCount": 2,
            })
        board = WorktreeBoard(
            self.tmp,
            orchestration=store,
            workspaces=FakeWorkspaces(
                workspaces=[{"id": "ws-1", "name": "Real Repo"}],
                runs=[code_run]),
            pr_watches=FakePrWatches([watch]),
        )
        result = board.list_cards()
        self.assertEqual(result["count"], 1)
        card = result["cards"][0]
        self.assertEqual(card["codeRunId"], "cr-real")
        self.assertEqual(card["runId"], run["id"])
        self.assertEqual(card["taskId"], task["id"])
        self.assertEqual(card["dispatchId"], dispatch["id"])
        self.assertEqual(card["title"], "Real task")
        self.assertEqual(card["branch"], "ao/cr-real")
        self.assertEqual(card["worktree"], "/tmp/wt-real")
        self.assertEqual(card["agentName"], "Claude Code")
        self.assertEqual(card["agentKind"], "claude")
        self.assertEqual(card["status"], "working")
        self.assertEqual(card["statusReason"], "running")
        self.assertEqual(card["sessionId"], "ags-real")
        self.assertEqual(card["workspaceName"], "Real Repo")
        self.assertEqual(card["pr"]["watchId"], "pw-real")
        self.assertEqual(card["pr"]["failingChecks"], [
            {"name": "lint", "status": "COMPLETED", "conclusion": "FAILURE"},
        ])
        self.assertEqual(card["commentsCount"], 2)

        store.create_gate(task["id"], {
            "question": "继续吗？", "dispatchId": dispatch["id"]})
        gated = board.list_cards()["cards"][0]
        self.assertEqual(gated["status"], "blocked")
        self.assertEqual(gated["statusReason"], "gate_open")


class LaunchRaceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-wt-race-test-"))
        self.store = orchestration.OrchestrationStore(
            self.tmp / "orchestration.json")
        self.workspaces = FakeWorkspaces(
            workspaces=[{
                "id": "ws-1", "name": "Repo One",
                "path": str(self.tmp), "projectMode": "git",
            }],
            runs=[])
        self.local_agents = FakeLocalAgents()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def make_board(self, hooks=None, *, store=None, workspaces=None,
                   local_agents=None, agent_chat_module=None):
        return WorktreeBoard(
            self.tmp,
            orchestration=store if store is not None else self.store,
            workspaces=workspaces if workspaces is not None else self.workspaces,
            pr_watches=lambda: FakePrWatches(),
            local_agents=(
                local_agents if local_agents is not None
                else self.local_agents),
            agent_chat_module=agent_chat_module,
            worker_hooks_getter=(lambda: hooks) if hooks is not None else None,
        )

    def make_hooks(self, store=None):
        store = store if store is not None else self.store
        calls = {
            "creation_validate": [],
            "worker_validate": [],
            "worker_start": [],
            "record_failure": [],
        }
        state = {
            "start_count": 0,
            "fail_start_at": set(),
            "fail_message": "start exploded",
            "record_failure_raises": False,
        }

        def creation_validate(run_body):
            calls["creation_validate"].append(dict(run_body))

        def worker_validate(run, task, dispatch_body):
            calls["worker_validate"].append(
                (run, dict(task), dict(dispatch_body)))

        def worker_start(dispatch):
            calls["worker_start"].append(dispatch["id"])
            state["start_count"] += 1
            if state["start_count"] in state["fail_start_at"]:
                raise RuntimeError(state["fail_message"])
            code_run = {
                "id": "cr-" + dispatch["id"],
                "branch": "ao/" + dispatch["id"],
                "worktree": "/tmp/wt/" + dispatch["id"],
                "status": "running",
            }
            attach = getattr(store, "attach_code_run", None)
            if callable(attach):
                attach(dispatch["id"], code_run)
            return code_run

        def record_failure(dispatch, exc):
            calls["record_failure"].append((dispatch["id"], str(exc)))
            fail = getattr(store, "fail_dispatch", None)
            if callable(fail):
                try:
                    fail(dispatch["id"], str(exc))
                except Exception:
                    pass
            if state["record_failure_raises"]:
                raise RuntimeError("record failure exploded")

        hooks = {
            "creation_validate": creation_validate,
            "worker_validate": worker_validate,
            "worker_start": worker_start,
            "record_failure": record_failure,
        }
        return hooks, calls, state

    def base_body(self, **overrides):
        body = {
            "workspaceId": "ws-1",
            "prompt": "Fix the bug\nDetails",
            "agents": [{"agentKind": "claude"}, {"agentKind": "codex"}],
        }
        body.update(overrides)
        return body

    def assert_store_empty(self):
        self.assertEqual(self.store.data["runs"], [])
        self.assertEqual(self.store.data["tasks"], [])
        self.assertEqual(self.store.data["dispatches"], [])

    def assert_error(self, fn, status, code):
        with self.assertRaises(
                (WorktreeBoardError, orchestration.OrchestrationError)) as ctx:
            fn()
        exc = ctx.exception
        self.assertEqual(getattr(exc, "status", None), status)
        self.assertEqual(getattr(exc, "code", None), code)
        return exc

    def test_two_agents_creates_run_tasks_dispatches_and_starts(self):
        hooks, calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        result = board.launch_race(self.base_body(
            baseBranch="feature/base"))

        self.assertEqual(set(result.keys()), {"run", "items", "count"})
        self.assertEqual(result["count"], 2)
        self.assertEqual(
            set(result["run"].keys()),
            {"id", "objective", "status", "workspaceId"})
        run_id = result["run"]["id"]
        self.assertEqual(result["run"]["objective"], "Fix the bug\nDetails")
        self.assertEqual(result["run"]["status"], "ready")
        self.assertEqual(result["run"]["workspaceId"], "ws-1")
        items = result["items"]
        self.assertEqual(len(items), 2)
        for item in items:
            self.assertEqual(set(item.keys()), ITEM_KEYS)
            self.assertEqual(item["agentKind"], item["agentKind"].lower())
            self.assertEqual(item["codeRunId"], "cr-" + item["dispatchId"])
            self.assertEqual(item["error"], "")
            self.assertEqual(item["status"], "running")
        self.assertEqual(
            [item["agentKind"] for item in items], ["claude", "codex"])
        self.assertEqual(
            [item["agentName"] for item in items],
            ["Claude Code", "Codex CLI"])

        self.assertEqual(len(self.store.data["runs"]), 1)
        self.assertEqual(len(self.store.data["tasks"]), 2)
        self.assertEqual(len(self.store.data["dispatches"]), 2)
        raw_run = self.store._run(run_id)
        self.assertEqual(raw_run["objective"], "Fix the bug\nDetails")
        self.assertEqual(raw_run["source"], "workbench-race")
        self.assertEqual(raw_run["concurrency"], 2)
        self.assertEqual(raw_run["permissionMode"], "auto-edits")
        self.assertEqual(raw_run["baseBranch"], "feature/base")
        self.assertEqual(raw_run["agentName"], "Claude Code")
        self.assertEqual(raw_run["agentCmd"], "/usr/local/bin/claude -p x")

        tasks = self.store.data["tasks"]
        self.assertEqual(
            [task["title"] for task in tasks],
            ["竞速 1 · Claude Code", "竞速 2 · Codex CLI"])
        self.assertTrue(all(
            task["spec"] == "Fix the bug\nDetails" for task in tasks))
        self.assertTrue(all(
            task["source"] == "workbench-race" for task in tasks))

        dispatches = self.store.data["dispatches"]
        self.assertEqual(
            [dispatch["agentCmd"] for dispatch in dispatches],
            ["/usr/local/bin/claude -p x", "/usr/local/bin/codex exec x"])
        for dispatch in dispatches:
            self.assertEqual(dispatch["source"], "workbench-race")
            self.assertEqual(dispatch["permissionMode"], "auto-edits")
            self.assertEqual(dispatch["baseBranch"], "feature/base")
            self.assertTrue(dispatch["codeRunId"].startswith("cr-"))

        self.assertEqual(len(calls["creation_validate"]), 1)
        self.assertEqual(len(calls["worker_validate"]), 2)
        self.assertEqual(
            calls["worker_start"], [d["id"] for d in dispatches])
        self.assertEqual(calls["record_failure"], [])
        run_body = calls["creation_validate"][0]
        self.assertEqual(run_body["workspaceId"], "ws-1")
        self.assertEqual(run_body["source"], "workbench-race")
        self.assertEqual(run_body["concurrency"], 2)
        self.assertEqual(run_body["permissionMode"], "auto-edits")
        self.assertEqual(run_body["objective"], "Fix the bug\nDetails")
        self.assertEqual(
            run_body["workerCmd"], "/usr/local/bin/claude -p x")
        self.assertEqual(run_body["agentCmd"], "/usr/local/bin/claude -p x")
        self.assertEqual(run_body["agentName"], "Claude Code")
        self.assertEqual(run_body["baseBranch"], "feature/base")
        self.assertNotIn("providerId", run_body)
        self.assertNotIn("model", run_body)
        self.assertNotIn("effort", run_body)
        for (hook_run, hook_task, hook_body), dispatch in zip(
                calls["worker_validate"], dispatches):
            self.assertEqual(hook_run["id"], run_id)
            self.assertEqual(hook_task["id"], dispatch["taskId"])
            self.assertEqual(hook_body["agentName"], dispatch["agentName"])
            self.assertEqual(hook_body["agentCmd"], dispatch["agentCmd"])
            self.assertNotIn("providerId", hook_body)

        serialized = json.dumps(result, ensure_ascii=False)
        self.assertNotIn("token", serialized)
        for dispatch in dispatches:
            token = str(dispatch.get("token") or "")
            self.assertTrue(token)
            self.assertNotIn(token, serialized)

    def test_missing_stores_raise_503(self):
        for board in (
                WorktreeBoard(self.tmp, orchestration=None,
                              workspaces=self.workspaces),
                WorktreeBoard(self.tmp, orchestration=self.store,
                              workspaces=None)):
            with self.subTest(board=board):
                self.assert_error(
                    lambda b=board: b.launch_race(self.base_body()),
                    503, "workbench_unavailable")

    def test_unknown_or_missing_workspace_is_404(self):
        hooks, calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        self.assert_error(
            lambda: board.launch_race(self.base_body(
                workspaceId="ws-missing")),
            404, "workspace_not_found")
        self.assert_store_empty()
        self.assertEqual(calls["worker_start"], [])
        self.assert_error(
            lambda: board.launch_race({
                "prompt": "Fix", "agents": [
                    {"agentKind": "claude"}, {"agentKind": "codex"}],
            }),
            404, "workspace_not_found")
        self.assert_store_empty()

    def test_agent_count_validation_rejects_without_objects(self):
        hooks, _calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        one = self.base_body(agents=[{"agentKind": "claude"}])
        self.assert_error(
            lambda: board.launch_race(one), 400, "bad_race_agents")
        self.assert_store_empty()
        five = self.base_body(agents=[
            {"agentKind": "claude", "model": "m%d" % index}
            for index in range(5)
        ])
        self.assert_error(
            lambda: board.launch_race(five), 400, "bad_race_agents")
        self.assert_store_empty()
        not_list = self.base_body(agents="claude,codex")
        self.assert_error(
            lambda: board.launch_race(not_list), 400, "bad_race_agents")
        self.assert_store_empty()
        bad_item = self.base_body(agents=["claude", {"agentKind": "codex"}])
        self.assert_error(
            lambda: board.launch_race(bad_item), 400, "bad_race_agents")
        self.assert_store_empty()
        missing_kind = self.base_body(agents=[
            {"model": "x"}, {"agentKind": "codex"}])
        self.assert_error(
            lambda: board.launch_race(missing_kind), 400, "bad_race_agents")
        self.assert_store_empty()

    def test_four_agents_allowed_with_distinct_combinations(self):
        hooks, calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        body = self.base_body(agents=[
            {"agentKind": "claude", "permissionMode": "supervised"},
            {"agentKind": "claude", "permissionMode": "auto-edits"},
            {"agentKind": "codex", "permissionMode": "supervised"},
            {"agentKind": "codex", "permissionMode": "auto-edits"},
        ])
        result = board.launch_race(body)
        self.assertEqual(result["count"], 4)
        self.assertEqual(len(self.store.data["tasks"]), 4)
        self.assertEqual(len(self.store.data["dispatches"]), 4)
        self.assertEqual(
            [task["title"] for task in self.store.data["tasks"]],
            ["竞速 1 · Claude Code", "竞速 2 · Claude Code",
             "竞速 3 · Codex CLI", "竞速 4 · Codex CLI"])
        self.assertEqual(len(calls["worker_validate"]), 4)
        self.assertEqual(
            [body["permissionMode"] for _, _, body in calls["worker_validate"]],
            ["supervised", "auto-edits", "supervised", "auto-edits"])

    def test_duplicate_combinations_rejected_without_objects(self):
        hooks, _calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        duplicate = self.base_body(agents=[
            {"agentKind": "claude"}, {"agentKind": "claude"}])
        self.assert_error(
            lambda: board.launch_race(duplicate),
            400, "duplicate_race_agent")
        self.assert_store_empty()
        duplicate_normalized = self.base_body(agents=[
            {"agentKind": "claude", "model": "m1", "effort": "HIGH"},
            {"agentKind": "claude", "model": "m1", "effort": "high"},
        ])
        self.assert_error(
            lambda: board.launch_race(duplicate_normalized),
            400, "duplicate_race_agent")
        self.assert_store_empty()

    def test_unknown_and_unavailable_agents_rejected(self):
        hooks, calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        unknown = self.base_body(agents=[
            {"agentKind": "bogus"}, {"agentKind": "codex"}])
        exc = self.assert_error(
            lambda: board.launch_race(unknown), 400, "agent_unavailable")
        self.assertIn("未知的 Agent", str(exc))
        self.assert_store_empty()

        variants = [
            {"found": False},
            {"available": False},
            {"versionOk": False},
            {"command": ""},
        ]
        for overrides in variants:
            with self.subTest(overrides=overrides):
                command = overrides.get(
                    "command", "/usr/local/bin/claude -p x")
                rest = {key: value for key, value in overrides.items()
                        if key != "command"}
                entries = [
                    make_agent_entry(
                        "claude", "Claude Code", command, **rest),
                    make_agent_entry(
                        "codex", "Codex CLI", "/usr/local/bin/codex exec x"),
                ]
                local_agents = FakeLocalAgents(entries=entries)
                sub_board = self.make_board(
                    hooks=hooks, local_agents=local_agents)
                self.assert_error(
                    lambda: sub_board.launch_race(self.base_body()),
                    400, "agent_unavailable")
                self.assert_store_empty()

        for state in ("not_installed", "version_unusable",
                      "permission_denied"):
            with self.subTest(state=state):
                local_agents = FakeLocalAgents(
                    states={"claude": state})
                sub_board = self.make_board(
                    hooks=hooks, local_agents=local_agents)
                exc = self.assert_error(
                    lambda: sub_board.launch_race(self.base_body()),
                    400, "agent_unavailable")
                self.assertIn("原因-claude", str(exc))
                self.assert_store_empty()
        self.assertEqual(calls["worker_start"], [])
        self.assertEqual(calls["creation_validate"], [])

    def test_needs_login_without_provider_is_400_and_with_provider_passes(self):
        hooks, calls, _state = self.make_hooks()
        local_agents = FakeLocalAgents(states={"codex": "needs_login"})
        board = self.make_board(
            hooks=hooks, local_agents=local_agents,
            agent_chat_module=FakeAgentChatModule())
        exc = self.assert_error(
            lambda: board.launch_race(self.base_body()),
            400, "agent_needs_login")
        self.assertIn("尚未登录", str(exc))
        self.assertIn("请先在设置中登录或配置对应 Provider 密钥", str(exc))
        self.assert_store_empty()

        claude_only = FakeLocalAgents(states={"claude": "needs_login"})
        board_two = self.make_board(
            hooks=hooks, local_agents=claude_only,
            agent_chat_module=FakeAgentChatModule(ready={"claude"}))
        result = board_two.launch_race(self.base_body(
            agents=[
                {"agentKind": "claude", "model": "claude-sonnet-4.5",
                 "effort": "high"},
                {"agentKind": "codex", "model": "gpt-5", "effort": "low"},
            ]))
        self.assertEqual(result["count"], 2)
        run_body = calls["creation_validate"][-1]
        self.assertEqual(run_body["providerId"], "anthropic")
        self.assertEqual(run_body["model"], "claude-sonnet-4.5")
        self.assertEqual(run_body["effort"], "high")
        bodies = [body for _, _, body in calls["worker_validate"]]
        self.assertEqual(len(bodies), 2)
        self.assertEqual(bodies[0]["providerId"], "anthropic")
        self.assertEqual(bodies[0]["model"], "claude-sonnet-4.5")
        self.assertEqual(bodies[0]["effort"], "high")
        self.assertNotIn("providerId", bodies[1])
        self.assertEqual(bodies[1]["model"], "gpt-5")
        self.assertEqual(bodies[1]["effort"], "low")

    def test_provider_ready_mapping_for_codex(self):
        store = orchestration.OrchestrationStore(
            self.tmp / "orchestration-codex.json")
        hooks, calls, _state = self.make_hooks(store=store)
        board = self.make_board(
            hooks=hooks, store=store,
            agent_chat_module=FakeAgentChatModule(ready={"claude", "codex"}))
        result = board.launch_race(self.base_body(agents=[
            {"agentKind": "codex"}, {"agentKind": "claude"}]))
        self.assertEqual(result["count"], 2)
        run_body = calls["creation_validate"][0]
        self.assertEqual(run_body["providerId"], "openai")
        bodies = [body for _, _, body in calls["worker_validate"]]
        self.assertEqual(bodies[0]["providerId"], "openai")
        self.assertEqual(bodies[1]["providerId"], "anthropic")

    def test_prompt_validation_and_trim_bounds(self):
        hooks, calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        blank = self.base_body(prompt="  \n\t ")
        exc = self.assert_error(
            lambda: board.launch_race(blank), 400, "bad_race_prompt")
        self.assertTrue(re.search(r"[\u4e00-\u9fff]", str(exc)))
        self.assert_store_empty()
        missing = self.base_body()
        missing.pop("prompt")
        self.assert_error(
            lambda: board.launch_race(missing), 400, "bad_race_prompt")
        self.assert_store_empty()
        too_long = self.base_body(prompt="题" * 8001)
        exc = self.assert_error(
            lambda: board.launch_race(too_long), 400, "bad_race_prompt")
        self.assertIn("8000", str(exc))
        self.assert_store_empty()
        non_string = self.base_body(prompt=123)
        self.assert_error(
            lambda: board.launch_race(non_string), 400, "bad_race_prompt")
        self.assert_store_empty()

        exactly_max = "  " + ("x" * 8000) + "  "
        result = board.launch_race(self.base_body(prompt=exactly_max))
        self.assertEqual(result["count"], 2)
        self.assertEqual(result["run"]["objective"], "x" * 120)
        self.assertEqual(self.store.data["tasks"][0]["spec"], "x" * 8000)

    def test_permission_model_effort_and_base_branch_validation(self):
        hooks, _calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        self.assert_error(
            lambda: board.launch_race(self.base_body(permissionMode="root")),
            400, "bad_permission_mode")
        self.assert_store_empty()
        self.assert_error(
            lambda: board.launch_race(self.base_body(agents=[
                {"agentKind": "claude", "permissionMode": "root"},
                {"agentKind": "codex"},
            ])),
            400, "bad_permission_mode")
        self.assert_store_empty()
        self.assert_error(
            lambda: board.launch_race(self.base_body(agents=[
                {"agentKind": "claude", "model": "bad model!"},
                {"agentKind": "codex"},
            ])),
            400, "bad_model")
        self.assert_store_empty()
        self.assert_error(
            lambda: board.launch_race(self.base_body(agents=[
                {"agentKind": "claude", "effort": "extreme"},
                {"agentKind": "codex"},
            ])),
            400, "bad_effort")
        self.assert_store_empty()
        self.assert_error(
            lambda: board.launch_race(self.base_body(
                baseBranch="bad..branch")),
            400, "bad_base_branch")
        self.assert_store_empty()

    def test_permission_mode_uses_highest_rank(self):
        hooks, calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        result = board.launch_race(self.base_body(agents=[
            {"agentKind": "claude", "permissionMode": "supervised"},
            {"agentKind": "claude", "permissionMode": "full"},
        ]))
        self.assertEqual(result["count"], 2)
        run_body = calls["creation_validate"][0]
        self.assertEqual(run_body["permissionMode"], "full")
        raw_run = self.store._run(result["run"]["id"])
        self.assertEqual(raw_run["permissionMode"], "full")
        dispatches = self.store.data["dispatches"]
        self.assertEqual(
            [dispatch["permissionMode"] for dispatch in dispatches],
            ["supervised", "full"])
        bodies = [body for _, _, body in calls["worker_validate"]]
        self.assertEqual(
            [body["permissionMode"] for body in bodies],
            ["supervised", "full"])

    def test_body_permission_mode_default_applies_to_agents(self):
        hooks, calls, _state = self.make_hooks()
        board = self.make_board(hooks=hooks)
        result = board.launch_race(self.base_body(permissionMode="auto"))
        self.assertEqual(result["count"], 2)
        self.assertEqual(
            calls["creation_validate"][0]["permissionMode"], "auto")
        bodies = [body for _, _, body in calls["worker_validate"]]
        self.assertEqual(
            [body["permissionMode"] for body in bodies], ["auto", "auto"])
        dispatches = self.store.data["dispatches"]
        self.assertEqual(
            [dispatch["permissionMode"] for dispatch in dispatches],
            ["auto", "auto"])

    def test_creation_validate_failure_creates_nothing(self):
        hooks, calls, _state = self.make_hooks()

        def raise_orch(_body):
            raise orchestration.OrchestrationError(
                "hook rejected", "bad_race_hook", 409)

        hooks["creation_validate"] = raise_orch
        board = self.make_board(hooks=hooks)
        self.assert_error(
            lambda: board.launch_race(self.base_body()),
            409, "bad_race_hook")
        self.assert_store_empty()
        self.assertEqual(calls["worker_start"], [])

        def raise_generic(_body):
            raise ValueError("boom")

        hooks["creation_validate"] = raise_generic
        exc = self.assert_error(
            lambda: board.launch_race(self.base_body()),
            400, "bad_request")
        self.assertIn("boom", str(exc))
        self.assert_store_empty()

    def test_worker_validate_failure_and_generic_error(self):
        hooks, calls, _state = self.make_hooks()

        def raise_orch(_run, _task, _body):
            raise orchestration.OrchestrationError(
                "bad selection", "bad_selection", 409)

        hooks["worker_validate"] = raise_orch
        board = self.make_board(hooks=hooks)
        self.assert_error(
            lambda: board.launch_race(self.base_body()),
            409, "bad_selection")
        self.assertEqual(self.store.data["dispatches"], [])
        self.assertEqual(calls["worker_start"], [])

        def raise_generic(_run, _task, _body):
            raise ValueError("bad dispatch")

        hooks["worker_validate"] = raise_generic
        exc = self.assert_error(
            lambda: board.launch_race(self.base_body()),
            400, "bad_request")
        self.assertIn("bad dispatch", str(exc))
        self.assertEqual(self.store.data["dispatches"], [])
        self.assertEqual(calls["worker_start"], [])

    def test_partial_start_failure_records_failure_and_continues(self):
        hooks, calls, state = self.make_hooks()
        state["fail_start_at"] = {2}
        board = self.make_board(hooks=hooks)
        result = board.launch_race(self.base_body(agents=[
            {"agentKind": "claude"},
            {"agentKind": "codex"},
            {"agentKind": "claude", "model": "claude-opus"},
        ]))
        self.assertEqual(result["count"], 2)
        self.assertEqual(len(result["items"]), 3)
        self.assertEqual(len(calls["worker_start"]), 3)
        failed = result["items"][1]
        self.assertEqual(failed["error"], "start exploded")
        self.assertEqual(failed["codeRunId"], "")
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(result["items"][0]["error"], "")
        self.assertTrue(result["items"][0]["codeRunId"].startswith("cr-"))
        self.assertEqual(result["items"][2]["error"], "")
        self.assertTrue(result["items"][2]["codeRunId"].startswith("cr-"))
        self.assertEqual(
            calls["record_failure"],
            [(failed["dispatchId"], "start exploded")])
        raw_dispatches = self.store.data["dispatches"]
        self.assertEqual(
            [dispatch["status"] for dispatch in raw_dispatches],
            ["running", "failed", "running"])
        serialized = json.dumps(result, ensure_ascii=False)
        for dispatch in raw_dispatches:
            self.assertNotIn(str(dispatch.get("token") or ""), serialized)

    def test_record_failure_exception_does_not_block_other_items(self):
        hooks, calls, state = self.make_hooks()
        state["fail_start_at"] = {1}
        state["record_failure_raises"] = True
        board = self.make_board(hooks=hooks)
        result = board.launch_race(self.base_body())
        self.assertEqual(result["count"], 1)
        self.assertEqual(result["items"][0]["error"], "start exploded")
        self.assertEqual(result["items"][1]["error"], "")
        self.assertTrue(result["items"][1]["codeRunId"].startswith("cr-"))
        self.assertEqual(len(calls["record_failure"]), 1)
        self.assertEqual(len(calls["worker_start"]), 2)

    def test_missing_worker_start_marks_items_without_raising(self):
        board = self.make_board(hooks={})
        result = board.launch_race(self.base_body())
        self.assertEqual(result["count"], 0)
        self.assertEqual(len(result["items"]), 2)
        for item in result["items"]:
            self.assertEqual(item["error"], "Worker 启动能力不可用")
            self.assertEqual(item["codeRunId"], "")
        self.assertEqual(len(self.store.data["runs"]), 1)
        self.assertEqual(len(self.store.data["tasks"]), 2)
        self.assertEqual(len(self.store.data["dispatches"]), 2)

    def test_missing_worker_hooks_getter_creates_without_start(self):
        board = WorktreeBoard(
            self.tmp,
            orchestration=self.store,
            workspaces=self.workspaces,
            local_agents=self.local_agents,
        )
        result = board.launch_race(self.base_body())
        self.assertEqual(result["count"], 0)
        self.assertEqual(
            [item["error"] for item in result["items"]],
            ["Worker 启动能力不可用", "Worker 启动能力不可用"])


if __name__ == "__main__":
    unittest.main()
