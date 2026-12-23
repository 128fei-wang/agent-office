#!/usr/bin/env python3
"""Tests for the read-only delivery card aggregation backend (T96-3)."""
from __future__ import annotations

import copy
import http.client
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import delivery_card  # noqa: E402
import extension_runtime  # noqa: E402
from delivery_card import DeliveryCard, DeliveryCardError  # noqa: E402

BRIDGE = ROOT / "bridge.py"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"
DELIVERY_KEYS = {
    "target", "diff", "checks", "comments", "annotations", "verdicts",
    "rework", "evidence", "actions",
}
TARGET_KEYS = {
    "codeRunId", "workspaceId", "title", "agentKind", "model", "status",
    "branch", "worktree", "createdAt", "endedAt", "mainSessionId",
}
DIFF_KEYS = {
    "scope", "files", "filesChanged", "additions", "deletions", "truncated",
}
CHECKS_KEYS = {
    "commit", "pushedAt", "pushedRemote", "prUrl", "prWatch", "tests",
}
PR_WATCH_KEYS = {
    "id", "prUrl", "enabled", "lastActionAt", "lastActionInfo", "lastError",
}
REWORK_KEYS = {
    "attempts", "max", "history", "budgetTokens", "spentTokens",
    "escalated", "escalatedAt",
}
DEFAULT_REWORK = {
    "attempts": 0, "max": 3, "history": [], "budgetTokens": 0,
    "spentTokens": 0, "escalated": False, "escalatedAt": "",
}


class FakeWorkspaceError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400):
        self.code = code
        self.status = status
        super().__init__(message)


class FakeCodeWorkspaces:
    def __init__(self, runs=None, diffs=None, comments=None):
        self.runs = {row["id"]: dict(row) for row in (runs or [])}
        self.diffs = dict(diffs or {})
        self.comments = dict(comments or {})
        self.diff_calls = []
        self.comment_calls = []
        self.get_run_calls = []

    def get_run(self, run_id):
        self.get_run_calls.append(run_id)
        run = self.runs.get(run_id)
        if run is None:
            raise FakeWorkspaceError("run not found", "not_found", 404)
        return copy.deepcopy(run)

    def get_diff(self, run_id, scope="turn", **kwargs):
        self.diff_calls.append((run_id, scope))
        value = self.diffs.get((run_id, scope))
        if isinstance(value, Exception):
            raise value
        if value is None:
            return {
                "ok": True, "runId": run_id, "scope": scope,
                "stats": {
                    "files": [], "filesChanged": 0,
                    "additions": 0, "deletions": 0, "text": "",
                },
                "truncated": False,
            }
        return copy.deepcopy(value)

    def list_comments(self, run_id):
        self.comment_calls.append(run_id)
        value = self.comments.get(run_id)
        if isinstance(value, Exception):
            raise value
        if value is None:
            return []
        return copy.deepcopy(value)


class FakeOrchestration:
    def __init__(self, runs=None, tasks=None, dispatches=None, list_error=None):
        self.runs = [dict(row) for row in (runs or [])]
        self.tasks = [dict(row) for row in (tasks or [])]
        self.dispatches = [dict(row) for row in (dispatches or [])]
        self.list_error = list_error

    def list_runs(self):
        if self.list_error is not None:
            raise self.list_error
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


class FakePrWatches:
    def __init__(self, watches=None, error=None):
        self.watches = [dict(row) for row in (watches or [])]
        self.error = error

    def list_watches(self):
        if self.error is not None:
            raise self.error
        return [dict(row) for row in self.watches]


class FakeRework:
    def __init__(self, summary=None, error=None):
        self.summary = summary
        self.error = error
        self.calls = []

    def delivery_summary(self, code_run_id):
        self.calls.append(code_run_id)
        if self.error is not None:
            raise self.error
        return copy.deepcopy(self.summary)


def make_run(run_id="cr-1", **overrides):
    base = {
        "id": run_id,
        "workspaceId": "ws-1",
        "status": "done",
        "branch": "ao/" + run_id,
        "worktree": "/tmp/wt/" + run_id,
        "providerAgent": "claude",
        "model": "claude-sonnet-5-6",
        "prompt": "实现交付卡\n详细说明",
        "testCommand": "python3 -m unittest",
        "testOutput": "ok\n",
        "createdAt": "2026-12-20T10:00:00Z",
        "endedAt": "2026-12-20T10:05:00Z",
        "pushedAt": "",
        "pushedRemote": "",
        "prUrl": "",
        "mergeCommit": "",
        "checkpointCommit": "",
        "continuedBy": "",
        "mainSessionId": "",
        "reviewComments": [],
    }
    base.update(overrides)
    return base


def make_diff(files=None, files_changed=None, additions=0, deletions=0,
              truncated=False, scope="turn"):
    rows = list(files or [])
    if files_changed is None:
        files_changed = len(rows)
    return {
        "ok": True,
        "scope": scope,
        "stats": {
            "files": rows,
            "filesChanged": files_changed,
            "additions": additions,
            "deletions": deletions,
            "text": "",
        },
        "truncated": truncated,
    }


def make_watch(watch_id="pw-1", code_run_id="cr-1", **overrides):
    base = {
        "id": watch_id,
        "codeRunId": code_run_id,
        "runId": "orun-1",
        "prUrl": "https://github.com/o/r/pull/7",
        "enabled": True,
        "updatedAt": "2026-12-20T10:06:00Z",
        "lastActionAt": "2026-12-20T10:05:30Z",
        "lastActionInfo": {"kind": "checks_failed", "fingerprint": "fp-1"},
        "lastError": "",
    }
    base.update(overrides)
    return base


def structure_ok(testcase, payload):
    testcase.assertIs(payload.get("ok"), True)
    delivery = payload.get("delivery")
    testcase.assertIsInstance(delivery, dict)
    testcase.assertEqual(set(delivery.keys()), DELIVERY_KEYS)
    testcase.assertEqual(set(delivery["target"].keys()), TARGET_KEYS)
    testcase.assertEqual(set(delivery["diff"].keys()), DIFF_KEYS)
    testcase.assertEqual(set(delivery["checks"].keys()), CHECKS_KEYS)
    testcase.assertEqual(
        set(delivery["checks"]["tests"].keys()), {"command", "outputTail"})
    testcase.assertIsInstance(delivery["comments"], dict)
    testcase.assertEqual(
        set(delivery["comments"].keys()), {"total", "open", "sent"})
    testcase.assertEqual(set(delivery["annotations"].keys()), {"count"})
    testcase.assertIsInstance(delivery["verdicts"], list)
    testcase.assertEqual(set(delivery["rework"].keys()), REWORK_KEYS)
    testcase.assertIsInstance(delivery["evidence"], list)
    testcase.assertIsInstance(delivery["actions"], list)
    return delivery


class DeliveryCardAggregationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-delivery-card-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def write_annotations(self, session_id, rows):
        directory = self.state / "agent-sessions" / session_id
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "annotations.json").write_text(
            json.dumps({"version": 1, "annotations": rows}, ensure_ascii=False),
            encoding="utf-8")

    def test_full_delivery_and_chain_tail_resolution(self):
        session_id = "ags-aabbccdd"
        self.write_annotations(session_id, [
            {"id": "ann-000000000001", "file": "a.py", "line": 1,
             "body": "一", "status": "open"},
            {"id": "ann-000000000002", "file": "a.py", "line": 2,
             "body": "二", "status": "sent"},
            {"id": "ann-000000000003", "file": "b.py", "line": 3,
             "body": "三", "status": "resolved"},
        ])
        root = make_run(
            "cr-root", continuedBy="cr-child", workspaceId="ws-1",
            mainSessionId="ags-old-root", branch="ao/root",
            worktree="/tmp/wt/root", prUrl="https://github.com/o/r/pull/1",
            testCommand="root command", testOutput="root output",
            mergeCommit="root-merge", checkpointCommit="root-check",
            createdAt="2026-12-20T09:00:00Z",
            endedAt="2026-12-20T09:30:00Z")
        child = make_run(
            "cr-child", continuedBy="cr-grandchild", workspaceId="ws-1",
            status="running", branch="ao/child", worktree="/tmp/wt/child",
            createdAt="2026-12-20T09:40:00Z", endedAt="",
            prompt="Child prompt\nmore")
        grand = make_run(
            "cr-grandchild", continuedBy="", workspaceId="ws-1",
            status="review", branch="ao/grandchild",
            worktree="/tmp/wt/grandchild", agentKind="claude",
            model="claude-opus-5-6", mainSessionId=session_id,
            prompt="Grandchild prompt\nmore",
            testCommand="python3 -m unittest tests.test_delivery_card",
            testOutput="line-1\n" + ("x" * 5000) + "\nlast",
            pushedAt="2026-12-20T10:04:00Z",
            pushedRemote="origin", prUrl="https://github.com/o/r/pull/9",
            checkpointCommit="checkpoint-abc",
            createdAt="2026-12-20T09:50:00Z",
            endedAt="2026-12-20T10:05:00Z")
        workspaces = FakeCodeWorkspaces(
            runs=[root, child, grand],
            diffs={
                ("cr-grandchild", "turn"): make_diff(
                    files=[
                        {"path": "src/a.py", "additions": 3, "deletions": 1},
                        {"path": "src/b.py", "additions": 2, "deletions": 0},
                    ],
                    files_changed=2, additions=5, deletions=1,
                    truncated=True),
            },
            comments={
                "cr-grandchild": [
                    {"id": "c1", "deliveryStatus": "delivered"},
                    {"id": "c2", "deliveryStatus": "delivered"},
                    {"id": "c3", "deliveryStatus": "cancelled"},
                    {"id": "c4", "deliveryStatus": "queued"},
                ],
            },
        )
        orchestration = FakeOrchestration(
            runs=[{
                "id": "orun-1", "objective": "Run objective",
                "mainSessionId": session_id, "workspaceId": "ws-1",
            }],
            tasks=[{
                "id": "otask-1", "runId": "orun-1",
                "title": "实现交付卡后端",
            }],
            dispatches=[{
                "id": "disp-1", "taskId": "otask-1", "codeRunId": "cr-root",
                "agentName": "claude", "createdAt": "2026-12-20T09:00:00Z",
            }],
        )
        watches = FakePrWatches(watches=[
            make_watch("pw-root", code_run_id="cr-root",
                       prUrl="https://github.com/o/r/pull/1",
                       updatedAt="2026-12-20T12:00:00Z"),
            make_watch("pw-tail", code_run_id="cr-grandchild",
                       prUrl="https://github.com/o/r/pull/9",
                       lastActionInfo={"kind": "pr_ready"},
                       updatedAt="2026-12-20T10:06:00Z"),
        ])
        rework = FakeRework(summary={
            "attempts": 1, "max": 3,
            "history": [{"reason": "rework_requested", "at": "t1"}],
        })
        card = DeliveryCard(
            self.state, code_workspaces=workspaces,
            orchestration=orchestration, pr_watches=watches, rework=rework)
        payload = card.get("cr-root")
        delivery = structure_ok(self, payload)
        self.assertEqual(workspaces.get_run_calls,
                         ["cr-root", "cr-child", "cr-grandchild"])
        self.assertEqual(delivery["target"], {
            "codeRunId": "cr-grandchild",
            "workspaceId": "ws-1",
            "title": "实现交付卡后端",
            "agentKind": "claude",
            "model": "claude-opus-5-6",
            "status": "review",
            "branch": "ao/grandchild",
            "worktree": "/tmp/wt/grandchild",
            "createdAt": "2026-12-20T09:50:00Z",
            "endedAt": "2026-12-20T10:05:00Z",
            "mainSessionId": session_id,
        })
        self.assertEqual(delivery["diff"], {
            "scope": "turn",
            "files": ["src/a.py", "src/b.py"],
            "filesChanged": 2,
            "additions": 5,
            "deletions": 1,
            "truncated": True,
        })
        self.assertEqual(workspaces.diff_calls, [("cr-grandchild", "turn")])
        self.assertEqual(delivery["checks"]["commit"], "checkpoint-abc")
        self.assertEqual(delivery["checks"]["pushedAt"],
                         "2026-12-20T10:04:00Z")
        self.assertEqual(delivery["checks"]["pushedRemote"], "origin")
        self.assertEqual(delivery["checks"]["prUrl"],
                         "https://github.com/o/r/pull/9")
        self.assertEqual(delivery["checks"]["prWatch"], {
            "id": "pw-tail",
            "prUrl": "https://github.com/o/r/pull/9",
            "enabled": True,
            "lastActionAt": "2026-12-20T10:05:30Z",
            "lastActionInfo": {"kind": "pr_ready"},
            "lastError": "",
        })
        self.assertEqual(delivery["checks"]["tests"]["command"],
                         "python3 -m unittest tests.test_delivery_card")
        self.assertEqual(len(delivery["checks"]["tests"]["outputTail"]), 4000)
        self.assertTrue(delivery["checks"]["tests"]["outputTail"].endswith(
            "x" * 100 + "\nlast"))
        self.assertEqual(delivery["comments"],
                         {"total": 4, "open": 1, "sent": 2})
        self.assertEqual(delivery["annotations"], {"count": 3})
        self.assertEqual(delivery["verdicts"], [])
        self.assertEqual(delivery["rework"], {
            "attempts": 1, "max": 3,
            "history": [{"reason": "rework_requested", "at": "t1"}],
            "budgetTokens": 0, "spentTokens": 0,
            "escalated": False, "escalatedAt": "",
        })
        self.assertEqual(rework.calls, ["cr-root"])
        evidence = {row["id"]: row for row in delivery["evidence"]}
        self.assertEqual(set(evidence.keys()),
                         {"diff", "tests", "commit", "pr"})
        self.assertEqual(evidence["diff"]["value"], "2 个文件 +5 -1")
        self.assertEqual(
            evidence["tests"]["value"],
            "python3 -m unittest tests.test_delivery_card")
        self.assertEqual(evidence["commit"]["value"], "checkpoint-abc")
        self.assertEqual(evidence["pr"]["value"],
                         "https://github.com/o/r/pull/9")
        for row in delivery["evidence"]:
            self.assertEqual(set(row.keys()), {"id", "label", "value"})
            self.assertTrue(row["label"])
        self.assertEqual(delivery["actions"], [
            {"id": "copy_summary", "label": "复制摘要"},
            {"id": "open_worker", "label": "查看 Worker 详情"},
            {"id": "open_pr", "label": "打开 PR",
             "url": "https://github.com/o/r/pull/9"},
            {"id": "ai_review", "label": "AI 审阅"},
            {"id": "request_rework", "label": "发回返工"},
        ])

    def test_merge_commit_preferred_and_evidence_fallbacks(self):
        run = make_run(
            "cr-1", mergeCommit="abcdef1234567890",
            checkpointCommit="deadbeef", testCommand="", prUrl="",
            mainSessionId="")
        workspaces = FakeCodeWorkspaces(
            runs=[run],
            diffs={("cr-1", "turn"): make_diff(files=[], files_changed=0)},
        )
        card = DeliveryCard(self.state, code_workspaces=workspaces)
        delivery = structure_ok(self, card.get("cr-1"))
        self.assertEqual(delivery["checks"]["commit"], "abcdef1234567890")
        self.assertIsNone(delivery["checks"]["prWatch"])
        evidence = {row["id"]: row["value"] for row in delivery["evidence"]}
        self.assertEqual(evidence, {
            "diff": "0 个文件 +0 -0",
            "tests": "未记录测试命令",
            "commit": "abcdef1234567890",
            "pr": "未创建 PR",
        })
        self.assertEqual(delivery["actions"], [
            {"id": "copy_summary", "label": "复制摘要"},
            {"id": "open_worker", "label": "查看 Worker 详情"},
        ])
        self.assertEqual(delivery["annotations"], {"count": 0})

    def test_title_fallbacks(self):
        prompt_run = make_run("cr-prompt", providerAgent="", model="",
                              prompt="  第一行标题  \n第二行")
        card = DeliveryCard(
            self.state,
            code_workspaces=FakeCodeWorkspaces(runs=[prompt_run]))
        delivery = card.get("cr-prompt")["delivery"]
        self.assertEqual(delivery["target"]["title"], "第一行标题")
        self.assertEqual(delivery["target"]["agentKind"], "claude")
        self.assertEqual(delivery["target"]["model"], "")

        objective_run = make_run("cr-objective", prompt="")
        orchestration = FakeOrchestration(
            runs=[{"id": "orun-1", "objective": "目标描述",
                   "mainSessionId": "ags-1"}],
            tasks=[{"id": "otask-1", "runId": "orun-1", "title": ""}],
            dispatches=[{"id": "disp-1", "taskId": "otask-1",
                         "codeRunId": "cr-objective"}])
        card = DeliveryCard(
            self.state,
            code_workspaces=FakeCodeWorkspaces(runs=[objective_run]),
            orchestration=orchestration)
        delivery = card.get("cr-objective")["delivery"]
        self.assertEqual(delivery["target"]["title"], "目标描述")
        self.assertEqual(delivery["target"]["mainSessionId"], "ags-1")

        empty_run = make_run("cr-empty-id", prompt="")
        card = DeliveryCard(
            self.state,
            code_workspaces=FakeCodeWorkspaces(runs=[empty_run]))
        delivery = card.get("cr-empty-id")["delivery"]
        self.assertEqual(delivery["target"]["title"], "cr-empty-id")

        long_run = make_run("cr-long", prompt="标" * 200)
        card = DeliveryCard(
            self.state,
            code_workspaces=FakeCodeWorkspaces(runs=[long_run]))
        delivery = card.get("cr-long")["delivery"]
        self.assertEqual(len(delivery["target"]["title"]), 120)

    def test_diff_fallback_turn_to_uncommitted_and_truncation(self):
        run = make_run("cr-1")
        files = ["f%02d.py" % i for i in range(60)]
        workspaces = FakeCodeWorkspaces(
            runs=[run],
            diffs={
                ("cr-1", "turn"): make_diff(
                    files=[], files_changed=0, truncated=False),
                ("cr-1", "uncommitted"): make_diff(
                    files=files, files_changed=60, additions=9, deletions=4,
                    truncated=True),
            },
        )
        card = DeliveryCard(self.state, code_workspaces=workspaces)
        delivery = card.get("cr-1")["delivery"]
        self.assertEqual(workspaces.diff_calls,
                         [("cr-1", "turn"), ("cr-1", "uncommitted")])
        self.assertEqual(delivery["diff"], {
            "scope": "uncommitted",
            "files": files[:50],
            "filesChanged": 60,
            "additions": 9,
            "deletions": 4,
            "truncated": True,
        })

    def test_diff_fallback_error_keeps_attempted_scope(self):
        run = make_run("cr-1")
        workspaces = FakeCodeWorkspaces(
            runs=[run],
            diffs={
                ("cr-1", "turn"): make_diff(files=[]),
                ("cr-1", "uncommitted"): FakeWorkspaceError(
                    "worktree is missing", "worktree_missing", 409),
            },
        )
        card = DeliveryCard(self.state, code_workspaces=workspaces)
        delivery = card.get("cr-1")["delivery"]
        self.assertEqual(delivery["diff"], {
            "scope": "uncommitted",
            "files": [],
            "filesChanged": 0,
            "additions": 0,
            "deletions": 0,
            "truncated": False,
        })

        turn_error = FakeCodeWorkspaces(
            runs=[run],
            diffs={("cr-1", "turn"): RuntimeError("git exploded")})
        card = DeliveryCard(self.state, code_workspaces=turn_error)
        delivery = card.get("cr-1")["delivery"]
        self.assertEqual(delivery["diff"]["scope"], "turn")
        self.assertEqual(delivery["diff"]["filesChanged"], 0)
        self.assertEqual(turn_error.diff_calls, [("cr-1", "turn")])

    def test_pr_watch_matches_tail_and_takes_latest_updated(self):
        root = make_run("cr-root", continuedBy="cr-tail")
        tail = make_run("cr-tail")
        workspaces = FakeCodeWorkspaces(runs=[root, tail])
        watches = FakePrWatches(watches=[
            make_watch("pw-root-new", code_run_id="cr-root",
                       updatedAt="2026-12-20T18:00:00Z"),
            make_watch("pw-tail-old", code_run_id="cr-tail",
                       prUrl="https://github.com/o/r/pull/2",
                       updatedAt="2026-12-20T10:00:00Z",
                       lastActionAt=""),
            make_watch("pw-tail-new", code_run_id="cr-tail",
                       prUrl="https://github.com/o/r/pull/3",
                       enabled=False,
                       lastError="checks failing",
                       lastActionInfo={"kind": "checks_failed"},
                       updatedAt="2026-12-20T12:00:00Z"),
        ])
        card = DeliveryCard(
            self.state, code_workspaces=workspaces,
            pr_watches=lambda: watches)
        delivery = card.get("cr-root")["delivery"]
        self.assertEqual(delivery["checks"]["prWatch"], {
            "id": "pw-tail-new",
            "prUrl": "https://github.com/o/r/pull/3",
            "enabled": False,
            "lastActionAt": "2026-12-20T10:05:30Z",
            "lastActionInfo": {"kind": "checks_failed"},
            "lastError": "checks failing",
        })
        self.assertEqual(set(delivery["checks"]["prWatch"].keys()),
                         PR_WATCH_KEYS)

    def test_comment_counts_delivered_cancelled_queued(self):
        run = make_run("cr-1")
        workspaces = FakeCodeWorkspaces(
            runs=[run],
            comments={
                "cr-1": [
                    {"id": "c1", "deliveryStatus": "delivered"},
                    {"id": "c2", "deliveryStatus": "delivered"},
                    {"id": "c3", "deliveryStatus": "delivered"},
                    {"id": "c4", "deliveryStatus": "cancelled"},
                    {"id": "c5", "deliveryStatus": "queued"},
                    {"id": "c6", "deliveryStatus": "draft"},
                    {"id": "c7", "deliveryStatus": "failed"},
                ],
            },
        )
        card = DeliveryCard(self.state, code_workspaces=workspaces)
        delivery = card.get("cr-1")["delivery"]
        self.assertEqual(delivery["comments"],
                         {"total": 7, "open": 3, "sent": 3})

    def test_annotations_corrupt_missing_and_unsafe_session(self):
        for session_id, rows_payload in (
                ("ags-missing", None),
                ("ags-corrupt", "{not json"),
                ("ags-wrong", json.dumps({"version": 1, "annotations": {}}))):
            run = make_run("cr-" + session_id, mainSessionId=session_id)
            if rows_payload is not None:
                directory = self.state / "agent-sessions" / session_id
                directory.mkdir(parents=True, exist_ok=True)
                (directory / "annotations.json").write_text(
                    rows_payload, encoding="utf-8")
            card = DeliveryCard(
                self.state,
                code_workspaces=FakeCodeWorkspaces(runs=[run]))
            delivery = card.get("cr-" + session_id)["delivery"]
            self.assertEqual(delivery["annotations"], {"count": 0})

        unsafe = make_run("cr-unsafe", mainSessionId="../escape")
        card = DeliveryCard(
            self.state, code_workspaces=FakeCodeWorkspaces(runs=[unsafe]))
        self.assertEqual(card.get("cr-unsafe")["delivery"]["annotations"],
                         {"count": 0})

    def test_rework_summary_is_optional_and_bounded(self):
        run = make_run("cr-1")
        card = DeliveryCard(
            self.state, code_workspaces=FakeCodeWorkspaces(runs=[run]),
            rework=FakeRework(error=RuntimeError("rework offline")))
        delivery = structure_ok(self, card.get("cr-1"))
        self.assertEqual(delivery["verdicts"], [])
        self.assertEqual(delivery["rework"], DEFAULT_REWORK)
        self.assertEqual(
            [row["id"] for row in delivery["actions"]],
            ["copy_summary", "open_worker"])

        card = DeliveryCard(
            self.state, code_workspaces=FakeCodeWorkspaces(runs=[run]),
            rework=FakeRework(summary={
                "attempts": 2, "maxAttempts": 3,
                "history": [{"fromCodeRunId": "cr-1"}],
            }))
        delivery = card.get("cr-1")["delivery"]
        self.assertEqual(delivery["verdicts"], [])
        self.assertEqual(delivery["rework"], {
            "attempts": 2, "max": 3,
            "history": [{"fromCodeRunId": "cr-1"}],
            "budgetTokens": 0, "spentTokens": 0,
            "escalated": False, "escalatedAt": "",
        })
        self.assertEqual(
            [row["id"] for row in delivery["actions"]],
            ["copy_summary", "open_worker",
             "ai_review", "request_rework"])

        # A rework object without delivery_summary degrades to defaults.
        no_summary = DeliveryCard(
            self.state, code_workspaces=FakeCodeWorkspaces(runs=[run]),
            rework=object())
        delivery = structure_ok(self, no_summary.get("cr-1"))
        self.assertEqual(delivery["verdicts"], [])
        self.assertEqual(delivery["rework"], DEFAULT_REWORK)
        self.assertEqual(
            [row["id"] for row in delivery["actions"]],
            ["copy_summary", "open_worker"])

    def test_rework_verdicts_budget_escalation_and_actions(self):
        run = make_run("cr-1", prUrl="https://github.com/o/r/pull/5")
        verdicts = [
            {
                "id": "verdict-1", "verdict": "request_changes",
                "summary": "缺少边界测试",
                "findings": [{
                    "severity": "major", "file": "src/a.py",
                    "line": 3, "body": "请补充空输入测试",
                }],
                "provider": "p1", "model": "m1",
                "tokensIn": 10, "tokensOut": 20,
                "createdAt": "2026-12-20T11:00:00Z",
            },
        ]
        card = DeliveryCard(
            self.state, code_workspaces=FakeCodeWorkspaces(runs=[run]),
            rework=FakeRework(summary={
                "attempts": 3, "max": 3, "maxAttempts": 3,
                "budgetTokens": 200000, "spentTokens": 1500,
                "history": [{"fromCodeRunId": "cr-1",
                             "newCodeRunId": "cr-2"}],
                "verdicts": verdicts,
                "escalated": True,
                "escalatedAt": "2026-12-20T11:05:00Z",
            }))
        delivery = structure_ok(self, card.get("cr-1"))
        self.assertEqual(delivery["verdicts"], verdicts)
        self.assertEqual(delivery["rework"], {
            "attempts": 3, "max": 3,
            "history": [{"fromCodeRunId": "cr-1",
                         "newCodeRunId": "cr-2"}],
            "budgetTokens": 200000, "spentTokens": 1500,
            "escalated": True,
            "escalatedAt": "2026-12-20T11:05:00Z",
        })
        self.assertEqual(delivery["actions"], [
            {"id": "copy_summary", "label": "复制摘要"},
            {"id": "open_worker", "label": "查看 Worker 详情"},
            {"id": "open_pr", "label": "打开 PR",
             "url": "https://github.com/o/r/pull/5"},
            {"id": "ai_review", "label": "AI 审阅"},
            {"id": "request_rework", "label": "发回返工"},
        ])

    def test_rework_wrapped_summary_and_max_is_combined(self):
        run = make_run("cr-1")
        verdicts = [{"id": "verdict-1", "verdict": "approve"}]
        card = DeliveryCard(
            self.state, code_workspaces=FakeCodeWorkspaces(runs=[run]),
            rework=FakeRework(summary={"rework": {
                "attempts": 2, "max": 2, "maxAttempts": 5,
                "budgetTokens": 1000, "spentTokens": 250,
                "history": [], "verdicts": verdicts,
                "escalated": False, "escalatedAt": "",
            }}))
        delivery = structure_ok(self, card.get("cr-1"))
        self.assertEqual(delivery["verdicts"], verdicts)
        self.assertEqual(delivery["rework"], {
            "attempts": 2, "max": 5, "history": [],
            "budgetTokens": 1000, "spentTokens": 250,
            "escalated": False, "escalatedAt": "",
        })
        self.assertEqual(
            [row["id"] for row in delivery["actions"]],
            ["copy_summary", "open_worker",
             "ai_review", "request_rework"])

    def test_degradation_with_none_and_failing_dependencies(self):
        card = DeliveryCard(self.state)
        payload = card.get("cr-ghost")
        delivery = structure_ok(self, payload)
        self.assertEqual(delivery["target"]["codeRunId"], "cr-ghost")
        self.assertEqual(delivery["target"]["title"], "cr-ghost")
        self.assertEqual(delivery["target"]["agentKind"], "claude")
        self.assertEqual(delivery["diff"], {
            "scope": "turn", "files": [], "filesChanged": 0,
            "additions": 0, "deletions": 0, "truncated": False,
        })
        self.assertEqual(delivery["checks"], {
            "commit": "", "pushedAt": "", "pushedRemote": "", "prUrl": "",
            "prWatch": None,
            "tests": {"command": "", "outputTail": ""},
        })
        self.assertEqual(delivery["comments"],
                         {"total": 0, "open": 0, "sent": 0})
        self.assertEqual(delivery["annotations"], {"count": 0})
        self.assertEqual(delivery["verdicts"], [])
        self.assertEqual(delivery["rework"], DEFAULT_REWORK)
        self.assertEqual(
            [row["id"] for row in delivery["evidence"]],
            ["diff", "tests", "commit", "pr"])
        self.assertEqual(
            [row["id"] for row in delivery["actions"]],
            ["copy_summary", "open_worker"])

        class RaisingWorkspaces:
            def get_run(self, run_id):
                raise RuntimeError("store offline")

            def get_diff(self, run_id, scope="turn", **kwargs):
                raise RuntimeError("diff offline")

            def list_comments(self, run_id):
                raise RuntimeError("comments offline")

        orchestration = FakeOrchestration(
            list_error=RuntimeError("orchestration offline"))
        watches = FakePrWatches(error=RuntimeError("pr watch offline"))
        card = DeliveryCard(
            self.state, code_workspaces=RaisingWorkspaces(),
            orchestration=orchestration, pr_watches=watches,
            rework=FakeRework(error=RuntimeError("rework offline")))
        delivery = structure_ok(self, card.get("cr-ghost"))
        self.assertEqual(delivery["target"]["codeRunId"], "cr-ghost")
        self.assertIsNone(delivery["checks"]["prWatch"])
        self.assertEqual(delivery["diff"]["filesChanged"], 0)

    def test_errors_missing_id_unknown_run_and_cycles(self):
        card = DeliveryCard(
            self.state,
            code_workspaces=FakeCodeWorkspaces(runs=[make_run("cr-1")]))
        for bad in (None, "", "   "):
            with self.assertRaises(DeliveryCardError) as ctx:
                card.get(bad)
            self.assertEqual(ctx.exception.code, "bad_request")
            self.assertEqual(ctx.exception.status, 400)

        with self.assertRaises(DeliveryCardError) as ctx:
            card.get("cr-unknown")
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertEqual(ctx.exception.status, 404)

        class NotFoundError(RuntimeError):
            code = "not_found"
            status = 404

        class NotFoundStore:
            def get_run(self, run_id):
                raise NotFoundError("run not found")

        with self.assertRaises(DeliveryCardError) as ctx:
            DeliveryCard(self.state, code_workspaces=NotFoundStore()).get(
                "cr-x")
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertEqual(ctx.exception.status, 404)

        cycle_runs = [
            make_run("cr-a", continuedBy="cr-b"),
            make_run("cr-b", continuedBy="cr-c"),
            make_run("cr-c", continuedBy="cr-a"),
        ]
        self_cycle = make_run("cr-self", continuedBy="cr-self")
        workspaces = FakeCodeWorkspaces(runs=cycle_runs + [self_cycle])
        card = DeliveryCard(self.state, code_workspaces=workspaces)
        delivery = card.get("cr-a")["delivery"]
        self.assertEqual(delivery["target"]["codeRunId"], "cr-c")
        self.assertEqual(len(workspaces.get_run_calls), 3)
        self_loop = card.get("cr-self")["delivery"]
        self.assertEqual(self_loop["target"]["codeRunId"], "cr-self")

    def test_continuation_chain_is_capped_at_twenty_hops(self):
        runs = []
        for index in range(25):
            successor = "cr-%02d" % (index + 1) if index < 24 else ""
            runs.append(make_run("cr-%02d" % index, continuedBy=successor))
        workspaces = FakeCodeWorkspaces(runs=runs)
        card = DeliveryCard(self.state, code_workspaces=workspaces)
        delivery = card.get("cr-00")["delivery"]
        self.assertEqual(delivery["target"]["codeRunId"], "cr-20")
        self.assertEqual(len(workspaces.get_run_calls), 21)


class FakeHandler:
    def __init__(self):
        self.browser = True
        self.response = None

    def send_json(self, payload, status=200):
        self.response = (payload, status)


class DeliveryRuntimeRouteTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-delivery-route-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def build_runtime(self, workspaces=None):
        return extension_runtime.ExtensionRuntime(
            self.state, object(), runtime=object(), orchestration=None,
            workspaces=workspaces, pr_watches=None, radar=object())

    def call(self, runtime, method, path, qs=None, body=None):
        handler = FakeHandler()
        runtime.handle(handler, method, path, qs or {}, body,
                       redact=lambda value, _secrets: value)
        return handler.response

    def test_delivery_route_success_and_error_mapping(self):
        run = make_run("cr-1")
        runtime = self.build_runtime(
            FakeCodeWorkspaces(runs=[run]))
        self.assertTrue(runtime.handles(
            "GET", "/extensions/workbench/delivery"))
        payload, status = self.call(
            runtime, "GET", "/extensions/workbench/delivery",
            qs={"codeRunId": ["cr-1"]})
        self.assertEqual(status, 200)
        self.assertIs(payload.get("ok"), True)
        self.assertEqual(payload["delivery"]["target"]["codeRunId"], "cr-1")

        payload, status = self.call(
            runtime, "GET", "/extensions/workbench/delivery")
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "bad_request")

        payload, status = self.call(
            runtime, "GET", "/extensions/workbench/delivery",
            qs={"codeRunId": ["cr-missing"]})
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "not_found")

        payload, status = self.call(
            runtime, "POST", "/extensions/workbench/delivery",
            body={})
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")

    def test_delivery_unknown_exception_is_chinese_500(self):
        class BrokenCard:
            def get(self, code_run_id):
                raise RuntimeError("unexpected")

        runtime = self.build_runtime()
        runtime.delivery_card = BrokenCard()
        payload, status = self.call(
            runtime, "GET", "/extensions/workbench/delivery",
            qs={"codeRunId": ["cr-1"]})
        self.assertEqual(status, 500)
        self.assertEqual(payload["code"], "delivery_failed")
        self.assertRegex(payload["error"], r"[\u4e00-\u9fff]")


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class DeliveryBridgeHttpTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(
            prefix="ao-delivery-bridge-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.session_token = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session_token + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        self.providers = self.state / "providers.json"
        self.providers.write_text("{}", encoding="utf-8")
        self.providers.chmod(0o600)
        self.port = free_port()
        self.proc = None
        self.log = self.root / "bridge.log"
        self.start_bridge()

    def env(self):
        env = {}
        for key, value in os.environ.items():
            if any(key.startswith(prefix) for prefix in (
                    "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_",
                    "GOOGLE_", "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_",
                    "DOUBAO_", "ARK_", "WORKBUDDY_", "OLLAMA_")):
                continue
            env[key] = value
        env.update({
            "HOME": str(self.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.providers),
            "AGENT_OFFICE_BRIDGE_URL": "http://127.0.0.1:%d" % self.port,
            "AO_PR_WATCH_AUTOPOLL": "0",
            "PATH": "/usr/bin:/bin",
        })
        return env

    def start_bridge(self):
        with self.log.open("ab") as handle:
            self.proc = subprocess.Popen(
                [sys.executable, "-B", "-I", str(BRIDGE),
                 "--port", str(self.port)],
                cwd=str(self.root), env=self.env(),
                stdout=handle, stderr=subprocess.STDOUT)
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                status, _ = self.request(
                    "/health", session=False, origin=None)
                if status == 200:
                    return
            except Exception:
                pass
            time.sleep(0.05)
        self.fail("bridge did not start: " + self.log.read_text(
            encoding="utf-8", errors="replace")[-1000:])

    def tearDown(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self.proc = None
        time.sleep(0.2)
        self.tmp.cleanup()

    def request(self, path, method="GET", body=None, session=True,
                origin=DEFAULT_ORIGIN):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"}
        if session:
            headers["X-Agent-Office-Session"] = self.session_token
        if origin:
            headers["Origin"] = origin
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else None
            return resp.status, payload
        finally:
            conn.close()

    def test_real_bridge_delivery_route(self):
        status, _ = self.request(
            "/extensions/workbench/delivery?codeRunId=cr-x",
            session=False)
        self.assertEqual(status, 401)

        status, payload = self.request("/extensions/workbench/delivery")
        self.assertEqual(status, 400)
        self.assertEqual(payload.get("code"), "bad_request")
        self.assertEqual(payload.get("error"), "codeRunId is required")

        status, payload = self.request(
            "/extensions/workbench/delivery?codeRunId=cr-missing")
        self.assertEqual(status, 404)
        self.assertEqual(payload.get("code"), "not_found")

        status, payload = self.request(
            "/extensions/workbench/delivery?codeRunId=cr-missing", "POST",
            {})
        self.assertEqual(status, 405)
        self.assertEqual(payload.get("code"), "method_not_allowed")


if __name__ == "__main__":
    unittest.main()
