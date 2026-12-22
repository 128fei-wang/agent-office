#!/usr/bin/env python3
"""Unit tests for v1.89 session-scoped workers and direct dispatch."""
import json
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

import agent_chat  # noqa: E402
import orchestration  # noqa: E402
import session_workers  # noqa: E402
from agent_chat import AgentChatError  # noqa: E402
from session_workers import WorkerError  # noqa: E402


def write_session_file(state, session_id, **fields):
    directory = Path(state) / "agent-sessions" / session_id
    directory.mkdir(parents=True, exist_ok=True)
    record = {
        "id": session_id,
        "workspaceId": "ws-test",
        "workspaceName": "测试工作区",
        "workspacePath": "/tmp/ws-test",
        "title": "默认标题",
        "agentKind": "claude",
        "agentName": "Claude Code",
        "model": "",
        "effort": "",
        "permissionMode": "auto-edits",
        "providerId": "",
        "status": "exited",
        "agentSessionId": "",
        "lastSeq": 0,
        "queuedCount": 0,
        "lastError": "",
        "ownerAlive": False,
        "archivedAt": "",
        "createdAt": "2026-12-19T00:00:00Z",
        "updatedAt": "2026-12-19T00:00:00Z",
    }
    record.update(fields)
    (directory / "session.json").write_text(
        json.dumps(record, ensure_ascii=False), encoding="utf-8")
    return directory


class FakeStore:
    """Minimal orchestration store surface used by session_workers."""

    def __init__(self):
        self.data = {"runs": [], "tasks": [], "dispatches": [], "gates": []}
        self.calls = []
        self.fail_dispatch = None
        self.fail_start = None

    def list_gates(self, run_id):
        return [g for g in self.data["gates"] if g.get("runId") == run_id]

    def _dispatch(self, dispatch_id):
        return next((d for d in self.data["dispatches"]
                     if d.get("id") == dispatch_id), None)

    def _task(self, task_id):
        return next((t for t in self.data["tasks"]
                     if t.get("id") == task_id), None)

    def _run(self, run_id):
        return next((r for r in self.data["runs"]
                     if r.get("id") == run_id), None)

    def public_dispatch(self, dispatch, include_diff=True):
        out = dict(dispatch)
        calls = list(out.get("toolCalls") or [])
        out["toolCount"] = len(calls)
        out["toolCalls"] = calls[-30:]
        if not include_diff:
            out["diff"] = ""
            out["tests"] = ""
        return out

    def public_task(self, task):
        return dict(task)

    def public_run(self, run):
        return dict(run)

    def create_run(self, body):
        self.calls.append(("create_run", dict(body)))
        run = {
            "id": "run-new", "objective": body.get("objective"),
            "workspaceId": body.get("workspaceId"),
            "mainSessionId": body.get("mainSessionId"),
            "status": "ready", "createdAt": "2026-12-19T01:00:00Z",
            "updatedAt": "2026-12-19T01:00:00Z",
        }
        self.data["runs"].append(run)
        return run

    def add_task(self, run_id, body):
        self.calls.append(("add_task", run_id, dict(body)))
        task = {
            "id": "otask-new", "runId": run_id, "title": body.get("title"),
            "spec": body.get("spec"), "status": "pending",
            "createdAt": "2026-12-19T01:00:01Z",
            "updatedAt": "2026-12-19T01:00:01Z",
        }
        self.data["tasks"].append(task)
        return task

    def create_dispatch(self, task_id, body=None, slot_limit=None,
                        queue_for_slot=False):
        self.calls.append(("create_dispatch", task_id, dict(body or {})))
        if self.fail_dispatch:
            raise self.fail_dispatch
        task = self._task(task_id)
        if task is not None:
            task["status"] = "dispatched"
        dispatch = {
            "id": "disp-new", "runId": "run-new", "taskId": task_id,
            "status": "queued", "agentName": (body or {}).get("agentName"),
            "agentCmd": (body or {}).get("agentCmd"), "attempt": 1,
            "createdAt": "2026-12-19T01:00:02Z", "toolCalls": [],
        }
        self.data["dispatches"].append(dispatch)
        return dispatch

    def cancel_task(self, task_id, reason=""):
        self.calls.append(("cancel_task", task_id, reason))
        return {"id": task_id, "status": "failed"}


class FakeLocalAgents:
    def __init__(self, state="ready"):
        self.state = state

    def detect(self):
        return [{
            "id": "claude", "name": "Claude Code", "found": True,
            "path": "/usr/local/bin/claude", "version": "2.1.0",
            "versionOk": True, "available": True,
            "command": "/usr/local/bin/claude -p x",
        }, {
            "id": "codex", "name": "Codex CLI", "found": False,
            "path": "", "version": "", "versionOk": False,
            "available": False, "command": "",
        }]

    def readiness(self, entry, force=False, provider_ready=False):
        if entry.get("id") == "claude":
            return {"state": self.state, "available": self.state == "ready"}
        return {"state": "not_installed", "available": False,
                "reason": "未检测到 Codex CLI（codex）。请先安装后点击刷新检测。"}


def make_worker_rows():
    store = FakeStore()
    store.data["runs"] = [
        {"id": "run-1", "mainSessionId": "ags-111111111111", "objective": "主会话工作",
         "status": "running", "createdAt": "2026-12-19T01:00:00Z",
         "updatedAt": "2026-12-19T03:00:00Z"},
        {"id": "run-other", "mainSessionId": "ags-222222222222", "objective": "其它会话",
         "status": "running", "createdAt": "2026-12-19T01:00:00Z",
         "updatedAt": "2026-12-19T03:00:00Z"},
        {"id": "run-removed", "mainSessionId": "ags-111111111111", "objective": "已移除",
         "status": "done", "removed": True},
    ]
    tasks = [
        {"id": "t-wait", "runId": "run-1", "title": "等待回答", "spec": "修复登录",
         "status": "dispatched", "createdAt": "2026-12-19T01:01:00Z"},
        {"id": "t-review", "runId": "run-1", "title": "待验收", "spec": "补测试",
         "status": "review", "createdAt": "2026-12-19T01:02:00Z"},
        {"id": "t-fail", "runId": "run-1", "title": "失败任务", "spec": "重构",
         "status": "failed", "createdAt": "2026-12-19T01:03:00Z"},
        {"id": "t-active", "runId": "run-1", "title": "运行任务", "spec": "写文档",
         "status": "dispatched", "createdAt": "2026-12-19T01:04:00Z"},
        {"id": "t-done", "runId": "run-1", "title": "已完成", "spec": "清理",
         "status": "done", "winnerDispatchId": "d-done",
         "createdAt": "2026-12-19T01:05:00Z"},
        {"id": "t-pending", "runId": "run-1", "title": "待派发", "spec": "计划",
         "status": "pending", "createdAt": "2026-12-19T01:06:00Z"},
        {"id": "t-other", "runId": "run-other", "title": "别的会话", "spec": "x",
         "status": "done", "createdAt": "2026-12-19T01:07:00Z"},
    ]
    diff = ("diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n"
            "@@ -1 +1 @@\n-old\n+new\ndiff --git a/README.md b/README.md\n")
    dispatches = [
        {"id": "d-wait", "runId": "run-1", "taskId": "t-wait", "status": "running",
         "agentName": "Codex CLI", "attempt": 1, "toolCalls": [
             {"id": "c%d" % i, "tool": "Bash", "args": {"cmd": "echo %d" % i},
              "result": "ok %d" % i, "ok": True, "at": "2026-12-19T01:10:0%dZ" % i}
             for i in range(7)],
         "diffStat": "2 files changed", "diff": diff, "summary": "运行中摘要",
         "createdAt": "2026-12-19T01:10:00Z", "startedAt": "2026-12-19T01:10:01Z"},
        {"id": "d-review", "runId": "run-1", "taskId": "t-review", "status": "completed",
         "agentName": "Claude Code", "attempt": 1, "createdAt": "2026-12-19T01:11:00Z",
         "startedAt": "2026-12-19T01:11:01Z", "endedAt": "2026-12-19T01:11:31Z",
         "summary": "完成", "diffStat": "1 file changed"},
        {"id": "d-fail", "runId": "run-1", "taskId": "t-fail", "status": "failed",
         "agentName": "Codex CLI", "attempt": 2, "error": "启动失败：权限不足",
         "failedStage": "worker_start", "createdAt": "2026-12-19T01:12:00Z",
         "startedAt": "2026-12-19T01:12:01Z"},
        {"id": "d-active", "runId": "run-1", "taskId": "t-active", "status": "running",
         "agentName": "Claude Code", "attempt": 1, "createdAt": "2026-12-19T01:13:00Z",
         "startedAt": "2026-12-19T01:13:01Z", "toolCalls": []},
        {"id": "d-done", "runId": "run-1", "taskId": "t-done", "status": "completed",
         "agentName": "Claude Code", "attempt": 1, "createdAt": "2026-12-19T01:14:00Z",
         "startedAt": "2026-12-19T01:14:01Z", "endedAt": "2026-12-19T01:14:10Z"},
        {"id": "d-other", "runId": "run-other", "taskId": "t-other", "status": "completed",
         "agentName": "Claude Code", "attempt": 1, "createdAt": "2026-12-19T01:15:00Z"},
    ]
    gates = [
        {"id": "gate-1", "runId": "run-1", "taskId": "t-wait", "dispatchId": "d-wait",
         "status": "open", "question": "要删除旧文件吗？", "options": ["删除", "保留"],
         "createdAt": "2026-12-19T01:16:00Z"},
        {"id": "gate-old", "runId": "run-1", "taskId": "t-wait", "dispatchId": "d-wait",
         "status": "resolved", "question": "旧问题", "resolution": "好的"},
    ]
    store.data["tasks"] = tasks
    store.data["dispatches"] = dispatches
    store.data["gates"] = gates
    return store


class SessionWorkersListTest(unittest.TestCase):
    def test_list_orders_needs_you_first_and_summarizes(self):
        store = make_worker_rows()
        result = session_workers.list_workers(store, "ags-111111111111", {})
        self.assertTrue(result["ok"])
        self.assertEqual(result["sessionId"], "ags-111111111111")
        self.assertEqual([row["id"] for row in result["runs"]], ["run-1"])
        workers = result["workers"]
        self.assertEqual(
            [row["title"] for row in workers],
            ["等待回答", "待验收", "失败任务", "运行任务", "待派发", "已完成"])
        waiting = workers[0]
        self.assertEqual(waiting["openGateCount"], 1)
        self.assertTrue(waiting["waitingOnHuman"])
        self.assertEqual(waiting["gates"][0]["question"], "要删除旧文件吗？")
        self.assertEqual(waiting["gates"][0]["options"], ["删除", "保留"])
        self.assertEqual(waiting["changedFiles"], ["src/a.ts", "README.md"])
        self.assertEqual(waiting["toolCount"], 7)
        self.assertEqual(len(waiting["toolCalls"]), 5)
        self.assertEqual(waiting["toolCalls"][0]["id"], "c2")
        self.assertEqual(waiting["diffStat"], "2 files changed")
        self.assertEqual(waiting["outputTail"], "运行中摘要")
        self.assertEqual(waiting["agentName"], "Codex CLI")
        self.assertEqual(waiting["liveness"]["state"], "live")
        review = workers[1]
        self.assertTrue(review["reviewReady"])
        self.assertEqual(review["elapsedMs"], 30000)
        failed = workers[2]
        self.assertEqual(failed["error"], "启动失败：权限不足")
        self.assertEqual(failed["failedStage"], "worker_start")
        self.assertEqual(failed["attempt"], 2)
        pending = workers[4]
        self.assertEqual(pending["status"], "pending")
        self.assertEqual(pending["dispatchId"], "")
        done = workers[5]
        self.assertFalse(done["reviewReady"])
        summary = result["summary"]
        self.assertEqual(summary, {
            "total": 6, "active": 2, "waiting": 1,
            "review": 1, "failed": 1, "done": 1,
        })
        self.assertEqual(len(result["gates"]), 1)
        self.assertEqual(result["gates"][0]["id"], "gate-1")

    def test_list_attaches_live_activity_from_worker_events_for_running_rows(self):
        store = make_worker_rows()
        seen = []

        def events_fn(dispatch):
            seen.append(dispatch.get("id"))
            if dispatch.get("id") == "d-active":
                return [
                    {"kind": "text", "text": "正在分析仓库"},
                    {"kind": "tool", "id": "tool-1", "name": "Bash",
                     "command": "pytest -q", "output": "3 passed",
                     "status": "done"},
                ]
            return []

        result = session_workers.list_workers(
            store, "ags-111111111111", {"worker_events": events_fn})
        active = next(row for row in result["workers"]
                      if row["dispatchId"] == "d-active")
        self.assertEqual(active["toolCount"], 1)
        self.assertEqual(active["toolCalls"][0]["tool"], "Bash")
        self.assertEqual(active["toolCalls"][0]["args"], "pytest -q")
        self.assertEqual(active["outputTail"], "正在分析仓库")
        waiting = next(row for row in result["workers"]
                       if row["dispatchId"] == "d-wait")
        self.assertEqual(waiting["toolCount"], 7)
        self.assertEqual(seen, ["d-active"])


class SessionWorkersEventsTest(unittest.TestCase):
    def setUp(self):
        self.store = make_worker_rows()
        self.detail_calls = []
        self.events_calls = []
        events = [
            {"kind": "text", "text": "第一段" + ("长" * 9000)},
            {"kind": "tool", "tool": "Bash", "input": {"cmd": "pytest"},
             "output": "ok", "ok": True},
            {"kind": "text", "text": "第三段"},
            {"kind": "tool", "tool": "Edit", "input": {"path": "a.ts"}},
            {"kind": "text", "text": "第五段"},
        ]
        detail_dispatch = dict(self.store._dispatch("d-wait"))
        detail_dispatch["diff"] = (
            "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n"
            "diff --git a/tests/a.test.ts b/tests/a.test.ts\n")
        self.events = events
        self.hooks = {
            "orchestration": lambda: self.store,
            "worker_events": self._events,
            "worker_liveness": lambda d: {"state": "live", "proof": "pid_alive"},
            "worker_observation": lambda d, ev=None: {"waitingOnHuman": True, "source": "gate"},
            "worker_detail": lambda d: {
                "dispatch": detail_dispatch,
                "events": self.events,
                "codeRun": {"id": "cr-1", "status": "running", "branch": "ao/w-1"},
                "outputTail": "x" * 9000,
                "resource": {"state": "in_use"},
                "helpers": [],
            },
        }

    def _events(self, dispatch):
        self.events_calls.append(dispatch.get("id"))
        return self.events

    def test_events_cursor_pagination_and_clipping(self):
        page1 = session_workers.worker_events(
            self.store, "ags-111111111111", "d-wait", self.hooks, 0, 2)
        self.assertTrue(page1["ok"])
        self.assertEqual(page1["total"], 5)
        self.assertEqual(page1["cursor"], 2)
        self.assertEqual(page1["nextCursor"], 2)
        self.assertEqual(len(page1["events"]), 2)
        self.assertEqual(len(page1["events"][0]["text"]), 8000)
        self.assertEqual(page1["events"][1]["tool"], "Bash")
        self.assertEqual(page1["liveness"]["proof"], "pid_alive")
        self.assertTrue(page1["observation"]["waitingOnHuman"])
        page2 = session_workers.worker_events(
            self.store, "ags-111111111111", "d-wait", self.hooks, "2", "2")
        self.assertEqual(page2["cursor"], 4)
        self.assertEqual(page2["nextCursor"], 4)
        self.assertEqual(page2["events"][0]["text"], "第三段")
        self.assertEqual(page2["events"][1]["tool"], "Edit")
        page3 = session_workers.worker_events(
            self.store, "ags-111111111111", "d-wait", self.hooks, 4, 10)
        self.assertEqual(page3["cursor"], 5)
        self.assertIsNone(page3["nextCursor"])
        self.assertEqual(len(page3["events"]), 1)

    def test_detail_includes_files_code_run_and_bounds_output(self):
        detail = session_workers.worker_detail(
            self.store, "ags-111111111111", "d-wait", self.hooks, 0, 40)
        self.assertTrue(detail["ok"])
        self.assertEqual(detail["detail"]["files"], ["src/a.ts", "tests/a.test.ts"])
        self.assertEqual(detail["detail"]["codeRun"]["branch"], "ao/w-1")
        self.assertEqual(len(detail["detail"]["outputTail"]), 8000)
        self.assertEqual(detail["worker"]["openGateCount"], 1)
        self.assertEqual(detail["total"], 5)
        self.assertEqual(detail["nextCursor"], None)
        self.assertEqual(detail["observation"]["waitingOnHuman"], True)

    def test_unknown_or_foreign_dispatch_is_404(self):
        with self.assertRaises(WorkerError) as exc:
            session_workers.worker_events(
                self.store, "ags-111111111111", "d-other", self.hooks)
        self.assertEqual((exc.exception.code, exc.exception.status),
                         ("worker_not_found", 404))
        with self.assertRaises(WorkerError) as exc2:
            session_workers.worker_detail(
                self.store, "ags-999999999999", "d-wait", self.hooks)
        self.assertEqual(exc2.exception.status, 404)


class DispatchWorkerTest(unittest.TestCase):
    def setUp(self):
        self.store = FakeStore()
        self.session = {
            "id": "ags-111111111111", "workspaceId": "ws-test",
            "workspacePath": "/tmp/ws-test", "archivedAt": "",
        }
        self.validate = []
        self.started = []
        self.failures = []
        self.hooks = {
            "orchestration": lambda: self.store,
            "creation_validate": lambda body: self.validate.append(("create", dict(body))),
            "worker_validate": lambda run, task, body: self.validate.append(
                ("dispatch", run.get("id"), task.get("id"), dict(body))),
            "worker_start": self._start,
            "record_failure": lambda dispatch, exc: self.failures.append(
                (dispatch.get("id"), str(exc))),
        }

    def _start(self, dispatch):
        self.started.append(dispatch.get("id"))
        return {"id": "cr-1", "status": "running", "branch": "ao/w-new",
                "runnerRunId": "runner-1", "worktree": "/tmp/wt", "pid": 123}

    def test_valid_dispatch_creates_bound_run_task_and_worker(self):
        result = session_workers.dispatch_worker(
            self.store, self.session,
            {"title": "  修复 登录  ", "spec": "按 README 修复并测试",
             "agentKind": "claude", "model": "claude-sonnet-5-5",
             "permissionMode": "auto-edits", "baseBranch": "dev"},
            self.hooks, FakeLocalAgents(), lambda kind: False)
        self.assertTrue(result["ok"])
        self.assertEqual(result["run"]["mainSessionId"], "ags-111111111111")
        self.assertEqual(result["task"]["id"], "otask-new")
        self.assertEqual(result["dispatch"]["id"], "disp-new")
        self.assertEqual(result["codeRun"], {
            "id": "cr-1", "status": "running", "branch": "ao/w-new",
            "runnerRunId": "runner-1"})
        create_call = self.store.calls[0]
        self.assertEqual(create_call[0], "create_run")
        body = create_call[1]
        self.assertEqual(body["objective"], "修复 登录")
        self.assertEqual(body["workspaceId"], "ws-test")
        self.assertEqual(body["mainSessionId"], "ags-111111111111")
        self.assertIn("claude", body["workerCmd"])
        self.assertEqual(body["agentName"], "Claude Code")
        self.assertEqual(body["permissionMode"], "auto-edits")
        self.assertEqual(body["baseBranch"], "dev")
        self.assertEqual(body["source"], "main-session")
        self.assertNotIn("providerId", body)
        task_call = self.store.calls[1]
        self.assertEqual(task_call[0], "add_task")
        self.assertEqual(task_call[2]["spec"], "按 README 修复并测试")
        self.assertEqual(task_call[2]["model"], "claude-sonnet-5-5")
        dispatch_call = self.store.calls[2]
        self.assertEqual(dispatch_call[0], "create_dispatch")
        self.assertEqual(dispatch_call[2]["agentName"], "Claude Code")
        self.assertIn("claude", dispatch_call[2]["agentCmd"])
        self.assertEqual(len(self.validate), 2)
        self.assertEqual(self.started, ["disp-new"])
        self.assertEqual(self.failures, [])

    def test_provider_ready_attaches_mapped_provider(self):
        session_workers.dispatch_worker(
            self.store, self.session, {"title": "用 Codex", "spec": "做事"},
            self.hooks, FakeLocalAgents(state="needs_login"),
            lambda kind: kind == "claude")
        body = self.store.calls[0][1]
        self.assertEqual(body["providerId"], "anthropic")

    def test_validation_errors_are_chinese_and_do_not_mutate(self):
        cases = [
            ({"title": "", "spec": "x"}, "invalid_worker_request", 400),
            ({"title": "x" * 121, "spec": "x"}, "invalid_worker_request", 400),
            ({"title": "x", "spec": " "}, "invalid_worker_request", 400),
            ({"title": "x", "spec": "x" * 8001}, "invalid_worker_request", 400),
            ({"title": "x", "spec": "x", "agentKind": "nope"},
             "invalid_worker_request", 400),
            ({"title": "x", "spec": "x", "agentKind": "codex"},
             "agent_unavailable", 400),
            ({"title": "x", "spec": "x", "permissionMode": "yolo"},
             "invalid_worker_request", 400),
        ]
        for body, code, status in cases:
            with self.assertRaises(WorkerError) as exc:
                session_workers.dispatch_worker(
                    self.store, self.session, body, self.hooks,
                    FakeLocalAgents(), lambda kind: False)
            self.assertEqual((exc.exception.code, exc.exception.status),
                             (code, status), body)
        self.assertEqual(self.store.calls, [])

    def test_archived_and_missing_workspace_are_blocked(self):
        with self.assertRaises(WorkerError) as archived:
            session_workers.dispatch_worker(
                self.store, dict(self.session, archivedAt="2026-12-19T00:00:00Z"),
                {"title": "x", "spec": "y"}, self.hooks, FakeLocalAgents())
        self.assertEqual((archived.exception.code, archived.exception.status),
                         ("session_archived", 409))
        with self.assertRaises(WorkerError) as missing:
            session_workers.dispatch_worker(
                self.store, dict(self.session, workspaceId=""),
                {"title": "x", "spec": "y"}, self.hooks, FakeLocalAgents())
        self.assertEqual(missing.exception.code, "workspace_required")

    def test_needs_login_agent_requires_provider(self):
        with self.assertRaises(WorkerError) as exc:
            session_workers.dispatch_worker(
                self.store, self.session,
                {"title": "x", "spec": "y", "agentKind": "claude"},
                self.hooks, FakeLocalAgents(state="needs_login"),
                lambda kind: False)
        self.assertEqual((exc.exception.code, exc.exception.status),
                         ("agent_needs_login", 400))

    def test_concurrency_and_start_failures_are_mapped(self):
        self.store.fail_dispatch = orchestration.OrchestrationError(
            "active worker limit reached (1)", "concurrency_limit", 409)
        with self.assertRaises(WorkerError) as busy:
            session_workers.dispatch_worker(
                self.store, self.session, {"title": "x", "spec": "y"},
                self.hooks, FakeLocalAgents())
        self.assertEqual((busy.exception.code, busy.exception.status),
                         ("concurrency_limit", 409))
        self.assertIn("并发已满", str(busy.exception))
        self.assertIn(("cancel_task", "otask-new", "worker_dispatch_failed"),
                      self.store.calls)

        store2 = FakeStore()
        hooks = dict(self.hooks, orchestration=lambda: store2)

        def fail_start(dispatch):
            raise RuntimeError("sandbox exploded")

        hooks["worker_start"] = fail_start
        started_failures = []
        hooks["record_failure"] = lambda d, e: started_failures.append(str(e))
        with self.assertRaises(WorkerError) as start_exc:
            session_workers.dispatch_worker(
                store2, self.session, {"title": "x", "spec": "y"}, hooks,
                FakeLocalAgents())
        self.assertEqual((start_exc.exception.code, start_exc.exception.status),
                         ("worker_start_failed", 502))
        self.assertIn("sandbox exploded", str(start_exc.exception))
        self.assertEqual(started_failures, ["sandbox exploded"])


class AgentChatWorkerRoutesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-agent-v189-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(parents=True)
        self.store = FakeStore()
        self.started = []
        self.hooks = {
            "orchestration": lambda: self.store,
            "worker_events": lambda d: [{"kind": "text", "text": "hello"}],
            "worker_liveness": lambda d: {"state": "exited", "proof": "runner_terminal"},
            "worker_observation": lambda d, events=None: {"waitingOnHuman": False},
            "worker_detail": lambda d: {
                "dispatch": self.store.public_dispatch(d, include_diff=True),
                "events": [{"kind": "text", "text": "hello"}],
                "outputTail": "done",
            },
            "worker_start": lambda d: (
                self.started.append(d.get("id")) or
                {"id": "cr-1", "status": "running", "branch": "ao/w"}),
            "worker_validate": lambda run, task, body: None,
            "creation_validate": lambda body: None,
        }
        self.old_hooks = agent_chat._CONFIG.get("session_worker_hooks")
        self.old_local = agent_chat._CONFIG.get("local_agents")
        agent_chat.configure(
            state_dir=self.state, root=ROOT,
            session_worker_hooks=lambda: self.hooks)
        agent_chat._CONFIG["local_agents"] = FakeLocalAgents()
        self.sid = "ags-abcdef123456"
        write_session_file(self.state, self.sid)

    def tearDown(self):
        agent_chat._CONFIG["session_worker_hooks"] = self.old_hooks
        agent_chat._CONFIG["local_agents"] = self.old_local
        self.tmp.cleanup()

    def test_route_helpers_dispatch_list_detail_events(self):
        created = agent_chat._session_worker_dispatch(
            self.sid, {"title": "修复登录", "spec": "补测试"})
        self.assertTrue(created["ok"])
        self.assertEqual(self.started, ["disp-new"])
        self.assertEqual(created["run"]["mainSessionId"], self.sid)
        listed = agent_chat._session_workers_list(self.sid)
        self.assertEqual(len(listed["workers"]), 1)
        self.assertEqual(listed["workers"][0]["title"], "修复登录")
        detail = agent_chat._session_worker_detail(self.sid, "disp-new")
        self.assertEqual(detail["detail"]["outputTail"], "done")
        events = agent_chat._session_worker_events(self.sid, "disp-new", 0, 40)
        self.assertEqual(events["events"][0]["text"], "hello")

    def test_archived_session_dispatch_blocked_and_missing_session_404(self):
        write_session_file(self.state, self.sid, archivedAt="2026-12-19T02:00:00Z")
        with self.assertRaises(AgentChatError) as archived:
            agent_chat._session_worker_dispatch(
                self.sid, {"title": "x", "spec": "y"})
        self.assertEqual((archived.exception.code, archived.exception.status),
                         ("session_archived", 409))
        with self.assertRaises(AgentChatError) as missing:
            agent_chat._session_workers_list("ags-ffffffffffff")
        self.assertEqual(missing.exception.status, 404)

    def test_missing_hooks_or_store_returns_503(self):
        agent_chat._CONFIG["session_worker_hooks"] = None
        with self.assertRaises(AgentChatError) as missing:
            agent_chat._session_workers_list(self.sid)
        self.assertEqual(missing.exception.status, 503)
        agent_chat._CONFIG["session_worker_hooks"] = lambda: {
            "orchestration": lambda: None}
        with self.assertRaises(AgentChatError) as nostore:
            agent_chat._session_workers_list(self.sid)
        self.assertEqual((nostore.exception.code, nostore.exception.status),
                         ("orchestration_unavailable", 503))


if __name__ == "__main__":
    unittest.main()
