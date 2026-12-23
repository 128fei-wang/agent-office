#!/usr/bin/env python3
"""Tests for the unified read-only Needs You backend (T95-1)."""
from __future__ import annotations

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

import agent_chat  # noqa: E402
import extension_runtime  # noqa: E402
import needs_you  # noqa: E402

BRIDGE = ROOT / "bridge.py"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"
ITEM_KEYS = {
    "id", "kind", "source", "workspaceId", "title", "detail",
    "createdAt", "actions", "risk", "options", "deepLink",
}


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class FakeAgentChat:
    def __init__(self, items=None, error=None):
        self.items = list(items or [])
        self.error = error

    def pending_permission_items(self):
        if self.error is not None:
            raise self.error
        return list(self.items)


class FakeOrchestration:
    def __init__(self, runs=None, gates=None, tasks=None,
                 list_error=None, gates_error=None, tasks_error=None):
        self.runs = list(runs or [])
        self.gates = dict(gates or {})
        self.tasks = dict(tasks or {})
        self.list_error = list_error
        self.gates_error = gates_error
        self.tasks_error = tasks_error

    def list_runs(self):
        if self.list_error is not None:
            raise self.list_error
        return list(self.runs)

    def list_gates(self, run_id):
        if self.gates_error is not None:
            raise self.gates_error
        return list(self.gates.get(run_id) or [])

    def tasks_for_run(self, run_id):
        if self.tasks_error is not None:
            raise self.tasks_error
        return list(self.tasks.get(run_id) or [])


class FakeWorkflows:
    def __init__(self, asks=None, error=None):
        self.asks = list(asks or [])
        self.error = error
        self.status_args = []

    def list_asks(self, status="pending"):
        self.status_args.append(status)
        if self.error is not None:
            raise self.error
        # Intentionally return all rows; the collector must keep only pending.
        return list(self.asks)


class FakeRework:
    def __init__(self, rows=None, error=None):
        self.rows = list(rows or [])
        self.error = error
        self.calls = 0

    def escalations(self):
        self.calls += 1
        if self.error is not None:
            raise self.error
        return list(self.rows)


class NeedsYouCollectorTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-needs-you-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def full_fixture(self):
        permission = {
            "sessionId": "ags-aaaa1111",
            "sessionTitle": "主会话",
            "workspaceId": "ws-1",
            "requestId": "req-1",
            "toolName": "Bash",
            "description": "执行命令",
            "risk": "high",
            "allowedScopes": ["once", "session"],
            "resourceLabel": "Bash · echo hi",
            "input": "{\"command\": \"echo hi\"}",
            "createdAt": "2026-12-22T10:00:05Z",
        }
        runs = [
            {"id": "run-1", "workspaceId": "ws-1", "removed": False},
            {"id": "run-removed", "workspaceId": "ws-1", "removed": True},
        ]
        gates = {
            "run-1": [
                {
                    "id": "gate-1", "runId": "run-1", "taskId": "task-1",
                    "dispatchId": "", "kind": "question", "status": "open",
                    "question": "是否继续？", "options": ["继续", "停止"],
                    "agentName": "worker-a",
                    "createdAt": "2026-12-22T10:00:06Z",
                },
                {
                    "id": "gate-2", "runId": "run-1", "taskId": "task-3",
                    "dispatchId": "disp-gate-wait", "kind": "question",
                    "status": "open", "question": "选择方案",
                    "options": ["A", "B"], "agentName": "worker-b",
                    "createdAt": "2026-12-22T10:00:04Z",
                },
                {
                    "id": "gate-3", "runId": "run-1", "taskId": "task-1",
                    "dispatchId": "", "kind": "question",
                    "status": "resolved", "resolution": "已处理",
                    "question": "已解决", "options": [],
                    "agentName": "worker-a",
                    "createdAt": "2026-12-22T10:00:07Z",
                },
            ],
            "run-removed": [
                {
                    "id": "gate-removed", "runId": "run-removed",
                    "taskId": "task-x", "status": "open",
                    "question": "不应出现", "options": [],
                    "agentName": "worker-x",
                    "createdAt": "2026-12-22T10:00:10Z",
                },
            ],
        }
        tasks = {
            "run-1": [
                {
                    "id": "task-1", "runId": "run-1", "title": "实现接口",
                    "status": "running",
                    "dispatches": [{
                        "id": "disp-fail", "runId": "run-1",
                        "taskId": "task-1", "status": "failed",
                        "agentName": "worker-a", "error": "测试失败",
                        "failedStage": "tests",
                        "createdAt": "2026-12-22T10:00:01Z",
                        "updatedAt": "2026-12-22T10:00:08Z",
                        "endedAt": "2026-12-22T10:00:08Z",
                    }],
                },
                {
                    "id": "task-2", "runId": "run-1", "title": "等待任务",
                    "status": "running",
                    "dispatches": [{
                        "id": "disp-wait", "runId": "run-1",
                        "taskId": "task-2", "status": "waiting_human",
                        "agentName": "worker-c",
                        "createdAt": "2026-12-22T10:00:00Z",
                        "updatedAt": "2026-12-22T10:00:03Z",
                    }],
                },
                {
                    "id": "task-3", "runId": "run-1", "title": "已提问任务",
                    "status": "waiting", "gateOpen": True,
                    "dispatches": [{
                        "id": "disp-gate-wait", "runId": "run-1",
                        "taskId": "task-3", "status": "waiting_human",
                        "agentName": "worker-b",
                        "updatedAt": "2026-12-22T10:00:02Z",
                    }],
                },
            ],
        }
        asks = [
            {
                "id": "ask-1", "runId": "wfrun-1", "workflowId": "wf-1",
                "workflowName": "发布流程", "stepId": "approve",
                "question": "确认发布？", "options": ["是", "否"],
                "status": "pending",
                "createdAt": "2026-12-22T10:00:09Z",
            },
            {
                "id": "ask-2", "runId": "wfrun-2", "workflowId": "wf-2",
                "workflowName": "部署流程", "stepId": "confirm",
                "question": "确认部署？", "options": ["继续"],
                "status": "pending",
                "createdAt": "2026-12-22T10:00:04Z",
            },
            {
                "id": "ask-3", "runId": "wfrun-3", "workflowId": "wf-3",
                "workflowName": "已答流程", "stepId": "done",
                "question": "已回答", "options": [],
                "status": "answered",
                "createdAt": "2026-12-22T10:00:00Z",
            },
        ]
        return (
            FakeAgentChat([permission]),
            FakeOrchestration(runs=runs, gates=gates, tasks=tasks),
            FakeWorkflows(asks=asks),
        )

    def test_collects_all_sources_with_stable_schema_and_order(self):
        chat, orch, workflows = self.full_fixture()
        collector = needs_you.NeedsYouCollector(
            self.state, orchestration=orch, workflows=workflows,
            agent_chat_module=chat)
        result = collector.collect()

        self.assertTrue(result["ok"])
        self.assertRegex(
            result["generatedAt"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        items = result["items"]
        self.assertEqual(len(items), 7)
        expected_ids = [
            "workflow_ask:ask-1",
            "dispatch_failed:disp-fail",
            "gate:gate-1",
            "permission:ags-aaaa1111:req-1",
            "workflow_ask:ask-2",
            "gate:gate-2",
            "dispatch_waiting:disp-wait",
        ]
        self.assertEqual([row["id"] for row in items], expected_ids)
        for row in items:
            self.assertTrue(ITEM_KEYS.issubset(row.keys()))
        self.assertEqual(result["counts"], {
            "total": 7,
            "byKind": {
                "permission": 1,
                "gate": 2,
                "dispatch_failed": 1,
                "dispatch_waiting": 1,
                "workflow_ask": 2,
            },
        })
        self.assertEqual(workflows.status_args, ["pending"])
        self.assertNotIn("gate:gate-3", [row["id"] for row in items])
        self.assertNotIn("gate:gate-removed", [row["id"] for row in items])
        self.assertNotIn("dispatch_waiting:disp-gate-wait",
                         [row["id"] for row in items])

        by_id = {row["id"]: row for row in items}
        perm = by_id["permission:ags-aaaa1111:req-1"]
        self.assertEqual(perm["kind"], "permission")
        self.assertEqual(perm["source"], "main_session")
        self.assertEqual(perm["workspaceId"], "ws-1")
        self.assertEqual(perm["title"], "主会话需要确认：Bash")
        self.assertEqual(perm["detail"], "执行命令")
        self.assertEqual(perm["createdAt"], "2026-12-22T10:00:05Z")
        self.assertEqual(perm["actions"], [{"id": "open", "label": "去处理"}])
        self.assertEqual(perm["risk"], "high")
        self.assertEqual(perm["options"], [])
        self.assertEqual(perm["deepLink"], {
            "view": "main", "sessionId": "ags-aaaa1111",
            "requestId": "req-1",
        })

        gate1 = by_id["gate:gate-1"]
        self.assertEqual(gate1["kind"], "gate")
        self.assertEqual(gate1["source"], "orchestration")
        self.assertEqual(gate1["workspaceId"], "ws-1")
        self.assertEqual(gate1["title"], "Worker 提问：实现接口")
        self.assertEqual(gate1["detail"], "是否继续？")
        self.assertEqual(gate1["options"], ["继续", "停止"])
        self.assertEqual(gate1["risk"], "medium")
        self.assertEqual(gate1["actions"], [{"id": "answer", "label": "回答"}])
        self.assertEqual(gate1["deepLink"], {
            "view": "worktrees", "runId": "run-1", "taskId": "task-1",
            "dispatchId": "", "gateId": "gate-1",
        })

        failed = by_id["dispatch_failed:disp-fail"]
        self.assertEqual(failed["kind"], "dispatch_failed")
        self.assertEqual(failed["title"], "Worker 失败：实现接口")
        self.assertEqual(failed["detail"], "测试失败")
        self.assertEqual(failed["createdAt"], "2026-12-22T10:00:08Z")
        self.assertEqual(failed["actions"],
                         [{"id": "inspect", "label": "查看 Worker"}])
        self.assertEqual(failed["deepLink"], {
            "view": "worktrees", "runId": "run-1", "taskId": "task-1",
            "dispatchId": "disp-fail",
        })

        waiting = by_id["dispatch_waiting:disp-wait"]
        self.assertEqual(waiting["kind"], "dispatch_waiting")
        self.assertEqual(waiting["title"], "Worker 等待：等待任务")
        self.assertEqual(waiting["detail"], "waiting_human")
        self.assertEqual(waiting["createdAt"], "2026-12-22T10:00:03Z")
        self.assertEqual(waiting["deepLink"], {
            "view": "worktrees", "runId": "run-1", "taskId": "task-2",
            "dispatchId": "disp-wait",
        })

        ask1 = by_id["workflow_ask:ask-1"]
        self.assertEqual(ask1["kind"], "workflow_ask")
        self.assertEqual(ask1["source"], "workflows")
        self.assertEqual(ask1["workspaceId"], "")
        self.assertEqual(ask1["title"], "工作流需要回答：发布流程")
        self.assertEqual(ask1["detail"], "确认发布？")
        self.assertEqual(ask1["options"], ["是", "否"])
        self.assertEqual(ask1["actions"], [{"id": "answer", "label": "回答"}])
        self.assertEqual(ask1["deepLink"], {
            "view": "workflows", "workflowRunId": "wfrun-1",
            "stepId": "approve", "workflowId": "wf-1",
        })

    def test_latest_failed_dispatch_only_and_cancelled_tasks_skipped(self):
        runs = [{"id": "run-1", "workspaceId": "ws-1"}]
        tasks = {
            "run-1": [
                {
                    "id": "task-1", "runId": "run-1", "title": "重试任务",
                    "status": "running",
                    "dispatches": [
                        {
                            "id": "disp-old", "taskId": "task-1",
                            "status": "failed", "error": "旧错误",
                            "createdAt": "2026-12-22T09:00:00Z",
                            "endedAt": "2026-12-22T09:00:01Z",
                        },
                        {
                            "id": "disp-new", "taskId": "task-1",
                            "status": "error", "error": "新错误",
                            "failedStage": "worker_start",
                            "createdAt": "2026-12-22T09:05:00Z",
                            "endedAt": "2026-12-22T09:05:01Z",
                        },
                    ],
                },
                {
                    "id": "task-2", "runId": "run-1", "title": "取消任务",
                    "status": "cancelled",
                    "dispatches": [{
                        "id": "disp-cancelled", "taskId": "task-2",
                        "status": "failed", "error": "不应出现",
                        "endedAt": "2026-12-22T09:09:00Z",
                    }],
                },
                {
                    "id": "task-3", "runId": "run-1", "title": "已取消任务",
                    "status": "canceled",
                    "dispatches": [{
                        "id": "disp-canceled", "taskId": "task-3",
                        "status": "failed", "error": "也不应出现",
                        "endedAt": "2026-12-22T09:08:00Z",
                    }],
                },
            ],
        }
        collector = needs_you.NeedsYouCollector(
            self.state,
            orchestration=FakeOrchestration(
                runs=runs, tasks=tasks),
            workflows=FakeWorkflows(),
            agent_chat_module=FakeAgentChat())
        items = collector.collect()["items"]
        self.assertEqual([row["id"] for row in items],
                         ["dispatch_failed:disp-new"])
        self.assertEqual(items[0]["detail"], "新错误")
        self.assertEqual(items[0]["createdAt"], "2026-12-22T09:05:01Z")

    def test_waiting_queued_rules_and_open_gate_dedup(self):
        runs = [{"id": "run-1", "workspaceId": "ws-2"}]
        gates = {"run-1": [{
            "id": "gate-a", "runId": "run-1", "taskId": "task-g",
            "dispatchId": "disp-linked", "status": "open",
            "question": "确认？", "options": [], "agentName": "worker",
            "createdAt": "2026-12-22T10:00:00Z",
        }]}
        tasks = {
            "run-1": [
                {
                    "id": "task-q", "title": "普通排队", "status": "ready",
                    "dispatches": [{
                        "id": "disp-queued", "taskId": "task-q",
                        "status": "queued", "queueReason": "slot_busy",
                        "updatedAt": "2026-12-22T10:00:01Z",
                    }],
                },
                {
                    "id": "task-q2", "title": "人工排队", "status": "ready",
                    "dispatches": [{
                        "id": "disp-queued-human", "taskId": "task-q2",
                        "status": "queued", "waitingOnHuman": True,
                        "updatedAt": "2026-12-22T10:00:02Z",
                    }],
                },
                {
                    "id": "task-g", "title": "有 Gate", "status": "waiting",
                    "gateOpen": True,
                    "dispatches": [{
                        "id": "disp-linked", "taskId": "task-g",
                        "status": "waiting_human",
                        "updatedAt": "2026-12-22T10:00:03Z",
                    }],
                },
            ],
        }
        collector = needs_you.NeedsYouCollector(
            self.state,
            orchestration=FakeOrchestration(
                runs=runs, gates=gates, tasks=tasks))
        ids = [row["id"] for row in collector.collect()["items"]]
        self.assertIn("gate:gate-a", ids)
        self.assertIn("dispatch_waiting:disp-queued-human", ids)
        self.assertNotIn("dispatch_waiting:disp-queued", ids)
        self.assertNotIn("dispatch_waiting:disp-linked", ids)

    def test_rework_exhausted_escalation_source(self):
        chat, orch, workflows = self.full_fixture()
        rework = FakeRework(rows=[{
            "chainId": "cr-root-1",
            "codeRunId": "cr-tail-1",
            "attempts": 3,
            "maxAttempts": 3,
            "budgetTokens": 200000,
            "spentTokens": 1234,
            "reason": "rework_limit_reached",
            "escalatedAt": "2026-12-22T10:00:11Z",
        }])
        collector = needs_you.NeedsYouCollector(
            self.state, orchestration=orch, workflows=workflows,
            agent_chat_module=chat, rework=rework)
        result = collector.collect()
        self.assertTrue(result["ok"])
        self.assertEqual(result["counts"]["byKind"]["rework_exhausted"], 1)
        self.assertEqual(result["counts"]["total"], 8)
        items = [row for row in result["items"]
                 if row["kind"] == "rework_exhausted"]
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertTrue(ITEM_KEYS.issubset(item.keys()))
        self.assertEqual(item["id"], "rework:cr-root-1")
        self.assertEqual(item["source"], "rework")
        self.assertEqual(item["workspaceId"], "")
        self.assertEqual(item["title"], "返工升级：返工已达上限")
        self.assertEqual(
            item["detail"],
            "已自动返工 3/3 次 · 原因：返工次数达上限 · "
            "已用 1234/200000 tokens")
        self.assertEqual(item["createdAt"], "2026-12-22T10:00:11Z")
        self.assertEqual(item["actions"],
                         [{"id": "view", "label": "查看交付卡"}])
        self.assertEqual(item["risk"], "medium")
        self.assertEqual(item["options"], [])
        self.assertEqual(item["deepLink"], {
            "view": "worktrees",
            "codeRunId": "cr-tail-1",
            "open": "delivery",
        })
        self.assertEqual(rework.calls, 1)

    def test_rework_budget_reason_title_truncation_and_bad_rows(self):
        rework = FakeRework(rows=[
            "not-a-dict",
            {"codeRunId": "cr-no-chain"},
            {
                "chainId": "cr-root-2",
                "codeRunId": "cr-tail-2",
                "title": "实现" + "长" * 200,
                "attempts": 2,
                "maxAttempts": 3,
                "budgetTokens": 500,
                "spentTokens": 500,
                "reason": "rework_budget_exhausted",
                "escalatedAt": "2026-12-22T11:00:00Z",
            },
            {
                "chainId": "cr-root-3",
                "codeRunId": "",
                "attempts": 1,
                "maxAttempts": 2,
                "budgetTokens": 100,
                "spentTokens": 10,
                "reason": "unknown_reason",
                "escalatedAt": "2026-12-22T10:30:00Z",
            },
        ])
        result = needs_you.NeedsYouCollector(
            self.state, rework=rework).collect()
        items = result["items"]
        self.assertEqual(len(items), 2)
        self.assertEqual(result["counts"]["byKind"],
                         {"rework_exhausted": 2})
        by_id = {row["id"]: row for row in items}
        budget = by_id["rework:cr-root-2"]
        self.assertTrue(budget["title"].startswith("返工升级：实现"))
        self.assertEqual(len(budget["title"]), 120)
        self.assertEqual(
            budget["detail"],
            "已自动返工 2/3 次 · 原因：token 预算耗尽 · "
            "已用 500/500 tokens")
        self.assertEqual(budget["deepLink"]["codeRunId"], "cr-tail-2")
        fallback = by_id["rework:cr-root-3"]
        self.assertEqual(fallback["title"], "返工升级：返工已达上限")
        self.assertEqual(
            fallback["detail"],
            "已自动返工 1/2 次 · 原因：返工次数达上限 · "
            "已用 10/100 tokens")
        self.assertEqual(fallback["deepLink"], {
            "view": "worktrees",
            "codeRunId": "cr-root-3",
            "open": "delivery",
        })

    def test_rework_source_fault_tolerance_and_optional(self):
        runs = [{"id": "run-1", "workspaceId": "ws-1"}]
        gates = {"run-1": [{
            "id": "gate-1", "runId": "run-1", "taskId": "task-1",
            "status": "open", "question": "问题", "options": [],
            "agentName": "worker", "createdAt": "2026-12-22T10:00:00Z",
        }]}
        asks = [{
            "id": "ask-1", "runId": "wfrun-1", "workflowId": "wf-1",
            "workflowName": "流程", "stepId": "step", "question": "问？",
            "options": [], "status": "pending",
            "createdAt": "2026-12-22T10:00:01Z",
        }]

        def build(rework):
            return needs_you.NeedsYouCollector(
                self.state,
                orchestration=FakeOrchestration(runs=runs, gates=gates),
                workflows=FakeWorkflows(asks=asks),
                agent_chat_module=FakeAgentChat(),
                rework=rework,
            ).collect()

        baseline_ids = ["gate:gate-1", "workflow_ask:ask-1"]
        for rework in (
                None,
                FakeRework(error=RuntimeError("rework down")),
                object()):
            result = build(rework)
            self.assertTrue(result["ok"])
            self.assertEqual(
                sorted(row["id"] for row in result["items"]),
                baseline_ids)
            self.assertEqual(result["counts"]["total"], 2)
            self.assertNotIn("rework_exhausted",
                             result["counts"]["byKind"])

    def test_fault_tolerance_empty_and_read_only(self):
        # One source raising still returns the others.
        runs = [{"id": "run-1", "workspaceId": "ws-1"}]
        gates = {"run-1": [{
            "id": "gate-1", "runId": "run-1", "taskId": "task-1",
            "status": "open", "question": "问题", "options": [],
            "agentName": "worker", "createdAt": "2026-12-22T10:00:00Z",
        }]}
        asks = [{
            "id": "ask-1", "runId": "wfrun-1", "workflowId": "wf-1",
            "workflowName": "流程", "stepId": "step", "question": "问？",
            "options": [], "status": "pending",
            "createdAt": "2026-12-22T10:00:01Z",
        }]
        partial = needs_you.NeedsYouCollector(
            self.state,
            orchestration=FakeOrchestration(runs=runs, gates=gates),
            workflows=FakeWorkflows(asks=asks),
            agent_chat_module=FakeAgentChat(
                error=RuntimeError("permission source down")),
        ).collect()
        self.assertTrue(partial["ok"])
        self.assertEqual(
            sorted(row["id"] for row in partial["items"]),
            ["gate:gate-1", "workflow_ask:ask-1"])
        self.assertEqual(partial["counts"]["total"], 2)

        all_broken = needs_you.NeedsYouCollector(
            self.state,
            orchestration=FakeOrchestration(
                list_error=RuntimeError("orchestration down")),
            workflows=FakeWorkflows(error=RuntimeError("workflows down")),
            agent_chat_module=FakeAgentChat(
                error=RuntimeError("permission down")),
        ).collect()
        self.assertTrue(all_broken["ok"])
        self.assertEqual(all_broken["items"], [])
        self.assertEqual(all_broken["counts"], {"total": 0, "byKind": {}})

        # Dependencies omitted entirely still return an empty structure.
        none_deps = needs_you.NeedsYouCollector(self.state).collect()
        self.assertTrue(none_deps["ok"])
        self.assertEqual(none_deps["items"], [])
        self.assertEqual(none_deps["counts"], {"total": 0, "byKind": {}})

        empty = needs_you.NeedsYouCollector(
            self.state,
            orchestration=FakeOrchestration(),
            workflows=FakeWorkflows(),
            agent_chat_module=FakeAgentChat(),
        ).collect()
        self.assertEqual(empty["items"], [])
        self.assertEqual(empty["counts"]["total"], 0)

        # Read-only: state directory listing and contents stay unchanged.
        (self.state / "sentinel.txt").write_text("do not touch", encoding="utf-8")
        nested = self.state / "nested"
        nested.mkdir()
        (nested / "data.json").write_text('{"a": 1}', encoding="utf-8")

        def snapshot():
            rows = []
            for path in sorted(self.state.rglob("*")):
                rel = str(path.relative_to(self.state))
                if path.is_dir():
                    rows.append((rel, "dir"))
                else:
                    rows.append((rel, "file", path.read_bytes()))
            return rows

        before = snapshot()
        chat, orch, workflows = self.full_fixture()
        needs_you.NeedsYouCollector(
            self.state, orchestration=orch, workflows=workflows,
            agent_chat_module=chat).collect()
        self.assertEqual(snapshot(), before)

    def test_extension_runtime_route_methods_and_unavailable(self):
        runtime = extension_runtime.ExtensionRuntime(
            self.state, None, orchestration=FakeOrchestration(),
            workflows=FakeWorkflows(),
            agent_chat_module=FakeAgentChat())

        class Handler:
            browser = True

            def __init__(self):
                self.response = None

            def send_json(self, payload, status=200):
                self.response = (payload, status)

        def call(method, path):
            handler = Handler()
            runtime.handle(handler, method, path, {}, None,
                           redact=lambda value, _secrets: value)
            return handler.response

        self.assertTrue(runtime.handles("GET", "/extensions/needs-you"))
        payload, status = call("GET", "/extensions/needs-you")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["items"], [])
        self.assertEqual(payload["counts"], {"total": 0, "byKind": {}})
        self.assertIn("generatedAt", payload)

        payload, status = call("POST", "/extensions/needs-you")
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")

        runtime.needs_you = None
        payload, status = call("GET", "/extensions/needs-you")
        self.assertEqual(status, 503)
        self.assertEqual(payload["code"], "needs_you_unavailable")


class PendingPermissionItemsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-needs-you-perm-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        agent_chat.configure(state_dir=self.state, root=ROOT)
        self.sessions = self.state / "agent-sessions"

    def tearDown(self):
        self.tmp.cleanup()

    def write_session(self, session_id, record, events):
        directory = self.sessions / session_id
        directory.mkdir(parents=True, mode=0o700, exist_ok=True)
        payload = {"id": session_id, **record}
        (directory / "session.json").write_text(
            json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        lines = []
        for seq, event in enumerate(events, start=1):
            row = {"seq": seq, **event}
            lines.append(json.dumps(row, ensure_ascii=False))
        (directory / "events.jsonl").write_text(
            "\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
        return directory

    def test_event_fallback_returns_open_permission_and_skips_resolved(self):
        session_id = "ags-abcdef12"
        long_input = {"command": "x" * 500}
        directory = self.write_session(session_id, {
            "title": "主会话标题",
            "workspaceId": "ws-test",
            "status": "waiting_permission",
            "ownerAlive": False,
            "updatedAt": "2026-12-22T10:00:00Z",
        }, [
            {
                "ts": "2026-12-22T10:00:01Z", "type": "permission_request",
                "requestId": "req-open", "toolName": "Bash",
                "toolKey": "Bash", "input": long_input,
                "description": "执行命令", "risk": "high",
                "allowedScopes": ["once", "session"],
                "resourceLabel": "Bash · echo hi",
            },
            {
                "ts": "2026-12-22T10:00:02Z", "type": "permission_request",
                "requestId": "req-resolved", "toolName": "Write",
                "toolKey": "Write", "input": {"path": "a.txt"},
                "description": "写入文件", "risk": "medium",
                "allowedScopes": ["once"], "resourceLabel": "Write",
            },
            {
                "ts": "2026-12-22T10:00:03Z", "type": "permission_resolved",
                "requestId": "req-resolved", "decision": "allow",
            },
        ])
        archived_dir = self.write_session("ags-abcdef34", {
            "title": "归档会话",
            "workspaceId": "ws-test",
            "status": "waiting_permission",
            "ownerAlive": False,
            "archivedAt": "2026-12-22T09:00:00Z",
            "updatedAt": "2026-12-22T10:00:00Z",
        }, [{
            "ts": "2026-12-22T10:00:01Z", "type": "permission_request",
            "requestId": "req-archived", "toolName": "Bash",
            "input": {"command": "echo archived"},
            "description": "不应出现", "risk": "low",
            "allowedScopes": ["once"], "resourceLabel": "Bash",
        }])
        before = {
            "open": (directory / "session.json").read_bytes(),
            "events": (directory / "events.jsonl").read_bytes(),
            "archived": (archived_dir / "session.json").read_bytes(),
        }
        items = agent_chat.pending_permission_items()
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(set(item.keys()), {
            "sessionId", "sessionTitle", "workspaceId", "requestId",
            "toolName", "description", "risk", "allowedScopes",
            "resourceLabel", "input", "createdAt",
        })
        self.assertEqual(item["sessionId"], session_id)
        self.assertEqual(item["sessionTitle"], "主会话标题")
        self.assertEqual(item["workspaceId"], "ws-test")
        self.assertEqual(item["requestId"], "req-open")
        self.assertEqual(item["toolName"], "Bash")
        self.assertEqual(item["description"], "执行命令")
        self.assertEqual(item["risk"], "high")
        self.assertEqual(item["allowedScopes"], ["once", "session"])
        self.assertEqual(item["resourceLabel"], "Bash · echo hi")
        self.assertIsInstance(item["input"], str)
        self.assertLessEqual(len(item["input"]), 300)
        self.assertIn("command", item["input"])
        self.assertEqual(item["createdAt"], "2026-12-22T10:00:01Z")

        # Read-only: neither session.json nor events.jsonl is rewritten.
        self.assertEqual((directory / "session.json").read_bytes(),
                         before["open"])
        self.assertEqual((directory / "events.jsonl").read_bytes(),
                         before["events"])
        self.assertEqual((archived_dir / "session.json").read_bytes(),
                         before["archived"])


class NeedsYouBridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-needs-you-bridge-")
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
                status, _ = self.request("/health", session=False,
                                         origin=None)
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

    def test_real_bridge_needs_you_route(self):
        status, payload = self.request(
            "/extensions/needs-you", session=False)
        self.assertEqual(status, 401)

        status, payload = self.request("/extensions/needs-you")
        self.assertEqual(status, 200)
        self.assertIs(payload.get("ok"), True)
        self.assertIsInstance(payload.get("items"), list)
        self.assertEqual(payload["items"], [])
        self.assertEqual(payload["counts"], {"total": 0, "byKind": {}})
        self.assertRegex(
            payload.get("generatedAt") or "",
            r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

        status, payload = self.request(
            "/extensions/needs-you", "POST", {})
        self.assertEqual(status, 405)
        self.assertEqual(payload.get("code"), "method_not_allowed")


if __name__ == "__main__":
    unittest.main()
