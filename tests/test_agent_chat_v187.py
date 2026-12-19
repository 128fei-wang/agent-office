#!/usr/bin/env python3
"""Unit tests for v1.87 main-session management, cursor, and work snapshot."""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:  # package import (`-m unittest tests.test_x`)
    from . import _bootstrap  # noqa: F401
except ImportError:  # top-level module import (`discover -s tests`)
    import _bootstrap  # noqa: F401

import agent_chat  # noqa: E402
import orchestration  # noqa: E402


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


class MainSessionMetadataTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-agent-v187-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(parents=True)
        agent_chat.configure(
            state_dir=self.state,
            root=ROOT,
            workspace_getter=lambda wid: (
                {"id": wid, "name": "测试工作区", "path": self.tmp.name}
                if wid == "ws-test" else None),
            bridge_url=lambda: "http://127.0.0.1:1",
        )
        orchestration_getter = getattr(agent_chat, "_CONFIG", {}).get(
            "orchestration_getter")
        self._old_orch = orchestration_getter
        agent_chat._CONFIG["orchestration_getter"] = None

    def tearDown(self):
        agent_chat._CONFIG["orchestration_getter"] = self._old_orch
        self.tmp.cleanup()

    def test_rename_validation_idempotency_and_persistence(self):
        sid = "ags-abcdef123456"
        write_session_file(self.state, sid, title="旧标题")
        same = agent_chat._rename_session(sid, {"title": " 旧标题 "})
        self.assertEqual(same["title"], "旧标题")
        renamed = agent_chat._rename_session(sid, {"title": "  新标题  "})
        self.assertEqual(renamed["title"], "新标题")
        self.assertNotEqual(renamed["updatedAt"], "2026-12-19T00:00:00Z")
        stored = json.loads(
            (self.state / "agent-sessions" / sid / "session.json").read_text("utf-8"))
        self.assertEqual(stored["title"], "新标题")
        with self.assertRaises(agent_chat.AgentChatError) as empty:
            agent_chat._rename_session(sid, {"title": "   "})
        self.assertEqual((empty.exception.code, empty.exception.status),
                         ("invalid_title", 400))
        with self.assertRaises(agent_chat.AgentChatError) as too_long:
            agent_chat._rename_session(sid, {"title": "x" * 121})
        self.assertEqual(too_long.exception.code, "invalid_title")
        with self.assertRaises(agent_chat.AgentChatError) as missing:
            agent_chat._rename_session("ags-ffffffffffff", {"title": "x"})
        self.assertEqual(missing.exception.status, 404)

    def test_archive_unarchive_and_list_filters(self):
        first = "ags-11111111aaaa"
        second = "ags-22222222bbbb"
        write_session_file(
            self.state, first, title="修复登录", agentName="Claude Code",
            archivedAt="", updatedAt="2026-12-19T01:00:00Z")
        write_session_file(
            self.state, second, title="重构时间线", agentName="Codex CLI",
            archivedAt="", updatedAt="2026-12-19T02:00:00Z")
        archived = agent_chat._archive_session(first, True)
        self.assertTrue(archived.get("archivedAt"))
        # Idempotent repeat keeps the original archivedAt.
        repeated = agent_chat._archive_session(first, True)
        self.assertEqual(repeated["archivedAt"], archived["archivedAt"])
        default_list = agent_chat._list_sessions("ws-test")
        self.assertEqual([row["id"] for row in default_list], [second])
        all_rows = agent_chat._list_sessions("ws-test", include_archived=True)
        self.assertEqual({row["id"] for row in all_rows}, {first, second})
        filtered = agent_chat._list_sessions(
            "ws-test", include_archived=True, query="LOGIN")
        self.assertEqual(filtered, [])
        filtered = agent_chat._list_sessions(
            "ws-test", include_archived=True, query="登录")
        self.assertEqual([row["id"] for row in filtered], [first])
        filtered = agent_chat._list_sessions(
            "ws-test", include_archived=True, query="codex")
        self.assertEqual([row["id"] for row in filtered], [second])
        restored = agent_chat._archive_session(first, False)
        self.assertFalse(restored.get("archivedAt"))
        restored_again = agent_chat._archive_session(first, False)
        self.assertEqual(restored_again.get("archivedAt"), "")

    def test_archive_rejects_running_session_and_other_workspace(self):
        sid = "ags-33333333cccc"
        write_session_file(self.state, sid, status="running")
        with mock.patch.object(
                agent_chat, "_refresh_record", side_effect=lambda record: record):
            with self.assertRaises(agent_chat.AgentChatError) as active:
                agent_chat._archive_session(sid, True)
        self.assertEqual((active.exception.code, active.exception.status),
                         ("session_active", 409))
        write_session_file(self.state, "ags-44444444dddd", workspaceId="ws-other")
        rows = agent_chat._list_sessions("ws-test")
        self.assertEqual([row["id"] for row in rows], [sid])


class EventCursorTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-agent-cursor-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(parents=True)
        agent_chat.configure(state_dir=self.state, root=ROOT)

    def tearDown(self):
        self.tmp.cleanup()

    def test_disk_fallback_next_seq_and_latest_seq(self):
        sid = "ags-55555555eeee"
        directory = write_session_file(self.state, sid)
        lines = []
        for seq in range(1, 1501):
            lines.append(json.dumps({
                "seq": seq, "ts": "2026-12-19T00:00:00Z",
                "type": "assistant_text", "text": str(seq),
            }))
        (directory / "events.jsonl").write_text(
            "\n".join(lines) + "\n", encoding="utf-8")

        first = agent_chat._events_for(sid, 0)
        self.assertEqual(len(first["events"]), 1000)
        self.assertEqual(first["events"][0]["seq"], 1)
        self.assertEqual(first["events"][-1]["seq"], 1000)
        self.assertEqual(first["nextSeq"], 1000)
        self.assertEqual(first["latestSeq"], 1500)
        self.assertTrue(first["hasMore"])

        second = agent_chat._events_for(sid, first["nextSeq"])
        self.assertEqual(len(second["events"]), 500)
        self.assertEqual(second["events"][0]["seq"], 1001)
        self.assertEqual(second["events"][-1]["seq"], 1500)
        self.assertEqual(second["nextSeq"], 1500)
        self.assertEqual(second["latestSeq"], 1500)
        self.assertFalse(second["hasMore"])

        empty = agent_chat._events_for(sid, 1500)
        self.assertEqual(empty["events"], [])
        self.assertEqual(empty["nextSeq"], 1500)
        self.assertEqual(empty["latestSeq"], 1500)
        self.assertFalse(empty["hasMore"])


class SessionWorkSnapshotTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-session-work-"))
        self.store = orchestration.OrchestrationStore(
            self.tmp / "orchestration.json")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_main_session_binding_and_activity_aggregation(self):
        run = self.store.create_run({
            "objective": "会话绑定的 Run", "workspaceId": "ws-1",
            "mainSessionId": "ags-aaaaaaaaaaaa",
            "workerCmd": "printf worker", "agentName": "Codex CLI",
        })
        self.assertEqual(run["mainSessionId"], "ags-aaaaaaaaaaaa")
        self.store.create_run({
            "objective": "别的会话", "workspaceId": "ws-1",
            "mainSessionId": "ags-bbbbbbbbbbbb",
            "workerCmd": "printf worker",
        })
        with self.assertRaises(orchestration.OrchestrationError) as bad:
            self.store.create_run({
                "objective": "bad", "workspaceId": "ws-1",
                "mainSessionId": "bad session id!",
            })
        self.assertEqual(bad.exception.code, "bad_main_session")
        task = self.store.add_task(run["id"], {
            "title": "实现会话中心", "spec": "spec",
        })
        dispatch = self.store.create_dispatch(task["id"])
        self.store.record_tool(
            dispatch["id"], "Bash",
            {"command": "echo hi"}, result="R" * 900, ok=True)
        self.store.create_gate(task["id"], {
            "question": "是否继续？", "dispatchId": dispatch["id"],
        })
        work = self.store.session_work("ags-aaaaaaaaaaaa", 60)
        self.assertEqual(len(work["runs"]), 1)
        self.assertEqual(work["runs"][0]["id"], run["id"])
        self.assertEqual(work["runs"][0]["taskCount"], 1)
        self.assertEqual(work["runs"][0]["activeCount"], 1)
        kinds = {row["kind"] for row in work["activity"]}
        self.assertIn("run_created", kinds)
        self.assertIn("task_status", kinds)
        self.assertIn("worker_tool", kinds)
        self.assertIn("worker_ask", kinds)
        tool_row = next(
            row for row in work["activity"] if row["kind"] == "worker_tool")
        self.assertLessEqual(len(tool_row["detail"]), 500)
        self.assertEqual(tool_row["dispatchId"], dispatch["id"])
        self.assertEqual(work["summary"]["activeWorkers"], 1)
        self.assertEqual(work["summary"]["waitingGates"], 1)
        other = self.store.session_work("ags-bbbbbbbbbbbb", 60)
        self.assertEqual(len(other["runs"]), 1)
        self.assertNotEqual(other["runs"][0]["id"], run["id"])
        empty = self.store.session_work("ags-cccccccccccc", 60)
        self.assertEqual(empty["runs"], [])
        self.assertEqual(empty["activity"], [])


if __name__ == "__main__":
    unittest.main()
