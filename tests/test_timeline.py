#!/usr/bin/env python3
"""Timeline adapter, state machine, run adapter and real-bridge tests."""
from __future__ import annotations

import http.client
import json
import os
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import timeline  # noqa: E402

BRIDGE = ROOT / "bridge.py"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"

SAMPLE_CLAUDE = "\n".join([
    '{"type":"user","uuid":"u1","parentUuid":null,'
    '"timestamp":"2026-12-17T14:05:00.000Z","sessionId":"sess-claude-001",'
    '"cwd":"/home/user/my-app","isSidechain":false,'
    '"message":{"role":"user","content":"登录后回到原来的页面。",'
    '"origin":{"kind":"human"}}}',
    '{"type":"assistant","uuid":"a1","parentUuid":"u1",'
    '"timestamp":"2026-12-17T14:12:03.000Z","sessionId":"sess-claude-001",'
    '"cwd":"/home/user/my-app","isSidechain":false,'
    '"message":{"role":"assistant","content":['
    '{"type":"text","text":"已在 redirect.ts 保存 returnTo。"},'
    '{"type":"tool_use","name":"Edit","input":{"file_path":"src/auth/redirect.ts","diff":"+24 -3"}}]}}',
    '{"type":"user","uuid":"u2","parentUuid":"a1",'
    '"timestamp":"2026-12-17T14:12:04.000Z","sessionId":"sess-claude-001",'
    '"message":{"role":"user","content":[{"type":"tool_result",'
    '"tool_use_id":"a1","content":"已写入 src/auth/redirect.ts"}]}}',
    '{"type":"assistant","uuid":"a2","parentUuid":"u2",'
    '"timestamp":"2026-12-17T14:13:20.000Z","sessionId":"sess-claude-001",'
    '"isSidechain":false,"message":{"role":"assistant","content":['
    '{"type":"text","text":"已补 6 个登录回退调用。"}]}}',
    '{"type":"assistant","uuid":"s1","parentUuid":"a2",'
    '"timestamp":"2026-12-17T14:33:10.000Z","sessionId":"sess-claude-001",'
    '"isSidechain":true,"message":{"role":"assistant","content":['
    '{"type":"text","text":"子会话：补登录回退单测。"}]}}',
])

SAMPLE_CODEX = "\n".join([
    '{"timestamp":"2026-12-17T14:14:01.000Z","type":"session_meta",'
    '"payload":{"session_id":"sess-codex-001","cwd":"/home/user/my-app",'
    '"cli_version":"0.135.0"}}',
    '{"timestamp":"2026-12-17T14:14:02.000Z","type":"event_msg",'
    '"payload":{"type":"user_message","message":"登录页算限流吗？"}}',
    '{"timestamp":"2026-12-17T14:15:10.000Z","type":"response_item",'
    '"payload":{"type":"function_call","name":"read_file",'
    '"arguments":"{\\"file_path\\":\\"src/middleware/rates.ts\\"}"}}',
    '{"timestamp":"2026-12-17T14:20:40.000Z","type":"response_item",'
    '"payload":{"type":"message","role":"assistant","content":['
    '{"type":"text","text":"只限 /api/* 接口，登录页不算限流。"}]}}',
    '{"timestamp":"2026-12-17T14:21:05.000Z","type":"response_item",'
    '"payload":{"type":"message","role":"assistant","content":['
    '{"type":"text","text":"已核对 rates.ts 黑白名单。"}]}}',
])


class FakeClock:
    def __init__(self, value=1_800_000_000_000):
        self.value = value

    def __call__(self):
        return self.value


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class FakeTimelineHandler:
    def __init__(self, headers=None, browser=True):
        self.browser = browser
        self.headers = headers or {}
        self.calls = []

    def send_json(self, payload, status=200):
        self.calls.append((status, payload))

    @property
    def status(self):
        return self.calls[-1][0]

    @property
    def payload(self):
        return self.calls[-1][1]


def timeline_http(store, gateway, method, path, qs=None, body=None,
                  handler=None, orchestration=None, redact=None,
                  worker_events=None):
    handler = handler or FakeTimelineHandler()

    def scrub(payload, secrets):
        if callable(redact):
            return redact(payload, secrets)
        if isinstance(payload, str):
            for secret in secrets:
                payload = payload.replace(str(secret), "[redacted]")
            return payload
        if isinstance(payload, list):
            return [scrub(item, secrets) for item in payload]
        if isinstance(payload, dict):
            return {key: scrub(value, secrets)
                    for key, value in payload.items()}
        return payload

    timeline.handle_http(
        handler, method, path, qs=qs, body=body, store=store,
        gateway=gateway, orchestration=orchestration,
        all_secrets=lambda: ["all-secret"], run_secrets=lambda _run_id: [
            "run-secret"], redact=scrub, worker_events=worker_events)
    return handler


def sanitized_environment():
    env = {}
    for key, value in os.environ.items():
        if any(key.startswith(prefix) for prefix in (
                "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
                "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
                "ARK_", "WORKBUDDY_", "OLLAMA_")):
            continue
        env[key] = value
    return env


class TimelineAdapterTest(unittest.TestCase):
    def test_claude_and_codex_adapters(self):
        claude = timeline.adapt_text(SAMPLE_CLAUDE)
        self.assertEqual(claude["session"]["adapter"], "claude")
        self.assertEqual(claude["session"]["id"], "sess-claude-001")
        self.assertEqual(claude["session"]["cwd"], "/home/user/my-app")
        self.assertEqual(len(claude["nodes"]), 4)
        types = [node["type"] for node in claude["nodes"]]
        self.assertEqual(types, ["user", "result", "result", "child_node"])
        first_result = claude["nodes"][1]
        self.assertEqual(first_result["agent"], "claude")
        self.assertEqual(first_result["status"], "delivered")
        self.assertEqual(first_result["title"], "Claude Code")
        self.assertTrue(first_result["actions"])
        self.assertIn("Edit", first_result["actions"][0]["text"])
        self.assertEqual(first_result["time"], "14:12")
        self.assertEqual(claude["nodes"][3]["status"], "delivered")
        self.assertTrue(any(
            edge["from"] == "u1" and edge["to"] == "s1" and
            edge["kind"] == "replied" for edge in claude["edges"]))

        codex = timeline.adapt_text(SAMPLE_CODEX)
        self.assertEqual(codex["session"]["adapter"], "codex")
        self.assertEqual(codex["session"]["id"], "sess-codex-001")
        self.assertEqual(len(codex["nodes"]), 3)
        self.assertEqual([n["type"] for n in codex["nodes"]],
                         ["user", "result", "result"])
        self.assertEqual(codex["nodes"][1]["actions"][0]["icon"], "▶")
        self.assertIn("rates.ts", codex["nodes"][1]["actions"][0]["text"])
        self.assertTrue(codex["edges"])
        self.assertEqual(codex["edges"][0]["kind"], "replied")

    def test_adapter_validation_and_empty(self):
        self.assertEqual(
            timeline.adapt_text("")["session"]["messageCount"], 0)
        self.assertEqual(
            len(timeline.adapt_text(SAMPLE_CODEX, "codex")["nodes"]), 3)
        with self.assertRaises(timeline.TimelineError):
            timeline.adapt_text("x", "unknown")
        with self.assertRaises(timeline.TimelineError):
            timeline.adapt_text(123)
        with self.assertRaises(timeline.TimelineError):
            timeline.adapt_text("x" * (timeline.MAX_IMPORT_CHARS + 1))
        lines = "\n".join(['{"type":"user","uuid":"u%d"}' % i
                           for i in range(timeline.MAX_IMPORT_LINES + 1)])
        with self.assertRaises(timeline.TimelineError):
            timeline.adapt_text(lines)


class TimelineStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-timeline-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(mode=0o700)
        self.clock = FakeClock()
        self.redact_calls = []

        def redact(text):
            self.redact_calls.append(text)
            return text.replace("top-secret-token", "[redacted]")

        self.redact = redact
        self.store = timeline.TimelineStore(
            self.state, redact=redact, clock=self.clock)
        self.broker = timeline.BrokerGateway(self.store)

    def tearDown(self):
        self.tmp.cleanup()

    def test_ingest_and_persistence(self):
        adapted = timeline.adapt_text(SAMPLE_CLAUDE)
        result = self.broker.ingest_adapted(
            "sess-claude-001", adapted, {"title": "登录回跳"})
        self.assertEqual(result["session"]["title"], "登录回跳")
        self.assertEqual(len(result["nodes"]), 4)
        self.assertTrue(any(
            edge["kind"] == "child" and edge["from"] == "a2"
            for edge in result["edges"]))
        self.assertEqual(timeline.adapt_text(SAMPLE_CLAUDE)["session"]
                         ["messageCount"], 4)
        self.assertEqual(
            stat.S_IMODE((self.state / "timeline.json").stat().st_mode),
            0o600)

        reloaded = timeline.TimelineStore(
            self.state, redact=self.redact, clock=self.clock)
        listed = reloaded.list_sessions()
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["id"], "sess-claude-001")
        self.assertEqual(listed[0]["summary"]["messageCount"], 4)
        got = reloaded.timeline("sess-claude-001")
        self.assertEqual(len(got["nodes"]), 4)
        self.assertIsInstance(got["nodes"][0]["ts"], int)
        # Same node ids in another session must not collide.
        self.broker.ingest_adapted("sess-other", adapted, {})
        self.assertEqual(
            len(self.store.timeline("sess-other")["nodes"]), 4)
        self.assertEqual(
            len(self.store.timeline("sess-claude-001")["nodes"]), 4)

    def test_corrupt_store_backup(self):
        path = self.state / "timeline.json"
        path.write_text("{not json", encoding="utf-8")
        store = timeline.TimelineStore(self.state, clock=self.clock)
        self.assertEqual(store.list_sessions(), [])
        backups = list(self.state.glob("timeline.json.corrupt-*"))
        self.assertEqual(len(backups), 1)

    def test_broker_state_machine_and_summary(self):
        self.clock.value = 1000
        out = self.broker.handle("outbound", "sess-chat", {
            "messageId": "m1", "from": "claude", "target": "codex",
            "body": "登录页算限流吗？", "ts": 1000})
        self.assertTrue(out["ok"])
        self.assertEqual(out["node"]["status"], "waiting")
        # Session auto-created for broker-only session.
        self.assertIsNotNone(self.store.get_session("sess-chat"))

        delivered = self.broker.handle(
            "delivered", "sess-chat", {"messageId": "m1"})
        self.assertTrue(delivered["ok"])
        self.assertEqual(delivered["node"]["status"], "delivered")

        reply = self.broker.handle("reply", "sess-chat", {
            "messageId": "m1", "from": "codex", "body": "只限 /api/*。",
            "ts": 61000})
        self.assertTrue(reply["ok"], reply)
        self.assertEqual(reply["durationSec"], 60)
        self.assertEqual(reply["outbound"]["status"], "replied")
        self.assertEqual(reply["outbound"]["durationText"], "1 分钟")
        self.assertEqual(reply["replyNode"]["parentId"], "m1")
        self.assertTrue(any(
            edge["kind"] == "replied" and edge["label"] == "1 分钟"
            for edge in self.store.edges_of_session("sess-chat")))

        # Terminal state rejects duplicate replies.
        again = self.broker.handle("reply", "sess-chat", {
            "messageId": "m1", "body": "重复回复"})
        self.assertFalse(again["ok"])

        self.broker.handle("outbound", "sess-chat", {
            "messageId": "m2", "target": "antigravity",
            "body": "通知设置页带上回跳"})
        failed = self.broker.handle("failed", "sess-chat", {
            "messageId": "m2", "reason": "没有送达"})
        self.assertTrue(failed["ok"])
        self.assertEqual(failed["node"]["status"], "failed")
        self.assertEqual(failed["node"]["failReason"], "没有送达")

        inbound = self.broker.handle("inbound", "sess-chat", {
            "messageId": "m-in", "from": "deepseek",
            "body": "定价页要带回跳吗？"})
        self.assertTrue(inbound["ok"])
        self.assertEqual(inbound["node"]["status"], "in")
        self.assertTrue(any(
            edge["kind"] == "inbound"
            for edge in self.store.edges_of_session("sess-chat")))

        missing = self.broker.handle("outbound", "sess-chat", {})
        self.assertFalse(missing["ok"])
        self.assertIn("缺少字段 target", missing["errors"])
        bad_type = self.broker.handle("bogus", "sess-chat", {})
        self.assertFalse(bad_type["ok"])
        bad_session = self.broker.handle(
            "outbound", "../bad", {"target": "codex"})
        self.assertFalse(bad_session["ok"])

        summary = self.store.summary("sess-chat")
        self.assertEqual(summary["repliedCount"], 1)
        self.assertEqual(summary["failedCount"], 1)
        self.assertEqual(summary["totalSec"], 60)
        self.assertEqual(summary["messageCount"], 4)

    def test_events_and_limits(self):
        self.broker.handle("outbound", "sess-ev", {
            "messageId": "a", "target": "codex", "ts": 1000})
        self.broker.handle("inbound", "sess-ev", {
            "messageId": "m-in", "from": "deepseek",
            "body": "later", "ts": 5000})
        events = self.store.events("sess-ev", since=2000)
        self.assertEqual([n["id"] for n in events["nodes"]], ["m-in"])
        self.assertTrue(events["edges"])
        all_events = self.store.events("sess-ev", since="bogus")
        self.assertEqual(len(all_events["nodes"]), 2)

        # Redaction applies on ingress.
        self.broker.handle("outbound", "sess-ev", {
            "messageId": "secret", "target": "codex",
            "body": "token top-secret-token here"})
        node = self.store.find_node("sess-ev", "secret")
        self.assertNotIn("top-secret-token", json.dumps(node))
        self.assertIn("[redacted]", node["body"])
        raw = (self.state / "timeline.json").read_text(encoding="utf-8")
        self.assertNotIn("top-secret-token", raw)

    def test_import_helper_validation_and_session_cap(self):
        store = timeline.TimelineStore(
            self.state, redact=self.redact, clock=self.clock)
        gateway = timeline.BrokerGateway(store)
        result = timeline.import_jsonl(store, gateway, {
            "content": SAMPLE_CODEX, "fileName": "codex-log.jsonl"})
        self.assertEqual(result["session"]["id"], "sess-codex-001")
        self.assertEqual(result["session"]["title"], "codex-log.jsonl")
        with self.assertRaises(timeline.TimelineError):
            timeline.import_jsonl(store, gateway, {})
        with self.assertRaises(timeline.TimelineError):
            timeline.import_jsonl(store, gateway, {"content": "not json"})

        # Bounded session count evicts the oldest session.
        old_cap = timeline.MAX_SESSIONS
        timeline.MAX_SESSIONS = 3
        try:
            for index in range(3):
                store.ensure_session("sess-%d" % index)
                self.clock.value += 1000
            store.ensure_session("sess-last")
            ids = [row["id"] for row in store.list_sessions()]
            self.assertLessEqual(len(ids), 3)
            self.assertIn("sess-last", ids)
        finally:
            timeline.MAX_SESSIONS = old_cap

    def test_session_rename_delete_and_isolation(self):
        self.broker.handle("outbound", "sess-a", {
            "messageId": "a1", "target": "codex", "ts": 1000})
        self.broker.handle("outbound", "sess-b", {
            "messageId": "b1", "target": "claude", "ts": 2000})

        renamed = self.store.rename_session("sess-a", "  登录回跳  ")
        self.assertEqual(renamed["title"], "登录回跳")
        self.assertEqual(
            stat.S_IMODE((self.state / "timeline.json").stat().st_mode),
            0o600)
        for bad_title in ("", "   ", "x" * 81, None, 123):
            with self.assertRaises(timeline.TimelineError) as raised:
                self.store.rename_session("sess-a", bad_title)
            self.assertEqual(raised.exception.status, 400)
            self.assertEqual(raised.exception.code, "invalid_title")
        with self.assertRaises(timeline.TimelineError) as missing_rename:
            self.store.rename_session("sess-missing", "不存在")
        self.assertEqual(missing_rename.exception.status, 404)

        secret_named = self.store.rename_session(
            "sess-b", "token top-secret-token")
        self.assertNotIn("top-secret-token", json.dumps(secret_named))
        self.assertEqual(secret_named["title"], "token [redacted]")

        reloaded = timeline.TimelineStore(
            self.state, redact=self.redact, clock=self.clock)
        self.assertEqual(reloaded.get_session("sess-a")["title"], "登录回跳")

        removed = self.store.delete_session("sess-a")
        self.assertTrue(removed["ok"])
        self.assertEqual(removed["deleted"], "sess-a")
        self.assertIsNone(self.store.get_session("sess-a"))
        self.assertEqual(self.store.nodes_of_session("sess-a"), [])
        self.assertEqual(self.store.edges_of_session("sess-a"), [])
        self.assertIsNotNone(self.store.get_session("sess-b"))
        self.assertEqual(len(self.store.nodes_of_session("sess-b")), 1)
        self.assertTrue((self.state / "timeline.json").exists())
        self.assertEqual(
            stat.S_IMODE((self.state / "timeline.json").stat().st_mode),
            0o600)

        reloaded_after_delete = timeline.TimelineStore(
            self.state, redact=self.redact, clock=self.clock)
        self.assertIsNone(reloaded_after_delete.get_session("sess-a"))
        self.assertIsNotNone(reloaded_after_delete.get_session("sess-b"))
        with self.assertRaises(timeline.TimelineError) as missing_delete:
            self.store.delete_session("sess-a")
        self.assertEqual(missing_delete.exception.status, 404)

        self.store.ensure_session("sess-a")
        self.assertIsNotNone(self.store.get_session("sess-a"))

    def test_export_json_markdown_and_redaction(self):
        # Simulate legacy stored content that bypassed ingress redaction.
        raw_store = timeline.TimelineStore(self.state, clock=self.clock)
        raw_broker = timeline.BrokerGateway(raw_store)
        raw_broker.handle("outbound", "sess-export", {
            "messageId": "m1",
            "from": "claude",
            "target": "codex",
            "title": "发给 Codex",
            "body": "Authorization: Bearer abcdefgh12345678 "
                    "and top-secret-token",
            "ts": 1000,
        })
        raw_broker.handle("reply", "sess-export", {
            "messageId": "m1",
            "from": "codex",
            "title": "Codex 回复",
            "body": "收到 top-secret-token",
            "ts": 61000,
        })
        store = timeline.TimelineStore(
            self.state, redact=self.redact, clock=self.clock)

        json_text = store.export_session("sess-export", "json")
        self.assertIsInstance(json_text, str)
        exported = json.loads(json_text)
        self.assertEqual(exported["session"]["id"], "sess-export")
        self.assertEqual(len(exported["nodes"]), 2)
        self.assertEqual(len(exported["edges"]), 1)
        self.assertIn("summary", exported)
        self.assertNotIn("abcdefgh12345678", json_text)
        self.assertNotIn("top-secret-token", json_text)
        self.assertIn("[redacted]", json_text)

        markdown = store.export_session("sess-export", "markdown")
        self.assertIsInstance(markdown, str)
        self.assertIn("# 协作时间线：", markdown)
        self.assertIn("## 统计", markdown)
        self.assertIn("事件数：2", markdown)
        self.assertIn("已回复：1", markdown)
        self.assertIn("## 节点", markdown)
        self.assertIn("## 边关系", markdown)
        self.assertIn("`m1` →", markdown)
        self.assertNotIn("abcdefgh12345678", markdown)
        self.assertNotIn("top-secret-token", markdown)

        with self.assertRaises(timeline.TimelineError) as bad_format:
            store.export_session("sess-export", "yaml")
        self.assertEqual(bad_format.exception.status, 400)
        with self.assertRaises(timeline.TimelineError) as missing:
            store.export_session("sess-missing", "json")
        self.assertEqual(missing.exception.status, 404)


class RunTimelineAdapterTest(unittest.TestCase):
    def snapshot(self):
        return {
            "run": {
                "id": "run-tl1", "objective": "修复登录回跳与限流",
                "workspaceId": "ws-demo", "mode": "board",
                "createdAt": "2026-12-17T06:00:00Z",
            },
            "tasks": [
                {"id": "t1", "title": "实现登录回跳"},
                {"id": "t2", "title": "检查限流"},
                {"id": "t3", "title": "补测试"},
            ],
            "dispatches": [
                {"id": "d1", "taskId": "t1", "agentName": "Codex CLI",
                 "status": "completed", "startedAt": "2026-12-17T06:01:00Z",
                 "endedAt": "2026-12-17T06:11:00Z",
                 "branch": "ao/d1", "diffStat": "2 files +20 -3"},
                {"id": "d2", "taskId": "t2", "agentName": "Claude Code",
                 "status": "failed", "startedAt": "2026-12-17T06:02:00Z",
                 "endedAt": "2026-12-17T06:03:00Z",
                 "error": "测试失败"},
                {"id": "d3", "taskId": "t3", "agentName": "Codex CLI",
                 "status": "running", "startedAt": "2026-12-17T06:12:00Z",
                 "parentDispatchId": "d1"},
                {"id": "d4", "taskId": "t1", "agentName": "Gemini CLI",
                 "status": "queued", "parentDispatchId": "d1"},
            ],
            "gates": [
                {"id": "g1", "dispatchId": "d1", "agentName": "Codex CLI",
                 "status": "resolved", "question": "是否允许修改旧测试？",
                 "options": ["允许", "不允许"],
                 "resolution": "允许最小更新",
                 "createdAt": "2026-12-17T06:05:00Z",
                 "resolvedAt": "2026-12-17T06:07:00Z"},
                {"id": "g2", "dispatchId": "d3", "agentName": "Codex CLI",
                 "status": "open", "question": "需要发布吗？",
                 "options": ["是", "否"],
                 "createdAt": "2026-12-17T06:13:00Z"},
            ],
            "messages": [
                {"id": "m1", "type": "system", "body": "task created",
                 "createdAt": "2026-12-17T06:00:01Z"},
                {"id": "m2", "type": "question", "subject": "Gate opened",
                 "body": "dup question", "taskId": "t1",
                 "dispatchId": "d1", "createdAt": "2026-12-17T06:05:00Z"},
                {"id": "m3", "type": "answer", "subject": "Gate resolved",
                 "body": "dup answer", "taskId": "t1",
                 "createdAt": "2026-12-17T06:07:00Z"},
                {"id": "m4", "type": "completion",
                 "subject": "Dispatch completed", "body": "completed",
                 "taskId": "t1", "dispatchId": "d1",
                 "createdAt": "2026-12-17T06:11:00Z"},
                {"id": "m5", "type": "coordinator",
                 "body": "已分派 4 个任务", "createdAt": "2026-12-17T06:00:30Z"},
                {"id": "m6", "type": "user", "body": "顺便补文档",
                 "createdAt": "2026-12-17T06:20:00Z"},
                {"id": "m7", "type": "worker_done", "dispatchId": "d3",
                 "body": "dup done", "taskId": "t3",
                 "createdAt": "2026-12-17T06:21:00Z"},
            ],
        }

    def test_run_adapter_nodes_edges_and_durations(self):
        data = timeline.adapt_run_timeline(self.snapshot())
        self.assertEqual(data["session"]["adapter"], "agent-office-run")
        self.assertEqual(data["session"]["id"], "run:run-tl1")
        self.assertIn("修复登录回跳", data["session"]["title"])
        nodes = {node["id"]: node for node in data["nodes"]}
        self.assertEqual(nodes["run-objective"]["type"], "user")
        self.assertIn("修复登录回跳", nodes["run-objective"]["body"])

        d1 = nodes["dispatch:d1"]
        self.assertEqual(d1["status"], "replied")
        self.assertEqual(d1["target"], "codex")
        self.assertEqual(d1["durationSec"], 600)
        self.assertEqual(d1["durationText"], "10 分钟")
        self.assertIn("实现登录回跳", d1["body"])
        self.assertTrue(any("ao/d1" in act["text"]
                            for act in d1["actions"]))
        self.assertIn("dispatch-reply:d1", nodes)
        self.assertEqual(nodes["dispatch-reply:d1"]["type"], "reply")
        self.assertEqual(nodes["dispatch-reply:d1"]["parentId"], "dispatch:d1")

        d2 = nodes["dispatch:d2"]
        self.assertEqual(d2["status"], "failed")
        self.assertEqual(d2["failReason"], "测试失败")
        self.assertEqual(d2["target"], "claude")
        d3 = nodes["dispatch:d3"]
        self.assertEqual(d3["status"], "active")
        d4 = nodes["dispatch:d4"]
        self.assertEqual(d4["status"], "waiting")
        self.assertEqual(d4["target"], "gemini")

        g1 = nodes["gate:g1"]
        self.assertEqual(g1["status"], "replied")
        self.assertEqual(g1["durationSec"], 120)
        self.assertEqual(g1["durationText"], "2 分钟")
        self.assertEqual(len(g1["actions"]), 2)
        self.assertEqual(nodes["gate-reply:g1"]["body"], "允许最小更新")
        g2 = nodes["gate:g2"]
        self.assertEqual(g2["status"], "active")
        self.assertNotIn("gate-reply:g2", nodes)

        # Coordinator, user and standalone messages map; duplicates skipped.
        self.assertIn("msg:m5", nodes)
        self.assertEqual(nodes["msg:m5"]["type"], "result")
        self.assertEqual(nodes["msg:m5"]["agent"], "coordinator")
        self.assertIn("msg:m6", nodes)
        self.assertEqual(nodes["msg:m6"]["type"], "user")
        self.assertNotIn("msg:m2", nodes)
        self.assertNotIn("msg:m3", nodes)
        self.assertNotIn("msg:m4", nodes)
        self.assertNotIn("msg:m7", nodes)

        kinds = {}
        for edge in data["edges"]:
            kinds[edge["kind"]] = kinds.get(edge["kind"], 0) + 1
        self.assertEqual(kinds.get("replied"), 3)  # d1, g1, coordinator
        self.assertEqual(kinds.get("failed"), 1)
        self.assertEqual(kinds.get("child"), 2)
        # Timestamps are numeric and sorted ascending.
        stamps = [node["ts"] for node in data["nodes"]]
        self.assertEqual(stamps, sorted(stamps))
        self.assertEqual(data["summary"]["failedCount"], 1)
        self.assertEqual(data["summary"]["repliedCount"], 2)
        self.assertEqual(data["session"]["messageCount"],
                         len(data["nodes"]))

    def test_run_adapter_includes_worker_activity_steps(self):
        snapshot = self.snapshot()
        snapshot["workerEvents"] = {
            "d1": [
                {"kind": "text", "text": "先复现登录回跳"},
                {"kind": "tool", "id": "tool-1", "name": "Bash",
                 "command": "pytest -q", "output": "3 passed",
                 "status": "done"},
                {"kind": "tool", "id": "tool-2", "name": "Edit",
                 "command": "app.py", "output": "", "status": "failed"},
            ],
        }
        data = timeline.adapt_run_timeline(snapshot)
        nodes = {node["id"]: node for node in data["nodes"]}
        step0 = nodes["step:d1:0"]
        self.assertEqual(step0["type"], "step")
        self.assertEqual(step0["parentId"], "dispatch:d1")
        self.assertIn("先复现登录回跳", step0["body"])
        step1 = nodes["step:d1:1"]
        self.assertEqual(step1["type"], "tool")
        self.assertEqual(step1["title"], "Bash")
        self.assertIn("pytest -q", step1["body"])
        self.assertIn("3 passed", step1["body"])
        self.assertEqual(nodes["step:d1:2"]["status"], "failed")
        ids = [node["id"] for node in data["nodes"]]
        self.assertLess(ids.index("dispatch:d1"), ids.index("step:d1:0"))
        self.assertLess(ids.index("step:d1:2"),
                        ids.index("dispatch-reply:d1"))
        self.assertFalse(any(key.startswith("step:d2") for key in nodes))
        # Timestamps stay within the dispatch window and sorted.
        self.assertGreaterEqual(step0["ts"], nodes["dispatch:d1"]["ts"])
        self.assertLessEqual(step1["ts"], nodes["dispatch-reply:d1"]["ts"])
        stamps = [node["ts"] for node in data["nodes"]]
        self.assertEqual(stamps, sorted(stamps))

    def test_run_adapter_bounds_worker_activity_steps(self):
        snapshot = self.snapshot()
        snapshot["workerEvents"] = {
            "d1": [{"kind": "tool", "name": "Bash",
                    "command": "echo %d" % index}
                   for index in range(100)],
        }
        data = timeline.adapt_run_timeline(snapshot)
        steps = [node for node in data["nodes"]
                 if node["id"].startswith("step:d1:")]
        self.assertEqual(len(steps), 80)

    def test_run_adapter_requires_run(self):
        with self.assertRaises(timeline.TimelineError):
            timeline.adapt_run_timeline({})
        with self.assertRaises(timeline.TimelineError):
            timeline.adapt_run_timeline({"run": {"id": ""}})


class StaticOrchestration:
    def __init__(self, snapshot):
        self.value = snapshot

    def snapshot(self, run_id, include_diff=False):
        if not self.value or run_id != self.value["run"]["id"]:
            raise timeline.TimelineError(
                "run not found", "run_not_found", 404)
        return self.value


class TimelineHttpRoutesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-timeline-http-")
        self.state = Path(self.tmp.name) / "state"
        self.state.mkdir(mode=0o700)
        self.store = timeline.TimelineStore(
            self.state,
            redact=lambda text: text.replace("top-secret-token", "[redacted]"),
            clock=FakeClock())
        self.gateway = timeline.BrokerGateway(self.store)
        self.gateway.handle("outbound", "sess-a", {
            "messageId": "a1",
            "target": "codex",
            "body": "top-secret-token all-secret",
            "ts": 1000,
        })
        self.gateway.handle("outbound", "sess-b", {
            "messageId": "b1",
            "target": "claude",
            "body": "保留会话",
            "ts": 2000,
        })

    def tearDown(self):
        self.tmp.cleanup()

    def test_patch_delete_and_export_routes(self):
        handler = timeline_http(
            self.store, self.gateway, "PATCH",
            "/timeline/sessions/sess-a", body={"title": "  登录回跳  "})
        self.assertEqual(handler.status, 200, handler.payload)
        self.assertEqual(handler.payload["session"]["title"], "登录回跳")

        empty = timeline_http(
            self.store, self.gateway, "PATCH",
            "/timeline/sessions/sess-a", body={"title": "   "})
        self.assertEqual(empty.status, 400)
        self.assertEqual(empty.payload["code"], "invalid_title")
        missing_title = timeline_http(
            self.store, self.gateway, "PATCH",
            "/timeline/sessions/sess-a", body={})
        self.assertEqual(missing_title.status, 400)
        too_long = timeline_http(
            self.store, self.gateway, "PATCH",
            "/timeline/sessions/sess-a", body={"title": "长" * 81})
        self.assertEqual(too_long.status, 400)
        missing = timeline_http(
            self.store, self.gateway, "PATCH",
            "/timeline/sessions/missing", body={"title": "新标题"})
        self.assertEqual(missing.status, 404)

        exported = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/sessions/sess-a/export",
            qs={"format": ["json"]})
        self.assertEqual(exported.status, 200)
        self.assertEqual(exported.payload["format"], "json")
        raw_content = exported.payload["content"]
        self.assertIsInstance(raw_content, str)
        self.assertNotIn("top-secret-token", raw_content)
        self.assertNotIn("all-secret", raw_content)
        parsed = json.loads(raw_content)
        self.assertEqual(parsed["session"]["id"], "sess-a")
        self.assertEqual(len(parsed["nodes"]), 1)

        markdown_handler = FakeTimelineHandler(
            headers={"Accept": "text/markdown"})
        markdown = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/sessions/sess-a/export",
            handler=markdown_handler)
        self.assertEqual(markdown.status, 200)
        self.assertEqual(markdown.payload["format"], "markdown")
        self.assertIn("## 节点", markdown.payload["content"])
        self.assertIn("## 边关系", markdown.payload["content"])
        self.assertNotIn("top-secret-token", markdown.payload["content"])

        suffix_json = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/sessions/sess-a/export.json")
        self.assertEqual(suffix_json.status, 200)
        self.assertEqual(suffix_json.payload["format"], "json")
        invalid_format = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/sessions/sess-a/export",
            qs={"format": ["yaml"]})
        self.assertEqual(invalid_format.status, 400)
        self.assertEqual(invalid_format.payload["code"], "invalid_format")
        missing_export = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/sessions/missing/export",
            qs={"format": ["json"]})
        self.assertEqual(missing_export.status, 404)

        removed = timeline_http(
            self.store, self.gateway, "DELETE",
            "/timeline/sessions/sess-b")
        self.assertEqual(removed.status, 200, removed.payload)
        self.assertTrue(removed.payload["ok"])
        self.assertIsNone(self.store.get_session("sess-b"))
        self.assertIsNotNone(self.store.get_session("sess-a"))
        missing_delete = timeline_http(
            self.store, self.gateway, "DELETE",
            "/timeline/sessions/sess-b")
        self.assertEqual(missing_delete.status, 404)
        unauthorized = timeline_http(
            self.store, self.gateway, "GET", "/timeline/sessions",
            handler=FakeTimelineHandler(browser=False))
        self.assertEqual(unauthorized.status, 401)

    def test_receipt_route_and_run_version_fields(self):
        created = timeline_http(
            self.store, self.gateway, "POST",
            "/timeline/sessions/sess-receipt/receipt", body={
                "event": "outbound",
                "messageId": "r1",
                "from": "claude",
                "target": "codex",
                "body": "需要确认",
                "ts": 1000,
            })
        self.assertEqual(created.status, 200, created.payload)
        self.assertEqual(created.payload["node"]["status"], "waiting")
        self.assertTrue(created.payload["result"]["ok"])

        invalid_event = timeline_http(
            self.store, self.gateway, "POST",
            "/timeline/sessions/sess-receipt/receipt", body={
                "event": "bogus", "messageId": "r1"})
        self.assertEqual(invalid_event.status, 400)
        self.assertEqual(invalid_event.payload["code"], "invalid_event")

        reply = timeline_http(
            self.store, self.gateway, "POST",
            "/timeline/sessions/sess-receipt/receipt", body={
                "event": "reply",
                "messageId": "r1",
                "from": "codex",
                "body": "已确认",
                "ts": 61000,
            })
        self.assertEqual(reply.status, 200, reply.payload)
        self.assertEqual(reply.payload["result"]["durationSec"], 60)
        self.assertEqual(
            reply.payload["result"]["outbound"]["status"], "replied")
        self.assertEqual(
            reply.payload["result"]["replyNode"]["body"], "已确认")
        duplicate = timeline_http(
            self.store, self.gateway, "POST",
            "/timeline/sessions/sess-receipt/receipt", body={
                "event": "reply", "messageId": "r1", "body": "重复"})
        self.assertEqual(duplicate.status, 422)
        self.assertEqual(duplicate.payload["code"], "broker_rejected")

        self.gateway.handle("outbound", "sess-receipt", {
            "messageId": "r2", "target": "codex", "ts": 2000})
        missing_reason = timeline_http(
            self.store, self.gateway, "POST",
            "/timeline/sessions/sess-receipt/receipt", body={
                "event": "failed", "messageId": "r2"})
        self.assertEqual(missing_reason.status, 422)
        failed = timeline_http(
            self.store, self.gateway, "POST",
            "/timeline/sessions/sess-receipt/receipt", body={
                "event": "failed",
                "messageId": "r2",
                "reason": "进程未启动",
            })
        self.assertEqual(failed.status, 200, failed.payload)
        self.assertEqual(failed.payload["node"]["status"], "failed")
        self.assertEqual(failed.payload["node"]["failReason"], "进程未启动")

        self.gateway.handle("outbound", "sess-receipt", {
            "messageId": "r3", "target": "codex", "ts": 3000})
        delivered = timeline_http(
            self.store, self.gateway, "POST",
            "/timeline/sessions/sess-receipt/receipt", body={
                "event": "delivered", "messageId": "r3"})
        self.assertEqual(delivered.status, 200, delivered.payload)
        self.assertEqual(delivered.payload["node"]["status"], "delivered")

        snapshot = {
            "run": {
                "id": "run-version",
                "objective": "包含 run-secret 的旧目标",
                "workspaceId": "ws-demo",
                "createdAt": "2026-12-17T06:00:00Z",
                "updatedAt": "2026-12-17T06:10:00Z",
            },
            "tasks": [{"id": "t1", "title": "任务一"}],
            "dispatches": [{
                "id": "d1",
                "taskId": "t1",
                "agentName": "Codex CLI",
                "status": "running",
                "startedAt": "2026-12-17T06:01:00Z",
            }],
            "messages": [],
            "gates": [],
        }
        orchestration = StaticOrchestration(snapshot)
        first = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/runs/run-version", qs={"since": ["0"]},
            orchestration=orchestration)
        self.assertEqual(first.status, 200, first.payload)
        self.assertIsInstance(first.payload["updatedAt"], int)
        self.assertEqual(len(first.payload["fingerprint"]), 64)
        self.assertEqual(
            first.payload["timeline"]["fingerprint"],
            first.payload["fingerprint"])
        self.assertEqual(
            first.payload["timeline"]["updatedAt"],
            first.payload["updatedAt"])
        self.assertTrue(first.payload["timeline"]["nodes"])
        self.assertNotIn("run-secret", json.dumps(first.payload))

        second = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/runs/run-version", orchestration=orchestration)
        self.assertEqual(
            second.payload["fingerprint"], first.payload["fingerprint"])
        self.assertEqual(
            second.payload["updatedAt"], first.payload["updatedAt"])

        snapshot["run"]["objective"] = "新的目标"
        snapshot["run"]["updatedAt"] = "2026-12-17T06:11:00Z"
        changed = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/runs/run-version", orchestration=orchestration)
        self.assertNotEqual(
            changed.payload["fingerprint"], first.payload["fingerprint"])
        self.assertGreater(
            changed.payload["updatedAt"], first.payload["updatedAt"])
        objective = next(
            node for node in changed.payload["timeline"]["nodes"]
            if node["id"] == "run-objective")
        self.assertEqual(objective["body"], "新的目标")

    def test_run_route_attaches_worker_events_and_swallows_errors(self):
        snapshot = {
            "run": {"id": "run-activity", "objective": "带活动的工作",
                    "workspaceId": "ws-demo",
                    "createdAt": "2026-12-17T06:00:00Z"},
            "tasks": [{"id": "t1", "title": "任务一"}],
            "dispatches": [
                {"id": "d1", "taskId": "t1", "agentName": "Claude Code",
                 "status": "running",
                 "startedAt": "2026-12-17T06:01:00Z"},
                {"id": "d2", "taskId": "t1", "agentName": "Codex CLI",
                 "status": "running",
                 "startedAt": "2026-12-17T06:01:30Z"},
            ],
            "messages": [], "gates": [],
        }
        calls = []

        def worker_events(dispatch):
            calls.append(dispatch.get("id"))
            if dispatch.get("id") == "d2":
                raise RuntimeError("log unreadable")
            return [{"kind": "tool", "id": "tool-1", "name": "Bash",
                     "command": "pytest -q", "output": "3 passed",
                     "status": "done"}]

        response = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/runs/run-activity",
            orchestration=StaticOrchestration(snapshot),
            worker_events=worker_events)
        self.assertEqual(response.status, 200, response.payload)
        nodes = {n["id"]: n for n in response.payload["timeline"]["nodes"]}
        self.assertIn("step:d1:0", nodes)
        self.assertEqual(nodes["step:d1:0"]["type"], "tool")
        self.assertEqual(nodes["step:d1:0"]["parentId"], "dispatch:d1")
        self.assertFalse(any(key.startswith("step:d2") for key in nodes))
        self.assertEqual(sorted(calls), ["d1", "d2"])
        first_fp = response.payload["fingerprint"]

        def more_events(dispatch):
            if dispatch.get("id") == "d1":
                return [
                    {"kind": "tool", "id": "tool-1", "name": "Bash",
                     "command": "pytest -q", "output": "3 passed",
                     "status": "done"},
                    {"kind": "text", "text": "测试通过"},
                ]
            return []

        second = timeline_http(
            self.store, self.gateway, "GET",
            "/timeline/runs/run-activity",
            orchestration=StaticOrchestration(snapshot),
            worker_events=more_events)
        self.assertNotEqual(second.payload["fingerprint"], first_fp)
        ids = [n["id"] for n in second.payload["timeline"]["nodes"]]
        self.assertIn("step:d1:1", ids)


class TimelineBridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-timeline-bridge-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.session = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        self.providers = self.state / "providers.json"
        self.providers.write_text("{}", encoding="utf-8")
        self.providers.chmod(0o600)
        self.port = free_port()
        self.proc = None
        self.log = self.root / "bridge.log"
        env = sanitized_environment()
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
        with self.log.open("ab") as handle:
            self.proc = subprocess.Popen(
                [sys.executable, "-B", "-I", str(BRIDGE),
                 "--port", str(self.port)],
                cwd=str(self.root), env=env,
                stdout=handle, stderr=subprocess.STDOUT)
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                status, _, _ = self.request("/health", session=False,
                                            origin=None)
                if status == 200:
                    break
            except Exception:
                pass
            time.sleep(0.05)
        else:
            self.fail("bridge did not start: " +
                      self.log.read_text(encoding="utf-8",
                                         errors="replace")[-800:])

    def tearDown(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self.tmp.cleanup()

    def request(self, path, method="GET", body=None, session=True,
                headers=None, raw_body=None, origin=DEFAULT_ORIGIN):
        data = raw_body
        if data is None and body is not None:
            data = json.dumps(body).encode("utf-8")
        req_headers = {"Content-Type": "application/json"}
        if session:
            req_headers["X-Agent-Office-Session"] = self.session
        if origin:
            req_headers["Origin"] = origin
        if headers:
            req_headers.update(headers)
        conn = http.client.HTTPConnection(
            "127.0.0.1", self.port, timeout=20)
        try:
            conn.request(method, path, body=data, headers=req_headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else None
            return resp.status, payload, dict(resp.getheaders())
        finally:
            conn.close()

    def test_timeline_routes_import_broker_and_run(self):
        status, payload, _ = self.request("/timeline/sessions",
                                          session=False)
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], "unauthorized")

        status, payload, _ = self.request("/timeline/runs/missing-run")
        self.assertEqual(status, 404)

        # JSONL import with a secret-like bearer token gets redacted.
        content = SAMPLE_CLAUDE.replace(
            "登录后回到原来的页面。",
            "登录后回到原来的页面。Authorization: Bearer abcdefgh12345678")
        status, imported, _ = self.request(
            "/timeline/sessions/import", "POST", {
                "content": content, "fileName": "login.jsonl"})
        self.assertEqual(status, 200, imported)
        self.assertEqual(imported["timeline"]["session"]["id"],
                         "sess-claude-001")
        self.assertEqual(imported["timeline"]["session"]["title"],
                         "login.jsonl")
        self.assertEqual(len(imported["timeline"]["nodes"]), 4)
        raw_imported = json.dumps(imported, ensure_ascii=False)
        self.assertNotIn("abcdefgh12345678", raw_imported)
        self.assertIn("[redacted]", raw_imported)
        stored = (self.state / "timeline.json").read_text(encoding="utf-8")
        self.assertNotIn("abcdefgh12345678", stored)
        self.assertEqual(
            stat.S_IMODE((self.state / "timeline.json").stat().st_mode),
            0o600)

        status, listed, _ = self.request("/timeline/sessions")
        self.assertEqual(status, 200)
        self.assertEqual(listed["sessions"][0]["id"], "sess-claude-001")
        self.assertIn("summary", listed["sessions"][0])

        status, timeline_data, _ = self.request(
            "/timeline/sessions/sess-claude-001/timeline")
        self.assertEqual(status, 200)
        self.assertEqual(len(timeline_data["timeline"]["nodes"]), 4)
        self.assertEqual(
            timeline_data["timeline"]["summary"]["messageCount"], 4)

        status, exported_json, _ = self.request(
            "/timeline/sessions/sess-claude-001/export?format=json")
        self.assertEqual(status, 200, exported_json)
        self.assertEqual(exported_json["format"], "json")
        exported_data = json.loads(exported_json["content"])
        self.assertEqual(exported_data["session"]["id"], "sess-claude-001")
        self.assertEqual(len(exported_data["nodes"]), 4)
        self.assertNotIn("abcdefgh12345678", exported_json["content"])
        status, exported_md, _ = self.request(
            "/timeline/sessions/sess-claude-001/export",
            headers={"Accept": "text/markdown"})
        self.assertEqual(status, 200, exported_md)
        self.assertEqual(exported_md["format"], "markdown")
        self.assertIn("## 节点", exported_md["content"])
        self.assertIn("## 边关系", exported_md["content"])
        self.assertNotIn("abcdefgh12345678", exported_md["content"])

        latest_ts = max(node["ts"]
                        for node in timeline_data["timeline"]["nodes"])
        status, events, _ = self.request(
            "/timeline/sessions/sess-claude-001/events?since=%d" %
            latest_ts)
        self.assertEqual(status, 200)
        self.assertEqual(events["nodes"], [])
        self.assertTrue(events["edges"])

        status, missing, _ = self.request(
            "/timeline/sessions/missing/timeline")
        self.assertEqual(status, 404)

        status, bad_import, _ = self.request(
            "/timeline/sessions/import", "POST", {"content": "not json"})
        self.assertEqual(status, 400)

        # Broker receipts state machine.
        status, out, _ = self.request("/timeline/broker/outbound", "POST", {
            "sessionId": "sess-broker", "receipt": {
                "messageId": "m1", "from": "claude", "target": "codex",
                "body": "登录页算限流吗？", "ts": 1000}})
        self.assertEqual(status, 200, out)
        self.assertEqual(out["result"]["node"]["status"], "waiting")
        status, _delivered, _ = self.request(
            "/timeline/broker/delivered", "POST", {
                "sessionId": "sess-broker", "messageId": "m1"})
        self.assertEqual(status, 200)
        status, replied, _ = self.request("/timeline/broker/reply", "POST", {
            "sessionId": "sess-broker", "receipt": {
                "messageId": "m1", "from": "codex",
                "body": "只限 /api/*。", "ts": 61000}})
        self.assertEqual(status, 200, replied)
        self.assertEqual(replied["result"]["durationSec"], 60)
        status, rejected, _ = self.request("/timeline/broker/reply", "POST", {
            "sessionId": "sess-broker", "receipt": {
                "messageId": "m1", "body": "重复回复"}})
        self.assertEqual(status, 422)
        self.assertEqual(rejected["code"], "broker_rejected")
        status, invalid, _ = self.request(
            "/timeline/broker/outbound", "POST", {
                "sessionId": "sess-broker", "receipt": {"body": "no target"}})
        self.assertEqual(status, 422)
        self.assertIn("缺少字段 target", invalid["error"])
        status, broker_timeline, _ = self.request(
            "/timeline/sessions/sess-broker/timeline")
        self.assertEqual(status, 200)
        self.assertEqual(
            broker_timeline["timeline"]["summary"]["repliedCount"], 1)
        self.assertEqual(
            len(broker_timeline["timeline"]["nodes"]), 2)

        # Session-scoped convenience receipt route forwards to the gateway.
        status, receipt_out, _ = self.request(
            "/timeline/sessions/sess-receipt/receipt", "POST", {
                "event": "outbound",
                "messageId": "rr1",
                "from": "claude",
                "target": "codex",
                "body": "回执录入测试",
                "ts": 1000,
            })
        self.assertEqual(status, 200, receipt_out)
        self.assertEqual(receipt_out["node"]["status"], "waiting")
        status, receipt_reply, _ = self.request(
            "/timeline/sessions/sess-receipt/receipt", "POST", {
                "event": "reply",
                "messageId": "rr1",
                "from": "codex",
                "body": "收到",
                "ts": 61000,
            })
        self.assertEqual(status, 200, receipt_reply)
        self.assertEqual(receipt_reply["result"]["durationSec"], 60)
        status, receipt_duplicate, _ = self.request(
            "/timeline/sessions/sess-receipt/receipt", "POST", {
                "event": "reply",
                "messageId": "rr1",
                "body": "重复",
            })
        self.assertEqual(status, 422)
        self.assertEqual(receipt_duplicate["code"], "broker_rejected")

        # Live run timeline adapter through a real orchestration run.
        status, created, _ = self.request("/orchestration/runs", "POST", {
            "objective": "Timeline run bridge test",
            "workspaceId": "ws-timeline-test",
            "coordinatorCmd": "true", "coordinatorAgent": "noop",
            "workerCmd": "printf worker",
        })
        self.assertEqual(status, 201, created)
        run_id = created["run"]["id"]
        status, run_timeline, _ = self.request(
            "/timeline/runs/%s" % run_id)
        self.assertEqual(status, 200, run_timeline)
        data = run_timeline["timeline"]
        self.assertEqual(data["session"]["adapter"], "agent-office-run")
        self.assertEqual(data["session"]["id"], "run:" + run_id)
        self.assertTrue(any(
            node["type"] == "user" and
            "Timeline run bridge test" in node["body"]
            for node in data["nodes"]))
        self.assertIsInstance(run_timeline["updatedAt"], int)
        self.assertEqual(len(run_timeline["fingerprint"]), 64)
        self.assertEqual(data["fingerprint"], run_timeline["fingerprint"])
        self.assertEqual(data["updatedAt"], run_timeline["updatedAt"])
        status, run_timeline_again, _ = self.request(
            "/timeline/runs/%s" % run_id)
        self.assertEqual(status, 200)
        self.assertEqual(len(run_timeline_again["fingerprint"]), 64)
        self.assertGreaterEqual(
            run_timeline_again["updatedAt"], run_timeline["updatedAt"])

        status, wrong_method, _ = self.request(
            "/timeline/sessions", "POST", {})
        self.assertIn(status, (404, 405))


if __name__ == "__main__":
    unittest.main()
