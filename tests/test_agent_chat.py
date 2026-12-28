"""Tests for the main-session agent runtime (agent_chat + agent_chat_host)."""
import http.client
import json
import os
import secrets
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BRIDGE = ROOT / "bridge.py"
sys.path.insert(0, str(ROOT))

import agent_chat  # noqa: E402
import agent_permissions  # noqa: E402

DEFAULT_ORIGIN = "http://127.0.0.1:5173"

FAKE_CLI_SOURCE = r'''
import json, os, sys, time

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()

if "--version" in sys.argv[1:]:
    print("fake-claude 1.0")
    sys.exit(0)

resume_id = ""
args = sys.argv[1:]
if "--resume" in args:
    idx = args.index("--resume")
    if idx + 1 < len(args):
        resume_id = str(args[idx + 1])
session_id = resume_id or ("fake-session-" + os.urandom(4).hex())
init_done = False
waiting = None
request_counter = 0

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    try:
        obj = json.loads(raw)
    except Exception:
        continue
    typ = obj.get("type")
    if typ == "user":
        content = (obj.get("message") or {}).get("content") or []
        text = ""
        if isinstance(content, list):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "text":
                    text += str(block.get("text") or "")
        elif isinstance(content, str):
            text = content
        if not init_done:
            init_done = True
            emit({"type": "system", "subtype": "init", "session_id": session_id,
                  "cwd": os.getcwd(), "tools": ["Bash", "Read", "Edit", "Write"]})
            emit({"type": "system", "subtype": "thinking_tokens", "estimated_tokens": 1})
        emit({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "开始处理：" + text[:80]}]}})
        if "APPROVE" in text or "OTHERCMD" in text or "DANGER" in text:
            if "DANGER" in text:
                command = "sudo rm -rf /tmp/ao-danger-test"
                description = "危险测试命令"
            elif "OTHERCMD" in text:
                command = "printf second > second.txt"
                description = "另一条测试命令"
            else:
                command = "echo approved-test > approved.txt"
                description = "写入测试文件"
            request_counter += 1
            request_id = "req-%d" % request_counter
            emit({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "tool_use", "id": "tool-1", "name": "Bash",
                 "input": {"command": command}}]}})
            emit({"type": "control_request", "request_id": request_id, "request": {
                "subtype": "can_use_tool", "tool_name": "Bash", "display_name": "Bash",
                "input": {"command": command},
                "description": description}})
            waiting = text
        elif "STREAM" in text:
            for piece in ("实时", "流式", "文本"):
                emit({"type": "stream_event", "event": {
                    "type": "content_block_delta", "index": 0,
                    "delta": {"type": "text_delta", "text": piece}}})
            emit({"type": "stream_event", "event": {"type": "message_stop"}})
            emit({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "text", "text": "实时流式文本"}]}})
            emit({"type": "result", "subtype": "success", "is_error": False,
                  "session_id": session_id, "duration_ms": 20,
                  "total_cost_usd": 0.001, "result": "实时流式文本"})
        elif "SLOW" in text:
            time.sleep(0.45)
            emit({"type": "result", "subtype": "success", "is_error": False,
                  "session_id": session_id, "duration_ms": 450,
                  "total_cost_usd": 0.001, "result": "慢任务完成"})
        elif "FAILTURN" in text:
            emit({"type": "result", "subtype": "error_during_execution", "is_error": True,
                  "session_id": session_id, "duration_ms": 8,
                  "total_cost_usd": 0.001, "result": "模拟失败"})
        else:
            with open(os.path.join(os.getcwd(), "notes.txt"), "a", encoding="utf-8") as fh:
                fh.write(text + "\n")
            emit({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "text", "text": "已完成：" + text[:80]}]}})
            emit({"type": "result", "subtype": "success", "is_error": False,
                  "session_id": session_id, "duration_ms": 12,
                  "total_cost_usd": 0.002, "result": "已完成",
                  "usage": {"input_tokens": 120, "cache_read_input_tokens": 30,
                            "output_tokens": 8}})
    elif typ == "control_response":
        if waiting is not None:
            resp = (obj.get("response") or {}).get("response") or {}
            behavior = resp.get("behavior")
            emit({"type": "user", "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "tool-1",
                 "content": "命令已执行" if behavior == "allow" else "用户拒绝",
                 "is_error": behavior != "allow"}]}})
            emit({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "text", "text": "审批结果：" + str(behavior)}]}})
            emit({"type": "result", "subtype": "success", "is_error": False,
                  "session_id": session_id, "duration_ms": 5,
                  "total_cost_usd": 0.001, "result": "审批完成"})
            waiting = None
    elif typ == "control_request":
        req = obj.get("request") or {}
        if req.get("subtype") == "interrupt":
            emit({"type": "result", "subtype": "error_during_execution", "is_error": True,
                  "session_id": session_id, "duration_ms": 30,
                  "total_cost_usd": 0.001, "result": "已打断"})
'''


FAKE_CODEX_SOURCE = r"""
import json, sys

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()

if "--version" in sys.argv[1:]:
    print("codex-cli 0.179.0")
    sys.exit(0)

args = sys.argv[1:]
prompt = sys.stdin.read().strip()
thread_id = "codex-thread-1" if "resume" in args else "codex-thread-1"
emit({"type": "thread.started", "thread_id": thread_id})
emit({"type": "item.completed", "item": {"id": "item-1", "type": "agent_message",
     "text": "codex:" + prompt}})
emit({"type": "item.completed", "item": {"id": "item-2", "type": "command_execution",
     "command": "echo hi", "aggregated_output": "hi\n", "exit_code": 0}})
emit({"type": "turn.completed", "usage": {"input_tokens": 1, "output_tokens": 2}})
"""


def free_port():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def make_git_repo(path):
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "t@example.com",
           "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "t@example.com"}
    subprocess.run(["git", "-C", str(path), "init", "-q"], check=True, env=env)
    (path / "README.md").write_text("base\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(path), "add", "README.md"], check=True, env=env)
    subprocess.run(["git", "-C", str(path), "commit", "-q", "-m", "base"], check=True, env=env)
    return path


def write_fake_cli(directory, name="claude", source=FAKE_CLI_SOURCE):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    script = directory / name
    script.write_text("#!" + sys.executable + "\n" + source, encoding="utf-8")
    script.chmod(0o755)
    return script


class StubLocalAgents:
    def __init__(self, claude_path="", codex_path=""):
        self.claude_path = claude_path
        self.codex_path = codex_path

    def detect(self, force=False, include_missing=False):
        if self.claude_path:
            claude = {
                "id": "claude", "name": "Claude Code", "found": True,
                "executable": True, "available": True, "versionOk": True,
                "version": "fake-claude 1.0", "path": str(self.claude_path),
                "reason": "", "supportsModel": True, "supportsEffort": True,
                "supportedEfforts": ["low", "medium", "high"],
                "capabilities": {"permissionModes": ["supervised", "auto-edits", "auto"]},
            }
        else:
            claude = {
                "id": "claude", "name": "Claude Code", "found": False,
                "executable": False, "available": False, "versionOk": False,
                "version": "", "path": "", "reason": "not installed",
            }
        if self.codex_path:
            codex = {
                "id": "codex", "name": "Codex CLI", "found": True,
                "executable": True, "available": True, "versionOk": True,
                "version": "codex-cli 0.179.0", "path": str(self.codex_path),
                "reason": "", "supportsModel": True, "supportsEffort": True,
                "supportedEfforts": ["low", "medium", "high"],
                "capabilities": {"permissionModes": ["auto-edits"]},
            }
        else:
            codex = {
                "id": "codex", "name": "Codex CLI", "found": False,
                "executable": False, "available": False, "versionOk": False,
                "version": "", "path": "", "reason": "not installed",
            }
        return [claude, codex]

    def path_env(self):
        return os.environ.get("PATH") or "/usr/bin:/bin"

    @staticmethod
    def provider_agent_id(provider_id):
        return {"anthropic": "claude", "claude": "claude",
                "openai": "codex", "codex": "codex"}.get(
                    str(provider_id or "").lower(), "")


class AgentChatUnitTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-agent-chat-unit-")
        self.root = Path(self.tmp.name)
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.workspace = make_git_repo(self.root / "repo")
        self.fake_cli = write_fake_cli(self.root / "bin")
        self.local_agents = StubLocalAgents(str(self.fake_cli))
        agent_chat.configure(
            state_dir=self.state,
            root=ROOT,
            local_agents=self.local_agents,
            workspace_getter=lambda wid: (
                {"id": wid, "name": "测试工作区", "path": str(self.workspace)}
                if wid == "ws-test" else None),
            bridge_url=lambda: "http://127.0.0.1:1",
            path_env=self.local_agents.path_env,
        )
        self.created_ids = []

    def tearDown(self):
        for sid in self.created_ids:
            try:
                agent_chat._stop_session(sid)
            except Exception:
                pass
        time.sleep(0.1)
        self.tmp.cleanup()

    def wait_events(self, sid, predicate, timeout=10.0):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            last = agent_chat._events_for(sid, 0)
            if predicate(last):
                return last
            time.sleep(0.05)
        self.fail("condition not reached; events=%r" % (
            [(row.get("seq"), row.get("type")) for row in (last or {}).get("events", [])],))

    def create(self, **extra):
        body = {"workspaceId": "ws-test", "agentKind": "claude", "title": "测试主会话",
                "permissionMode": "supervised"}
        body.update(extra)
        session = agent_chat._create_session(body)
        self.created_ids.append(session["id"])
        return session

    def test_agents_listing_validation_and_missing_guidance(self):
        entries = agent_chat._agent_entries(force=True)
        self.assertEqual([row["id"] for row in entries], ["claude", "codex"])
        self.assertTrue(entries[0]["available"])
        self.assertFalse(entries[1]["available"])
        self.assertIn("未检测到", entries[1]["reason"])
        self.assertEqual(agent_chat._default_agent_kind(entries), "claude")

        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._create_session({"workspaceId": "", "agentKind": "claude"})
        self.assertEqual(ctx.exception.code, "workspace_required")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._create_session({"workspaceId": "missing", "agentKind": "claude"})
        self.assertEqual(ctx.exception.code, "workspace_not_found")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._create_session(
                {"workspaceId": "ws-test", "agentKind": "codex"})
        self.assertEqual(ctx.exception.code, "agent_unavailable")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            self.create(permissionMode="yolo")
        self.assertEqual(ctx.exception.code, "invalid_permission_mode")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            self.create(model="bad model; rm -rf /")
        self.assertEqual(ctx.exception.code, "invalid_model")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            self.create(effort="extreme")
        self.assertEqual(ctx.exception.code, "invalid_effort")

        self.local_agents.claude_path = ""
        missing = agent_chat._agent_entries(force=True)
        self.assertFalse(missing[0]["available"])
        self.assertIn("未检测到 Claude Code", missing[0]["reason"])
        self.assertEqual(agent_chat._default_agent_kind(missing), "")

    def test_turn_events_file_permissions_and_diff(self):
        session = self.create()
        sid = session["id"]
        self.assertEqual(session["status"], "idle")
        self.assertTrue(session["ownerAlive"])
        session_dir = self.state / "agent-sessions" / sid
        self.assertEqual(stat.S_IMODE(os.stat(session_dir).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(session_dir / "session.json").st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(session_dir / "owner.json").st_mode), 0o600)

        sent = agent_chat._send_message(sid, {"text": "hello 主会话", "mode": "immediate"})
        self.assertTrue(sent["accepted"])
        self.assertEqual(sent["session"]["status"], "running")
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "turn_complete" for e in data["events"]))
        events = payload["events"]
        types = [e["type"] for e in events]
        self.assertIn("user_message", types)
        self.assertIn("assistant_text", types)
        ready = next(e for e in events if e["type"] == "session_ready")
        self.assertTrue(ready["agentSessionId"].startswith("fake-session-"))
        self.assertTrue(any("开始处理：hello" in str(e.get("text") or "")
                            for e in events if e["type"] == "assistant_text"))
        self.assertEqual(payload["session"]["status"], "idle")
        self.assertEqual(payload["session"]["agentSessionId"], ready["agentSessionId"])
        turn_complete = next(e for e in events if e["type"] == "turn_complete")
        self.assertEqual(turn_complete.get("usage"), {
            "input_tokens": 120, "cache_read_input_tokens": 30, "output_tokens": 8})
        self.assertGreater(payload["nextSeq"], 0)
        # Incremental since cursor only returns newer events.
        since = payload["nextSeq"]
        tail = agent_chat._events_for(sid, since)
        self.assertEqual(tail["events"], [])

        diff = agent_chat._session_diff(sid)["diff"]
        self.assertIn("notes.txt", [row["path"] for row in diff["files"]])
        self.assertIn("1 个文件有未提交改动", diff["summary"])
        self.assertEqual(diff["files"][0]["status"], "??")

        session_list = agent_chat._list_sessions("ws-test")
        self.assertEqual([row["id"] for row in session_list], [sid])
        self.assertEqual(agent_chat._list_sessions("other"), [])

    def test_permission_request_allow_and_deny(self):
        sid = self.create()["id"]
        agent_chat._send_message(sid, {"text": "APPROVE write file", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "permission_request" for e in data["events"]))
        request = next(e for e in payload["events"] if e["type"] == "permission_request")
        self.assertEqual(request["requestId"], "req-1")
        self.assertEqual(request["toolName"], "Bash")
        self.assertIn("approved.txt", request["input"]["command"])
        self.assertEqual(payload["session"]["status"], "waiting_permission")
        # Unknown permission id is rejected.
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._respond_permission(sid, "missing", {"decision": "allow"})
        self.assertEqual(ctx.exception.code, "permission_not_found")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._respond_permission(sid, "req-1", {"decision": "maybe"})
        self.assertEqual(ctx.exception.code, "invalid_decision")

        resolved = agent_chat._respond_permission(sid, "req-1", {"decision": "allow"})
        self.assertTrue(resolved["ok"])
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "turn_complete" and e["seq"] > request["seq"]
                for e in data["events"]))
        events = payload["events"]
        resolved_event = next(e for e in events if e["type"] == "permission_resolved")
        self.assertEqual(resolved_event["decision"], "allow")
        result = next(e for e in events if e["type"] == "tool_result")
        self.assertEqual(result["toolUseId"], "tool-1")
        self.assertIn("命令已执行", result["content"])
        self.assertEqual(payload["session"]["status"], "idle")

        # Deny path.
        agent_chat._send_message(sid, {"text": "APPROVE again", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: sum(
                1 for e in data["events"] if e["type"] == "permission_request") >= 2)
        second = [e for e in payload["events"] if e["type"] == "permission_request"][-1]
        agent_chat._respond_permission(sid, second["requestId"],
                                       {"decision": "deny", "reason": "不允许"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "permission_resolved" and e.get("decision") == "deny"
                for e in data["events"]))
        denied = [e for e in payload["events"] if e["type"] == "permission_resolved"][-1]
        self.assertEqual(denied["requestId"], second["requestId"])

    def test_allow_always_auto_approves_same_tool_for_session(self):
        sid = self.create()["id"]
        agent_chat._send_message(sid, {"text": "APPROVE first", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "permission_request" for e in data["events"]))
        first = next(e for e in payload["events"] if e["type"] == "permission_request")
        agent_chat._respond_permission(sid, first["requestId"],
                                       {"decision": "allow_always"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "permission_resolved" and e.get("decision") == "allow_always"
                for e in data["events"]))
        done_one = self.wait_events(
            sid, lambda data: sum(
                1 for e in data["events"] if e["type"] == "turn_complete") >= 1)
        self.assertEqual(done_one["session"]["status"], "idle")
        agent_chat._send_message(sid, {"text": "APPROVE second", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: sum(
                1 for e in data["events"] if e["type"] == "permission_resolved"
                and e.get("auto")) >= 1 and sum(
                1 for e in data["events"] if e["type"] == "turn_complete") >= 2)
        auto_events = [e for e in payload["events"]
                       if e["type"] == "permission_resolved" and e.get("auto")]
        self.assertEqual(len(auto_events), 1)
        self.assertEqual(auto_events[0]["decision"], "allow_always")
        self.assertEqual(payload["session"]["status"], "idle")

    def test_allow_always_session_bash_covers_new_commands_but_not_high_risk(self):
        sid = self.create(permissionMode="auto-edits")["id"]
        agent_chat._send_message(sid, {"text": "APPROVE first", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "permission_request" for e in data["events"]))
        first = next(e for e in payload["events"] if e["type"] == "permission_request")
        agent_chat._respond_permission(
            sid, first["requestId"],
            {"decision": "allow_always", "scope": "session"})
        self.wait_events(sid, lambda data: any(
            e["type"] == "turn_complete" for e in data["events"]))

        # A different medium-risk Bash command is auto-approved by the session rule.
        agent_chat._send_message(sid, {"text": "OTHERCMD next", "mode": "immediate"})
        payload = self.wait_events(sid, lambda data: len([
            e for e in data["events"] if e["type"] == "permission_resolved"
            and e.get("auto")]) >= 1 and len([
            e for e in data["events"] if e["type"] == "turn_complete"]) >= 2)
        auto_events = [e for e in payload["events"]
                       if e["type"] == "permission_resolved" and e.get("auto")]
        self.assertEqual(len(auto_events), 1)
        self.assertEqual(auto_events[0]["decision"], "allow_always")
        self.assertEqual(auto_events[0]["scope"], "session")
        self.assertTrue(auto_events[0].get("ruleId"))
        self.assertIn("second.txt", auto_events[0].get("resourceLabel", ""))
        self.assertEqual(payload["session"]["status"], "idle")

        # A high-risk command is still sent to the user even with the session rule.
        agent_chat._send_message(sid, {"text": "DANGER next", "mode": "immediate"})
        payload = self.wait_events(sid, lambda data: len([
            e for e in data["events"] if e["type"] == "permission_request"]) >= 3)
        danger = [e for e in payload["events"]
                  if e["type"] == "permission_request"][-1]
        self.assertEqual(danger["risk"], "high")
        self.assertEqual(payload["session"]["status"], "waiting_permission")
        self.assertFalse(any(
            e["type"] == "permission_resolved"
            and e["requestId"] == danger["requestId"]
            for e in payload["events"]))
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._respond_permission(
                sid, danger["requestId"],
                {"decision": "allow_always", "scope": "session"})
        self.assertEqual(ctx.exception.code, "scope_not_allowed")
        agent_chat._respond_permission(
            sid, danger["requestId"], {"decision": "allow"})
        payload = self.wait_events(sid, lambda data: len([
            e for e in data["events"] if e["type"] == "turn_complete"]) >= 3)
        self.assertEqual(payload["session"]["status"], "idle")

    def test_allow_always_project_bash_rule_matches_new_commands(self):
        sid = self.create(permissionMode="auto-edits")["id"]
        agent_chat._send_message(sid, {"text": "APPROVE project", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "permission_request" for e in data["events"]))
        first = next(e for e in payload["events"] if e["type"] == "permission_request")
        agent_chat._respond_permission(
            sid, first["requestId"],
            {"decision": "allow_always", "scope": "project"})
        self.wait_events(sid, lambda data: any(
            e["type"] == "turn_complete" for e in data["events"]))
        store = agent_permissions.PermissionStore(self.state)
        rules = store.list_rules(sid, "ws-test")
        self.assertEqual(len(rules), 1)
        self.assertEqual(rules[0]["scope"], "project")
        self.assertEqual(rules[0]["resourceKey"], "Bash:*")

        agent_chat._send_message(sid, {"text": "OTHERCMD project", "mode": "immediate"})
        payload = self.wait_events(sid, lambda data: any(
            e["type"] == "permission_resolved" and e.get("auto")
            for e in data["events"]) and len([
            e for e in data["events"] if e["type"] == "turn_complete"]) >= 2)
        auto_events = [e for e in payload["events"]
                       if e["type"] == "permission_resolved" and e.get("auto")]
        self.assertEqual(len(auto_events), 1)
        self.assertEqual(auto_events[0]["scope"], "project")
        self.assertEqual(auto_events[0]["ruleId"], rules[0]["id"])
        self.assertEqual(payload["session"]["status"], "idle")

    def settings_view(self, **overrides):
        view = {
            "autoAllowAll": False,
            "autoAllowHighRisk": True,
            "trustUntil": None,
            "trustRemainingSeconds": None,
            "trustExpired": False,
            "lastReceipt": None,
        }
        view.update(overrides)
        return view

    def test_auto_allow_all_default_off_still_waits(self):
        sid = self.create()["id"]
        self.assertEqual(
            agent_chat._permission_settings(),
            {"ok": True, "settings": self.settings_view()})
        agent_chat._send_message(sid, {"text": "APPROVE default", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "permission_request" for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "waiting_permission")
        request = next(e for e in payload["events"] if e["type"] == "permission_request")
        agent_chat._respond_permission(sid, request["requestId"], {"decision": "allow"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "turn_complete" for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "idle")

    def test_auto_allow_all_enabled_auto_allows_all_risks(self):
        sid = self.create()["id"]
        enabled = agent_chat._set_permission_settings({"autoAllowAll": True})
        self.assertTrue(enabled["ok"])
        self.assertEqual(
            enabled["settings"], self.settings_view(autoAllowAll=True))
        self.assertEqual(enabled["resolvedPending"], 0)
        self.assertIsNone(enabled["receipt"])
        self.assertIsInstance(enabled["forecast"], dict)
        self.assertEqual(enabled["forecast"]["windowDays"], 7)
        self.assertEqual(enabled["forecast"]["requests"], 0)
        self.assertEqual(
            agent_chat._permission_settings(),
            {"ok": True, "settings": self.settings_view(autoAllowAll=True)})

        def turn_count(data):
            return sum(1 for e in data["events"] if e["type"] == "turn_complete")

        for text, expected_command, expected_risk in (
                ("APPROVE auto allow", "approved.txt", "medium"),
                ("DANGER auto allow", "sudo rm -rf", "high"),
                ("OTHERCMD auto allow", "second.txt", "medium")):
            before = agent_chat._events_for(sid, 0)
            base_turns = turn_count(before)
            base_resolved = sum(
                1 for e in before["events"]
                if e["type"] == "permission_resolved" and e.get("autoAllowAll"))
            agent_chat._send_message(sid, {"text": text, "mode": "immediate"})
            payload = self.wait_events(
                sid, lambda data: sum(
                    1 for e in data["events"]
                    if e["type"] == "permission_resolved"
                    and e.get("autoAllowAll")) > base_resolved and turn_count(data) > base_turns)
            events = payload["events"]
            request = [e for e in events
                       if e["type"] == "permission_request"][-1]
            resolved = [e for e in events
                        if e["type"] == "permission_resolved"
                        and e.get("autoAllowAll")][-1]
            self.assertEqual(resolved["requestId"], request["requestId"])
            self.assertEqual(resolved["decision"], "allow")
            self.assertIs(resolved["auto"], True)
            self.assertIs(resolved["autoAllowAll"], True)
            self.assertEqual(resolved["risk"], expected_risk)
            self.assertIn(expected_command, request["input"]["command"])
            # Never entered the waiting_permission state for this request.
            self.assertFalse(any(
                e["type"] == "status" and e.get("status") == "waiting_permission"
                and int(e.get("seq") or 0) > int(request["seq"] or 0)
                for e in events))
            result = [e for e in events if e["type"] == "tool_result"][-1]
            self.assertFalse(result["isError"])
            self.assertIn("命令已执行", result["content"])
            self.assertEqual(payload["session"]["status"], "idle")

        store = agent_permissions.PermissionStore(self.state)
        self.assertEqual(store.list_rules(sid, "ws-test"), [])
        auto_rows = [
            row for row in store.list_audit(sid, limit=100)["entries"]
            if row.get("event") == "resolved"
            and row.get("decision") == "auto_allow"]
        self.assertGreaterEqual(len(auto_rows), 3)
        self.assertTrue(any(
            row.get("scope") == "auto_allow_all" for row in auto_rows))
        switch_rows = [
            row for row in store.list_audit("", limit=100)["entries"]
            if row.get("event") == "auto_allow_all"]
        self.assertEqual(len(switch_rows), 1)
        self.assertEqual(switch_rows[0].get("autoAllowAll"), "on")
        self.assertEqual(switch_rows[0].get("riskScope"), "all")
        self.assertEqual(switch_rows[0].get("forecastRequests"), 0)
        self.assertEqual(switch_rows[0].get("forecastHighRisk"), 0)
        self.assertTrue(store.verify_chain()["ok"])

    def test_auto_allow_all_disable_restores_manual_approval(self):
        sid = self.create()["id"]
        agent_chat._set_permission_settings({"autoAllowAll": True})
        agent_chat._send_message(sid, {"text": "APPROVE while on", "mode": "immediate"})
        self.wait_events(sid, lambda data: any(
            e["type"] == "turn_complete" for e in data["events"]))

        disabled = agent_chat._set_permission_settings({"autoAllowAll": False})
        receipt = disabled["receipt"]
        self.assertIsInstance(receipt, dict)
        self.assertEqual(receipt["reason"], "user")
        self.assertEqual(disabled["settings"], self.settings_view(
            lastReceipt=receipt))
        self.assertEqual(disabled["resolvedPending"], 0)
        self.assertIsNone(disabled["forecast"])
        agent_chat._send_message(sid, {"text": "OTHERCMD while off", "mode": "immediate"})
        payload = self.wait_events(sid, lambda data: len([
            e for e in data["events"] if e["type"] == "permission_request"]) >= 2)
        self.assertEqual(payload["session"]["status"], "waiting_permission")
        latest = [e for e in payload["events"]
                  if e["type"] == "permission_request"][-1]
        self.assertIn("second.txt", latest["input"]["command"])
        self.assertFalse(any(
            e["type"] == "permission_resolved"
            and e["requestId"] == latest["requestId"]
            for e in payload["events"]))
        agent_chat._respond_permission(sid, latest["requestId"], {"decision": "allow"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "turn_complete" for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "idle")

    def test_auto_allow_all_enabling_resolves_pending_requests(self):
        sid = self.create()["id"]
        agent_chat._send_message(sid, {"text": "APPROVE pending", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "permission_request" for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "waiting_permission")

        enabled = agent_chat._set_permission_settings({"autoAllowAll": True})
        self.assertTrue(enabled["ok"])
        self.assertEqual(
            enabled["settings"], self.settings_view(autoAllowAll=True))
        self.assertIsNone(enabled["receipt"])
        self.assertIsInstance(enabled["forecast"], dict)
        self.assertGreaterEqual(enabled["resolvedPending"], 1)
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "permission_resolved" and e.get("decision") == "allow"
                for e in data["events"]) and any(
                e["type"] == "tool_result" for e in data["events"]) and any(
                e["type"] == "turn_complete" for e in data["events"]))
        events = payload["events"]
        resolved = next(
            e for e in events
            if e["type"] == "permission_resolved" and e.get("decision") == "allow")
        self.assertEqual(resolved["requestId"], "req-1")
        self.assertFalse(resolved.get("autoAllowAll"))
        result = next(e for e in events if e["type"] == "tool_result")
        self.assertFalse(result["isError"])
        self.assertIn("命令已执行", result["content"])
        self.assertEqual(payload["session"]["status"], "idle")

    def test_auto_allow_all_settings_validation(self):
        bodies = [
            {"autoAllowAll": "yes"}, {}, {"autoAllowAll": 1},
            {"autoAllowAll": None},
            {"autoAllowAll": True, "autoAllowHighRisk": "yes"},
            {"autoAllowAll": True, "autoAllowHighRisk": 1},
            {"autoAllowAll": True, "autoAllowHighRisk": None},
        ]
        for ttl in (-1, 1441, "30", True, 1.5):
            bodies.append({"autoAllowAll": True, "ttlMinutes": ttl})
        for body in bodies:
            with self.assertRaises(agent_chat.AgentChatError) as ctx:
                agent_chat._set_permission_settings(body)
            self.assertEqual(ctx.exception.code, "invalid_settings")
            self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(
            agent_permissions.PermissionStore(self.state).get_settings(),
            self.settings_view())

    def _write_context_session(self, session_id, events):
        session_dir = self.state / "agent-sessions" / session_id
        session_dir.mkdir(parents=True, exist_ok=True)
        record = {
            "id": session_id,
            "workspaceId": "ws-test",
            "workspaceName": "测试工作区",
            "workspacePath": str(self.workspace),
            "title": "上下文测试会话",
            "agentKind": "claude",
            "agentName": "Claude Code",
            "model": "",
            "effort": "",
            "permissionMode": "supervised",
            "status": "idle",
            "agentSessionId": "",
            "lastSeq": max([int(row.get("seq") or 0) for row in events] or [0]),
            "queuedCount": 0,
            "lastError": "",
            "providerId": "",
            "ownerAlive": False,
            "archivedAt": "",
            "createdAt": "2026-12-21T00:00:00Z",
            "updatedAt": "2026-12-21T00:00:00Z",
        }
        (session_dir / "session.json").write_text(
            json.dumps(record, ensure_ascii=False), encoding="utf-8")
        (session_dir / "events.jsonl").write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n"
                    for row in events),
            encoding="utf-8")
        return session_dir

    def test_context_settings_helpers_routes_and_validation(self):
        defaults = {
            "budgetTokens": 16000,
            "warnRatio": 0.7,
            "criticalRatio": 0.9,
            "handoffBudgetTokens": 16000,
        }
        self.assertEqual(
            agent_chat._context_settings(),
            {"ok": True, "settings": defaults})

        saved = agent_chat._set_context_settings({
            "budgetTokens": 32000,
            "warnRatio": 0.5,
            "criticalRatio": 0.6,
            "handoffBudgetTokens": 8000,
        })
        expected = {
            "budgetTokens": 32000,
            "warnRatio": 0.5,
            "criticalRatio": 0.6,
            "handoffBudgetTokens": 8000,
        }
        self.assertEqual(saved, {"ok": True, "settings": expected})
        self.assertEqual(
            agent_chat._context_settings(),
            {"ok": True, "settings": expected})
        # Unknown keys are ignored; partial patch keeps the rest.
        partial = agent_chat._set_context_settings({"budgetTokens": 64000})
        self.assertEqual(partial["settings"]["budgetTokens"], 64000)
        self.assertEqual(partial["settings"]["warnRatio"], 0.5)
        self.assertEqual(partial["settings"]["criticalRatio"], 0.6)
        self.assertEqual(partial["settings"]["handoffBudgetTokens"], 8000)
        self.assertEqual(
            agent_chat._set_context_settings({"unknownKey": 1})["settings"],
            partial["settings"])

        for body in ("bad", [], None, 42):
            with self.assertRaises(agent_chat.AgentChatError) as ctx:
                agent_chat._set_context_settings(body)
            self.assertEqual(ctx.exception.code, "invalid_settings")
            self.assertEqual(ctx.exception.status, 400)
            self.assertIn("设置必须是对象", str(ctx.exception))
        for body in (
            {"budgetTokens": 0},
            {"budgetTokens": 1023},
            {"budgetTokens": 2000001},
            {"budgetTokens": "1"},
            {"budgetTokens": True},
            {"handoffBudgetTokens": 1023},
            {"handoffBudgetTokens": 200001},
            {"warnRatio": 0.05},
            {"warnRatio": 0.96},
            {"criticalRatio": 0.1},
            {"criticalRatio": 1.01},
            {"warnRatio": 0.9},
            {"warnRatio": 0.8, "criticalRatio": 0.8},
        ):
            with self.assertRaises(agent_chat.AgentChatError) as ctx:
                agent_chat._set_context_settings(body)
            self.assertEqual(ctx.exception.code, "invalid_settings", body)
            self.assertEqual(ctx.exception.status, 400, body)
        # Failed saves leave the persisted settings untouched.
        self.assertEqual(
            agent_chat._context_settings()["settings"], partial["settings"])

        class Handler:
            browser = True

            def __init__(self, body=None):
                self._body = {} if body is None else body
                self.sent = None

            def read_json(self):
                return self._body

            def send_json(self, payload, status=200):
                self.sent = (payload, status)

        handler = Handler()
        agent_chat.handle_http(
            handler, "GET", "/agent-sessions/context/settings")
        self.assertEqual(handler.sent, (
            {"ok": True, "settings": partial["settings"]}, 200))

        handler = Handler({"budgetTokens": 48000})
        agent_chat.handle_http(
            handler, "POST", "/agent-sessions/context/settings")
        payload, status = handler.sent
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["settings"]["budgetTokens"], 48000)
        self.assertEqual(payload["settings"]["warnRatio"], 0.5)

        handler = Handler({"budgetTokens": 0})
        agent_chat.handle_http(
            handler, "POST", "/agent-sessions/context/settings")
        payload, status = handler.sent
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "invalid_settings")
        self.assertIn("budgetTokens", payload["error"])

        # Unconfigured state directory returns 503 not_configured.
        original_state_dir = agent_chat._CONFIG.get("state_dir")
        agent_chat._CONFIG["state_dir"] = None
        try:
            with self.assertRaises(agent_chat.AgentChatError) as ctx:
                agent_chat._context_settings()
            self.assertEqual(ctx.exception.code, "not_configured")
            self.assertEqual(ctx.exception.status, 503)
            self.assertIn("上下文设置服务未配置", str(ctx.exception))
            with self.assertRaises(agent_chat.AgentChatError) as ctx:
                agent_chat._set_context_settings({"budgetTokens": 16000})
            self.assertEqual(ctx.exception.code, "not_configured")
            self.assertEqual(ctx.exception.status, 503)
            handler = Handler()
            agent_chat.handle_http(
                handler, "GET", "/agent-sessions/context/settings")
            payload, status = handler.sent
            self.assertEqual(status, 503)
            self.assertEqual(payload["code"], "not_configured")
        finally:
            agent_chat._CONFIG["state_dir"] = original_state_dir

    def test_session_context_get_uses_saved_settings(self):
        session_id = "ags-0123456789ab"
        self._write_context_session(session_id, [
            {"seq": 1, "type": "user_message", "text": "请检查上下文"},
            {"seq": 2, "type": "turn_complete",
             "usage": {"input_tokens": 900, "output_tokens": 30},
             "costUsd": 0.02, "durationMs": 500},
        ])

        default = agent_chat._session_context_get(session_id)
        self.assertTrue(default["ok"])
        context = default["context"]
        self.assertEqual(context["budgetTokens"], 16000)
        self.assertEqual(context["warnRatio"], 0.7)
        self.assertEqual(context["criticalRatio"], 0.9)
        self.assertEqual(context["estimatedTokens"], 900)
        self.assertEqual(context["usageRatio"], round(900 / 16000.0, 4))
        self.assertEqual(context["level"], "ok")
        self.assertEqual(context["recommendedAction"], "none")
        self.assertEqual(context["ledger"]["turns"], 1)
        self.assertEqual(context["ledger"]["inputTokens"], 900)
        self.assertEqual(context["ledger"]["outputTokens"], 30)

        agent_chat._set_context_settings({
            "budgetTokens": 1024,
            "warnRatio": 0.7,
            "criticalRatio": 0.8,
        })
        critical = agent_chat._session_context_get(session_id)["context"]
        self.assertEqual(critical["budgetTokens"], 1024)
        self.assertEqual(critical["warnRatio"], 0.7)
        self.assertEqual(critical["criticalRatio"], 0.8)
        self.assertEqual(critical["usageRatio"], round(900 / 1024.0, 4))
        self.assertEqual(critical["level"], "critical")
        self.assertEqual(critical["recommendedAction"], "handoff_now")
        self.assertEqual(critical["estimatedTokens"], 900)

        agent_chat._set_context_settings({
            "budgetTokens": 2048,
            "warnRatio": 0.4,
            "criticalRatio": 0.8,
        })
        warn = agent_chat._session_context_get(session_id)["context"]
        self.assertEqual(warn["budgetTokens"], 2048)
        self.assertEqual(warn["warnRatio"], 0.4)
        self.assertEqual(warn["criticalRatio"], 0.8)
        self.assertEqual(warn["usageRatio"], round(900 / 2048.0, 4))
        self.assertEqual(warn["level"], "warn")
        self.assertEqual(warn["recommendedAction"], "consider_handoff")

        class Handler:
            browser = True

            def __init__(self):
                self.sent = None

            def read_json(self):
                return {}

            def send_json(self, payload, status=200):
                self.sent = (payload, status)

        handler = Handler()
        agent_chat.handle_http(
            handler, "GET", "/agent-sessions/%s/context" % session_id)
        payload, status = handler.sent
        self.assertEqual(status, 200)
        self.assertEqual(payload["context"]["budgetTokens"], 2048)
        self.assertEqual(payload["context"]["level"], "warn")
        self.assertEqual(payload["context"]["recommendedAction"],
                         "consider_handoff")

    def test_session_handoff_uses_settings_budget_and_explicit_override(self):
        session_id = "ags-ba9876543210"
        self._write_context_session(session_id, [
            {"seq": 1, "type": "user_message", "text": "交接原请求"},
            {"seq": 2, "type": "assistant_text", "text": "已经完成检查"},
        ])

        default = agent_chat._session_handoff(session_id, {})
        self.assertEqual(default["handoff"]["budgetTokens"], 16000)

        agent_chat._set_context_settings({"handoffBudgetTokens": 2048})
        from_settings = agent_chat._session_handoff(session_id, {})
        self.assertEqual(from_settings["handoff"]["budgetTokens"], 2048)
        self.assertIn("交接原请求", from_settings["handoff"]["text"])

        explicit_tokens = agent_chat._session_handoff(
            session_id, {"budgetTokens": 4096})
        self.assertEqual(explicit_tokens["handoff"]["budgetTokens"], 4096)
        explicit_budget = agent_chat._session_handoff(
            session_id, {"budget": 3072})
        self.assertEqual(explicit_budget["handoff"]["budgetTokens"], 3072)

        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._session_handoff(session_id, {"budgetTokens": 512})
        self.assertEqual(ctx.exception.code, "bad_handoff_budget")
        self.assertEqual(ctx.exception.status, 400)

        class Handler:
            browser = True

            def __init__(self, body=None):
                self._body = {} if body is None else body
                self.sent = None

            def read_json(self):
                return self._body

            def send_json(self, payload, status=200):
                self.sent = (payload, status)

        handler = Handler({})
        agent_chat.handle_http(
            handler, "POST", "/agent-sessions/%s/handoff" % session_id)
        payload, status = handler.sent
        self.assertEqual(status, 200)
        self.assertEqual(payload["handoff"]["budgetTokens"], 2048)

        handler = Handler({"budgetTokens": 8192})
        agent_chat.handle_http(
            handler, "POST", "/agent-sessions/%s/handoff" % session_id)
        payload, status = handler.sent
        self.assertEqual(status, 200)
        self.assertEqual(payload["handoff"]["budgetTokens"], 8192)

    def test_auto_allow_all_safe_mode_keeps_high_risk_manual(self):
        sid = self.create()["id"]
        enabled = agent_chat._set_permission_settings({
            "autoAllowAll": True, "autoAllowHighRisk": False})
        self.assertTrue(enabled["ok"])
        self.assertEqual(enabled["settings"], self.settings_view(
            autoAllowAll=True, autoAllowHighRisk=False))
        self.assertEqual(enabled["resolvedPending"], 0)
        self.assertIsInstance(enabled["forecast"], dict)

        # Medium risk is auto-allowed in safe mode.
        agent_chat._send_message(
            sid, {"text": "APPROVE safe medium", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "turn_complete" for e in data["events"]))
        request = next(
            e for e in payload["events"] if e["type"] == "permission_request")
        resolved = next(
            e for e in payload["events"]
            if e["type"] == "permission_resolved" and e.get("autoAllowAll"))
        self.assertEqual(resolved["requestId"], request["requestId"])
        self.assertEqual(resolved["risk"], "medium")
        self.assertIs(resolved["auto"], True)
        self.assertEqual(payload["session"]["status"], "idle")
        store = agent_permissions.PermissionStore(self.state)
        auto_rows = [
            row for row in store.list_audit(sid, limit=200)["entries"]
            if row.get("event") == "resolved"
            and row.get("decision") == "auto_allow"
            and row.get("scope") == "auto_allow_all"]
        self.assertTrue(any(row.get("risk") == "medium" for row in auto_rows))
        self.assertFalse(any(row.get("risk") == "high" for row in auto_rows))

        # High risk still waits for manual approval in safe mode.
        agent_chat._send_message(
            sid, {"text": "DANGER safe high", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "permission_request" and e.get("risk") == "high"
                for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "waiting_permission")
        danger = [e for e in payload["events"]
                  if e["type"] == "permission_request"
                  and e.get("risk") == "high"][-1]
        self.assertFalse(any(
            e["type"] == "permission_resolved"
            and e["requestId"] == danger["requestId"]
            for e in payload["events"]))
        auto_rows = [
            row for row in store.list_audit(sid, limit=200)["entries"]
            if row.get("event") == "resolved"
            and row.get("decision") == "auto_allow"
            and row.get("scope") == "auto_allow_all"]
        self.assertFalse(any(row.get("risk") == "high" for row in auto_rows))
        agent_chat._respond_permission(
            sid, danger["requestId"], {"decision": "allow"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "turn_complete" and e["seq"] > danger["seq"]
                for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "idle")

        # Switching to full trust auto-allows high risk too.
        updated = agent_chat._set_permission_settings({
            "autoAllowAll": True, "autoAllowHighRisk": True})
        self.assertEqual(
            updated["settings"], self.settings_view(autoAllowAll=True))
        base_turns = sum(
            1 for e in agent_chat._events_for(sid, 0)["events"]
            if e["type"] == "turn_complete")
        agent_chat._send_message(
            sid, {"text": "DANGER full trust", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "permission_resolved"
                and e.get("autoAllowAll") and e.get("risk") == "high"
                for e in data["events"]) and sum(
                1 for e in data["events"]
                if e["type"] == "turn_complete") > base_turns)
        high_resolved = [
            e for e in payload["events"]
            if e["type"] == "permission_resolved"
            and e.get("autoAllowAll") and e.get("risk") == "high"][-1]
        self.assertEqual(high_resolved["decision"], "allow")
        self.assertEqual(payload["session"]["status"], "idle")
        high_auto_rows = [
            row for row in store.list_audit(sid, limit=200)["entries"]
            if row.get("event") == "resolved"
            and row.get("decision") == "auto_allow"
            and row.get("scope") == "auto_allow_all"
            and row.get("risk") == "high"]
        self.assertTrue(high_auto_rows)
        self.assertTrue(store.verify_chain()["ok"])

    def test_auto_allow_all_safe_mode_only_resolves_non_high_pending(self):
        sid = self.create()["id"]
        agent_chat._send_message(
            sid, {"text": "DANGER pending safe", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "permission_request" and e.get("risk") == "high"
                for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "waiting_permission")
        danger = [e for e in payload["events"]
                  if e["type"] == "permission_request"
                  and e.get("risk") == "high"][-1]

        safe = agent_chat._set_permission_settings({
            "autoAllowAll": True, "autoAllowHighRisk": False})
        self.assertEqual(safe["resolvedPending"], 0)
        still = agent_chat._events_for(sid, 0)
        self.assertEqual(still["session"]["status"], "waiting_permission")
        self.assertFalse(any(
            e["type"] == "permission_resolved"
            and e["requestId"] == danger["requestId"]
            for e in still["events"]))

        full = agent_chat._set_permission_settings({
            "autoAllowAll": True, "autoAllowHighRisk": True})
        self.assertEqual(full["resolvedPending"], 1)
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "permission_resolved"
                and e["requestId"] == danger["requestId"]
                and e.get("decision") == "allow" for e in data["events"])
            and any(e["type"] == "turn_complete" for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "idle")
        result = next(
            e for e in payload["events"] if e["type"] == "tool_result")
        self.assertIn("命令已执行", result["content"])

    def test_auto_allow_all_ttl_forecast_and_receipt(self):
        sid = self.create()["id"]
        enabled = agent_chat._set_permission_settings({
            "autoAllowAll": True, "ttlMinutes": 30,
            "sessionId": sid, "windowDays": 7})
        self.assertTrue(enabled["ok"])
        settings = enabled["settings"]
        self.assertTrue(settings["autoAllowAll"])
        self.assertTrue(settings["trustUntil"])
        self.assertTrue(str(settings["trustUntil"]).endswith("Z"))
        self.assertFalse(settings["trustExpired"])
        self.assertGreater(settings["trustRemainingSeconds"], 0)
        self.assertLessEqual(settings["trustRemainingSeconds"], 1800)
        self.assertIsNone(enabled["receipt"])
        self.assertEqual(enabled["resolvedPending"], 0)
        forecast = enabled["forecast"]
        self.assertIsInstance(forecast, dict)
        for key in ("windowDays", "scopeUsed", "sampleSize", "confidence",
                    "requests", "highRisk", "allowed", "denied",
                    "autoAllowed", "autoAllowedHighRisk",
                    "avgDecisionSeconds", "byTool", "predicted",
                    "generatedAt"):
            self.assertIn(key, forecast)
        self.assertEqual(forecast["windowDays"], 7)
        self.assertIn("ifAutoAllowAll", forecast["predicted"])
        self.assertIn("ifSafeOnly", forecast["predicted"])

        store = agent_permissions.PermissionStore(self.state)
        audit_rows = store.list_audit("", limit=100)["entries"]
        on_rows = [row for row in audit_rows
                   if row.get("event") == "auto_allow_all"
                   and row.get("autoAllowAll") == "on"]
        on_row = sorted(on_rows, key=lambda row: int(row.get("seq") or 0))[-1]
        self.assertEqual(on_row.get("forecastRequests"), forecast["requests"])
        self.assertEqual(on_row.get("forecastHighRisk"), forecast["highRisk"])
        self.assertEqual(on_row.get("trustUntil"), settings["trustUntil"])
        self.assertEqual(on_row.get("riskScope"), "all")

        agent_chat._send_message(
            sid, {"text": "APPROVE ttl auto", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "turn_complete" for e in data["events"]))
        self.assertTrue(any(
            e["type"] == "permission_resolved" and e.get("autoAllowAll")
            for e in payload["events"]))

        disabled = agent_chat._set_permission_settings({"autoAllowAll": False})
        receipt = disabled["receipt"]
        self.assertIsInstance(receipt, dict)
        self.assertEqual(receipt["reason"], "user")
        self.assertEqual(receipt["actualAutoAllowed"], 1)
        self.assertEqual(receipt["actualHighRisk"], 0)
        self.assertGreaterEqual(receipt["durationSeconds"], 0)
        self.assertEqual(receipt["predictedRequests"], forecast["requests"])
        self.assertEqual(receipt["predictedHighRisk"], forecast["highRisk"])
        self.assertEqual(disabled["settings"], self.settings_view(
            lastReceipt=receipt))
        self.assertIsNone(disabled["forecast"])

        audit_rows = store.list_audit("", limit=100)["entries"]
        off_rows = sorted(
            [row for row in audit_rows
             if row.get("event") == "auto_allow_all"
             and row.get("autoAllowAll") == "off"],
            key=lambda row: int(row.get("seq") or 0))
        off_row = off_rows[-1]
        self.assertEqual(off_row.get("reason"), "user")
        self.assertEqual(off_row.get("actor"), "user")
        self.assertEqual(off_row.get("actualAutoAllowed"), 1)
        self.assertEqual(off_row.get("actualHighRisk"), 0)
        self.assertEqual(
            off_row.get("episodeSeconds"), receipt["durationSeconds"])
        self.assertEqual(off_row.get("forecastRequests"), forecast["requests"])
        self.assertEqual(off_row.get("forecastHighRisk"), forecast["highRisk"])
        self.assertEqual(
            agent_chat._permission_settings(),
            {"ok": True, "settings": self.settings_view(lastReceipt=receipt)})
        self.assertTrue(store.verify_chain()["ok"])

    def test_permission_forecast_endpoint_and_window_clamp(self):
        sid = self.create()["id"]
        result = agent_chat._permission_forecast(sid, 7)
        self.assertTrue(result["ok"])
        forecast = result["forecast"]
        self.assertEqual(forecast["windowDays"], 7)
        self.assertEqual(forecast["scopeUsed"], "all")
        self.assertEqual(forecast["sampleSize"], forecast["requests"])
        self.assertEqual(forecast["byTool"], [])
        self.assertEqual(
            agent_chat._permission_forecast("", 0)["forecast"]["windowDays"], 1)
        self.assertEqual(
            agent_chat._permission_forecast("", -5)["forecast"]["windowDays"], 1)
        self.assertEqual(
            agent_chat._permission_forecast("", 91)["forecast"]["windowDays"], 90)
        self.assertEqual(
            agent_chat._permission_forecast("", 999)["forecast"]["windowDays"], 90)
        self.assertEqual(
            agent_chat._permission_forecast("", "bad")["forecast"]["windowDays"], 7)
        self.assertEqual(
            agent_chat._permission_forecast("", None)["forecast"]["windowDays"], 7)

        store = agent_permissions.PermissionStore(self.state)
        now = time.time()
        store.append_audit(
            sid, "requested", "ws-test",
            ts=agent_permissions.iso_from_epoch(now - 30),
            requestId="req-forecast", toolKey="Bash", risk="medium")
        store.append_audit(
            sid, "resolved", "ws-test",
            ts=agent_permissions.iso_from_epoch(now - 20),
            requestId="req-forecast", toolKey="Bash", risk="medium",
            decision="allow", scope="once")

        class Handler:
            browser = True
            sent = None

            def send_json(self, payload, status=200):
                self.sent = (payload, status)

        handler = Handler()
        agent_chat.handle_http(
            handler, "GET", "/agent-sessions/permissions/forecast",
            {"sessionId": [sid], "windowDays": ["999"]})
        payload, status = handler.sent
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["forecast"]["windowDays"], 90)
        self.assertEqual(payload["forecast"]["requests"], 1)

        bad_handler = Handler()
        agent_chat.handle_http(
            bad_handler, "GET", "/agent-sessions/permissions/forecast",
            {"sessionId": [sid], "windowDays": ["abc"]})
        bad_payload, bad_status = bad_handler.sent
        self.assertEqual(bad_status, 200)
        self.assertEqual(bad_payload["forecast"]["windowDays"], 7)

        settings_handler = Handler()
        agent_chat.handle_http(
            settings_handler, "GET",
            "/agent-sessions/permissions/settings", {})
        settings_payload, settings_status = settings_handler.sent
        self.assertEqual(settings_status, 200)
        self.assertEqual(
            settings_payload, {"ok": True, "settings": self.settings_view()})

    def test_permission_settings_expired_returns_receipt_and_manual_confirm(self):
        sid = self.create()["id"]
        enabled = agent_chat._set_permission_settings({
            "autoAllowAll": True, "ttlMinutes": 30})
        self.assertTrue(enabled["settings"]["autoAllowAll"])
        settings_file = self.state / "agent-permissions-settings.json"
        raw = json.loads(settings_file.read_text(encoding="utf-8"))
        self.assertEqual(raw["version"], 2)
        self.assertTrue(raw["trustUntil"])
        raw["trustUntil"] = agent_permissions.iso_from_epoch(time.time() - 60)
        settings_file.write_text(json.dumps(raw), encoding="utf-8")

        # Host sees the expired trust even before settlement: manual confirm.
        agent_chat._send_message(
            sid, {"text": "APPROVE after expiry", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "permission_request" for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "waiting_permission")
        request = next(
            e for e in payload["events"] if e["type"] == "permission_request")
        self.assertFalse(any(
            e["type"] == "permission_resolved"
            and e.get("autoAllowAll")
            and e["requestId"] == request["requestId"]
            for e in payload["events"]))
        agent_chat._respond_permission(
            sid, request["requestId"], {"decision": "allow"})
        payload = self.wait_events(
            sid, lambda data: any(
                e["type"] == "turn_complete" for e in data["events"]))
        self.assertEqual(payload["session"]["status"], "idle")

        expiring = agent_chat._permission_settings()
        settings = expiring["settings"]
        self.assertFalse(settings["autoAllowAll"])
        self.assertTrue(settings["trustExpired"])
        self.assertIsNone(settings["trustUntil"])
        self.assertEqual(settings["trustRemainingSeconds"], 0)
        receipt = settings["lastReceipt"]
        self.assertIsInstance(receipt, dict)
        self.assertEqual(receipt["reason"], "expired")
        self.assertGreaterEqual(receipt["actualAutoAllowed"], 0)
        store = agent_permissions.PermissionStore(self.state)
        off_rows = [row for row in store.list_audit("", limit=100)["entries"]
                    if row.get("event") == "auto_allow_all"
                    and row.get("autoAllowAll") == "off"]
        self.assertTrue(off_rows)
        self.assertEqual(off_rows[-1].get("actor"), "system")
        self.assertEqual(off_rows[-1].get("reason"), "expired")
        self.assertTrue(store.verify_chain()["ok"])
        # Once settled, expired clears but the receipt remains persisted.
        settled = agent_chat._permission_settings()["settings"]
        self.assertFalse(settled["autoAllowAll"])
        self.assertFalse(settled["trustExpired"])
        self.assertEqual(settled["lastReceipt"], receipt)

    def test_queue_while_running_and_interrupt(self):
        sid = self.create()["id"]
        first = agent_chat._send_message(sid, {"text": "SLOW first", "mode": "immediate"})
        self.assertFalse(first["queued"])
        queued = agent_chat._send_message(sid, {"text": "second queued", "mode": "queue"})
        self.assertTrue(queued["queued"])
        self.assertEqual(queued["session"]["queuedCount"], 1)
        payload = self.wait_events(
            sid, lambda data: sum(
                1 for e in data["events"] if e["type"] == "turn_complete") >= 2,
            timeout=12)
        user_events = [e for e in payload["events"] if e["type"] == "user_message"]
        self.assertEqual([e["queued"] for e in user_events], [False, True])
        self.assertTrue(any("已完成：second queued" in str(e.get("text") or "")
                            for e in payload["events"] if e["type"] == "assistant_text"))
        self.assertEqual(payload["session"]["status"], "idle")
        self.assertEqual(payload["session"]["queuedCount"], 0)

        # interrupt endpoint on an idle session is harmless.
        result = agent_chat._interrupt_session(sid)
        self.assertTrue(result["ok"])

    def test_stream_partial_text_emits_assistant_delta_before_final(self):
        sid = self.create()["id"]
        sent = agent_chat._send_message(sid, {"text": "STREAM now", "mode": "immediate"})
        self.assertTrue(sent["accepted"])
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "turn_complete" for e in data["events"]),
            timeout=12)
        events = payload["events"]
        deltas = [e for e in events if e["type"] == "assistant_delta"]
        self.assertTrue(deltas)
        streamed = "".join(str(e.get("text") or "") for e in deltas)
        self.assertEqual(streamed, "实时流式文本")
        final = next(
            e for e in events
            if e["type"] == "assistant_text" and e.get("text") == "实时流式文本")
        self.assertLess(max(e["seq"] for e in deltas), final["seq"])
        self.assertEqual(payload["session"]["status"], "idle")

    def test_codex_turn_mode_events_and_resume_identifier(self):
        fake_codex = write_fake_cli(self.root / "bin", "codex", FAKE_CODEX_SOURCE)
        self.local_agents.codex_path = fake_codex
        session = agent_chat._create_session({
            "workspaceId": "ws-test", "agentKind": "codex",
            "title": "Codex 主会话", "permissionMode": "auto-edits"})
        self.created_ids.append(session["id"])
        sid = session["id"]
        self.assertEqual(session["agentName"], "Codex CLI")
        self.assertEqual(session["status"], "idle")

        sent = agent_chat._send_message(sid, {"text": "第一轮", "mode": "immediate"})
        self.assertTrue(sent["accepted"])
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "turn_complete" for e in data["events"]))
        events = payload["events"]
        ready = next(e for e in events if e["type"] == "session_ready")
        self.assertEqual(ready["agentSessionId"], "codex-thread-1")
        self.assertTrue(any(e.get("text") == "codex:第一轮"
                            for e in events if e["type"] == "assistant_text"))
        tool = next(e for e in events if e["type"] == "tool_use")
        self.assertEqual(tool["name"], "Bash")
        self.assertEqual(tool["input"]["command"], "echo hi")
        result = next(e for e in events if e["type"] == "tool_result")
        self.assertIn("hi", result["content"])
        self.assertFalse(result["isError"])
        self.assertEqual(payload["session"]["status"], "idle")
        self.assertEqual(payload["session"]["agentSessionId"], "codex-thread-1")

        agent_chat._send_message(sid, {"text": "第二轮", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: sum(
                1 for e in data["events"] if e["type"] == "turn_complete") >= 2)
        self.assertTrue(any(e.get("text") == "codex:第二轮"
                            for e in payload["events"] if e["type"] == "assistant_text"))
        self.assertEqual(payload["session"]["agentSessionId"], "codex-thread-1")
        self.assertEqual(payload["session"]["status"], "idle")

    def test_checkpoints_rollback_and_commit(self):
        sid = self.create()["id"]
        agent_chat._send_message(sid, {"text": "第一轮写文件", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "turn_complete" for e in data["events"]))
        self.assertTrue(any(e["type"] == "checkpoint" for e in payload["events"]))

        checkpoints = agent_chat._checkpoints_for(sid)["checkpoints"]
        self.assertGreaterEqual(len(checkpoints), 1)
        latest = checkpoints[0]
        self.assertEqual(latest["id"].split("-")[0], "chk")
        self.assertFalse(latest["hasChanges"])
        self.assertEqual(latest["untracked"], [])
        self.assertNotIn("snapshot", latest)

        # Rollback requires explicit confirmation.
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._rollback_session(sid, {})
        self.assertEqual(ctx.exception.code, "confirmation_required")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._rollback_session(sid, {"confirm": True,
                                               "checkpointId": "chk-missing"})
        self.assertEqual(ctx.exception.code, "checkpoint_not_found")

        # Simulate tracked + untracked modifications after the checkpoint.
        (self.workspace / "README.md").write_text("agent changed\n", encoding="utf-8")
        (self.workspace / "extra.txt").write_text("new untracked\n", encoding="utf-8")
        self.assertIn("notes.txt", [row["path"] for row in
                                    agent_chat._session_diff(sid)["diff"]["files"]])
        rolled = agent_chat._rollback_session(sid, {
            "confirm": True, "checkpointId": latest["id"]})
        self.assertTrue(rolled["ok"])
        self.assertEqual(rolled["restored"]["checkpointId"], latest["id"])
        self.assertIn("notes.txt", rolled["restored"]["removed"])
        self.assertIn("extra.txt", rolled["restored"]["removed"])
        self.assertGreaterEqual(rolled["restored"]["tracked"], 1)
        self.assertEqual((self.workspace / "README.md").read_text(encoding="utf-8"), "base\n")
        self.assertFalse((self.workspace / "notes.txt").exists())
        self.assertFalse((self.workspace / "extra.txt").exists())
        diff_after = agent_chat._session_diff(sid)["diff"]
        self.assertEqual(diff_after["files"], [])

        # Commit rejects empty messages, protected files and no-change commits.
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._commit_session(sid, {"message": "   "})
        self.assertEqual(ctx.exception.code, "invalid_commit_message")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._commit_session(sid, {"message": "no changes here"})
        self.assertEqual(ctx.exception.code, "no_changes")
        (self.workspace / ".env").write_text("SECRET=1\n", encoding="utf-8")
        (self.workspace / "notes.txt").write_text("commit me\n", encoding="utf-8")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._commit_session(sid, {"message": "should reject secrets"})
        self.assertEqual(ctx.exception.code, "protected_files")
        self.assertIn(".env", str(ctx.exception))
        (self.workspace / ".env").unlink()
        committed = agent_chat._commit_session(sid, {"message": "feat: 提交主会话改动"})
        self.assertTrue(committed["ok"])
        commit = committed["commit"]
        self.assertGreaterEqual(len(commit["shortHash"]), 7)
        self.assertEqual(commit["subject"], "feat: 提交主会话改动")
        self.assertIn("notes.txt", commit["files"])
        self.assertEqual(agent_chat._session_diff(sid)["diff"]["files"], [])
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._commit_session(sid, {"message": "again"})
        self.assertEqual(ctx.exception.code, "no_changes")

        # A second turn captures a checkpoint with the committed clean state.
        agent_chat._send_message(sid, {"text": "第二轮", "mode": "immediate"})
        self.wait_events(
            sid, lambda data: sum(
                1 for e in data["events"] if e["type"] == "turn_complete") >= 2)
        self.assertGreaterEqual(len(agent_chat._checkpoints_for(sid)["checkpoints"]), 2)

    def test_provider_env_and_session_validation(self):
        self.local_agents.codex_path = write_fake_cli(
            self.root / "bin", "codex", FAKE_CODEX_SOURCE)
        settings = {
            "anthropic": {
                "id": "anthropic", "name": "Claude", "configured": True,
                "apiKey": "sk-ant-test-secret", "keyEnv": "ANTHROPIC_API_KEY",
                "authType": "x-api-key", "baseUrl": "https://gateway.example.com/v1",
                "baseSource": "file", "model": "claude-sonnet-test",
                "keySource": "file",
            },
            "openai": {
                "id": "openai", "name": "OpenAI", "configured": False,
                "apiKey": "", "keyEnv": "OPENAI_API_KEY", "baseUrl": "https://api.openai.com/v1",
                "baseSource": "default", "model": "gpt-4.1-mini", "keySource": "none",
            },
        }
        agent_chat.configure(
            state_dir=self.state, root=ROOT, local_agents=self.local_agents,
            workspace_getter=lambda wid: (
                {"id": wid, "name": "测试工作区", "path": str(self.workspace)}
                if wid == "ws-test" else None),
            bridge_url=lambda: "http://127.0.0.1:1",
            path_env=self.local_agents.path_env,
            provider_settings_getter=lambda pid: settings.get(pid),
        )
        env = agent_chat._provider_env({"providerId": "anthropic", "agentKind": "claude"})
        self.assertEqual(env["ANTHROPIC_API_KEY"], "sk-ant-test-secret")
        self.assertEqual(env["ANTHROPIC_BASE_URL"], "https://gateway.example.com")
        token_settings = dict(settings["anthropic"], keyEnv="ANTHROPIC_AUTH_TOKEN", authType="bearer")
        agent_chat.configure(
            state_dir=self.state, root=ROOT, local_agents=self.local_agents,
            workspace_getter=lambda wid: (
                {"id": wid, "name": "测试工作区", "path": str(self.workspace)}
                if wid == "ws-test" else None),
            bridge_url=lambda: "http://127.0.0.1:1",
            path_env=self.local_agents.path_env,
            provider_settings_getter=lambda pid: token_settings if pid == "anthropic" else settings.get(pid),
        )
        token_env = agent_chat._provider_env({"providerId": "anthropic", "agentKind": "claude"})
        self.assertEqual(token_env["ANTHROPIC_AUTH_TOKEN"], "sk-ant-test-secret")
        self.assertNotIn("ANTHROPIC_API_KEY", token_env)
        agent_chat.configure(
            state_dir=self.state, root=ROOT, local_agents=self.local_agents,
            workspace_getter=lambda wid: (
                {"id": wid, "name": "测试工作区", "path": str(self.workspace)}
                if wid == "ws-test" else None),
            bridge_url=lambda: "http://127.0.0.1:1",
            path_env=self.local_agents.path_env,
            provider_settings_getter=lambda pid: settings.get(pid),
        )
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._create_session({
                "workspaceId": "ws-test", "agentKind": "codex",
                "providerId": "anthropic"})
        self.assertEqual(ctx.exception.code, "provider_mismatch")
        with self.assertRaises(agent_chat.AgentChatError) as ctx:
            agent_chat._create_session({
                "workspaceId": "ws-test", "agentKind": "codex",
                "providerId": "openai"})
        self.assertEqual(ctx.exception.code, "provider_not_configured")
        session = self.create(providerId="anthropic", model="")
        self.assertEqual(session["providerId"], "anthropic")
        self.assertEqual(session["model"], "claude-sonnet-test")
        spec = agent_chat._build_spec(
            agent_chat._read_session(session["id"]), "token-test")
        self.assertNotIn("ANTHROPIC_API_KEY", spec["env"])
        self.assertNotIn("ANTHROPIC_BASE_URL", spec["env"])
        spec_file = (self.state / "agent-sessions" / session["id"] / "owner-spec.json")
        if spec_file.is_file():
            self.assertNotIn("sk-ant-test-secret", spec_file.read_text(encoding="utf-8"))
        stored = (self.state / "agent-sessions" / session["id"] / "session.json").read_text(
            encoding="utf-8")
        self.assertNotIn("sk-ant-test-secret", stored)

    def test_stop_and_resume_keeps_session_history(self):
        sid = self.create()["id"]
        agent_chat._send_message(sid, {"text": "first turn", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: any(e["type"] == "turn_complete" for e in data["events"]))
        agent_session_id = payload["session"]["agentSessionId"]
        self.assertTrue(agent_session_id)
        stopped = agent_chat._stop_session(sid)
        self.assertEqual(stopped["session"]["status"], "stopped")
        self.assertFalse(stopped["session"]["ownerAlive"])
        time.sleep(0.3)
        resumed = agent_chat._resume_session(sid)
        self.assertTrue(resumed["ok"])
        self.assertEqual(resumed["session"]["status"], "idle")
        self.assertTrue(resumed["session"]["ownerAlive"])
        self.assertEqual(resumed["session"]["agentSessionId"], agent_session_id)
        agent_chat._send_message(sid, {"text": "after resume", "mode": "immediate"})
        payload = self.wait_events(
            sid, lambda data: sum(
                1 for e in data["events"] if e["type"] == "turn_complete") >= 2)
        self.assertTrue(any("已完成：after resume" in str(e.get("text") or "")
                            for e in payload["events"] if e["type"] == "assistant_text"))
        events_path = self.state / "agent-sessions" / sid / "events.jsonl"
        self.assertTrue(events_path.is_file())
        seqs = [e["seq"] for e in payload["events"]]
        self.assertEqual(seqs, sorted(seqs))
        self.assertEqual(len(seqs), len(set(seqs)))


class AgentChatBridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-agent-chat-bridge-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.workspace = make_git_repo(self.root / "repo")
        self.bin = self.root / "bin"
        write_fake_cli(self.bin, "claude")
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
        self.created_ids = []
        self.start_bridge()

    def env(self):
        env = {
            "HOME": str(self.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.providers),
            "AGENT_OFFICE_BRIDGE_URL": "http://127.0.0.1:%d" % self.port,
            "AO_PR_WATCH_AUTOPOLL": "0",
            "PATH": str(self.bin) + ":/usr/bin:/bin",
        }
        return env

    def start_bridge(self):
        with self.log.open("ab") as handle:
            self.proc = subprocess.Popen(
                [sys.executable, "-B", "-I", str(BRIDGE), "--port", str(self.port)],
                cwd=str(self.root), env=self.env(),
                stdout=handle, stderr=subprocess.STDOUT)
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                status, _ = self.request("/health", session=False, origin=None)
                if status == 200:
                    return
            except Exception:
                pass
            time.sleep(0.05)
        self.fail("bridge did not start rc=%r: %s" % (
            self.proc.poll() if self.proc else None,
            self.log.read_text(encoding="utf-8", errors="replace")[-1800:]))

    def stop_bridge(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self.proc = None

    def tearDown(self):
        for sid in self.created_ids:
            try:
                self.request("/agent-sessions/%s/stop" % sid, method="POST", body={})
            except Exception:
                pass
        self.stop_bridge()
        time.sleep(0.25)
        self.tmp.cleanup()

    def request(self, path, method="GET", body=None, session=True, origin=DEFAULT_ORIGIN):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"}
        if session:
            headers["X-Agent-Office-Session"] = self.session_token
        if origin:
            headers["Origin"] = origin
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else None
            return resp.status, payload
        finally:
            conn.close()

    def wait_http(self, path, predicate, timeout=12.0):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            status, payload = self.request(path)
            last = (status, payload)
            if status == 200 and predicate(payload):
                return payload
            time.sleep(0.1)
        self.fail("condition not reached: %r" % (last,))

    def test_bridge_routes_main_session_lifecycle(self):
        status, payload = self.request("/agent-sessions/agents", session=False)
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], "unauthorized")

        status, agents = self.request("/agent-sessions/agents")
        self.assertEqual(status, 200)
        by_id = {row["id"]: row for row in agents["agents"]}
        self.assertTrue(by_id["claude"]["available"])
        self.assertEqual(agents["defaultAgentKind"], "claude")

        status, workspace = self.request("/code/workspaces", method="POST", body={
            "path": str(self.workspace), "name": "主会话测试仓库"})
        self.assertEqual(status, 201, workspace)
        workspace_id = workspace["workspace"]["id"]

        status, created = self.request("/agent-sessions", method="POST", body={
            "workspaceId": workspace_id, "agentKind": "claude",
            "title": "桥接主会话", "permissionMode": "supervised"})
        self.assertEqual(status, 201, created)
        session = created["session"]
        sid = session["id"]
        self.created_ids.append(sid)
        self.assertEqual(session["workspaceId"], workspace_id)
        self.assertEqual(session["status"], "idle")
        self.assertTrue(session["ownerAlive"])

        status, sent = self.request(
            "/agent-sessions/%s/messages" % sid, method="POST",
            body={"text": "桥接第一轮", "mode": "immediate"})
        self.assertEqual(status, 200, sent)
        events = self.wait_http(
            "/agent-sessions/%s/events?since=0" % sid,
            lambda data: any(e["type"] == "turn_complete" for e in data["events"]))
        self.assertTrue(any("已完成：桥接第一轮" in str(e.get("text") or "")
                            for e in events["events"] if e["type"] == "assistant_text"))
        self.assertEqual(events["session"]["status"], "idle")

        # Permission round-trip through the bridge.
        status, _ = self.request(
            "/agent-sessions/%s/messages" % sid, method="POST",
            body={"text": "APPROVE bridge write", "mode": "immediate"})
        self.assertEqual(status, 200)
        perm_events = self.wait_http(
            "/agent-sessions/%s/events?since=0" % sid,
            lambda data: any(e["type"] == "permission_request" for e in data["events"]))
        request_id = [e for e in perm_events["events"]
                      if e["type"] == "permission_request"][-1]["requestId"]
        self.assertEqual(perm_events["session"]["status"], "waiting_permission")
        status, resolved = self.request(
            "/agent-sessions/%s/permissions/%s" % (sid, request_id),
            method="POST", body={"decision": "allow"})
        self.assertEqual(status, 200, resolved)
        self.wait_http(
            "/agent-sessions/%s/events?since=0" % sid,
            lambda data: any(e["type"] == "permission_resolved" for e in data["events"]))

        status, diff = self.request("/agent-sessions/%s/diff" % sid)
        self.assertEqual(status, 200)
        self.assertIn("notes.txt", [row["path"] for row in diff["diff"]["files"]])

        status, checkpoints = self.request("/agent-sessions/%s/checkpoints" % sid)
        self.assertEqual(status, 200, checkpoints)
        self.assertGreaterEqual(len(checkpoints["checkpoints"]), 1)
        checkpoint_id = checkpoints["checkpoints"][-1]["id"]
        status, refused = self.request(
            "/agent-sessions/%s/rollback" % sid, method="POST", body={})
        self.assertEqual(status, 400)
        self.assertEqual(refused["code"], "confirmation_required")
        status, committed = self.request(
            "/agent-sessions/%s/commit" % sid, method="POST",
            body={"message": "feat: bridge commit main session"})
        self.assertEqual(status, 200, committed)
        self.assertEqual(committed["commit"]["subject"], "feat: bridge commit main session")
        self.assertIn("notes.txt", committed["commit"]["files"])
        status, clean_diff = self.request("/agent-sessions/%s/diff" % sid)
        self.assertEqual(status, 200)
        self.assertEqual(clean_diff["diff"]["files"], [])
        self.assertTrue(checkpoint_id)

        # Owner must survive a bridge restart; events and conversation continue.
        self.stop_bridge()
        time.sleep(0.3)
        self.start_bridge()
        status, fetched = self.request("/agent-sessions/%s" % sid)
        self.assertEqual(status, 200)
        self.assertTrue(fetched["session"]["ownerAlive"])
        self.assertEqual(fetched["session"]["status"], "idle")
        status, sent2 = self.request(
            "/agent-sessions/%s/messages" % sid, method="POST",
            body={"text": "桥接重启后继续", "mode": "immediate"})
        self.assertEqual(status, 200, sent2)
        after = self.wait_http(
            "/agent-sessions/%s/events?since=0" % sid,
            lambda data: any("已完成：桥接重启后继续" in str(e.get("text") or "")
                             for e in data["events"] if e["type"] == "assistant_text"))
        self.assertGreater(after["nextSeq"], events["nextSeq"])

        # Stop and confirm the session shows as stopped.
        status, stopped = self.request(
            "/agent-sessions/%s/stop" % sid, method="POST", body={})
        self.assertEqual(status, 200, stopped)
        self.assertEqual(stopped["session"]["status"], "stopped")
        status, listed = self.request("/agent-sessions?workspaceId=%s" % workspace_id)
        self.assertEqual(status, 200)
        row = next(item for item in listed["sessions"] if item["id"] == sid)
        self.assertEqual(row["status"], "stopped")


if __name__ == "__main__":
    unittest.main()
