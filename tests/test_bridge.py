#!/usr/bin/env python3
"""Integration tests for the local bridge. Standard library only.

Run with:
    python3 -m unittest discover -s tests -v
"""
import hashlib
import hmac
import io
import json
import os
import zipfile
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BRIDGE = ROOT / "bridge.py"


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class MockProviderHandler(BaseHTTPRequestHandler):
    seen = []
    flaky_until = None

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path.startswith("/update/latest"):
            data = {
                "tag_name": "v9.9.9",
                "name": "Agent Office v9.9.9",
                "body": "Mock release for bridge tests.",
                "html_url": "https://example.test/releases/v9.9.9",
                "tarball_url": "http://127.0.0.1:%d/update/tarball" % self.server.server_address[1],
                "published_at": "2026-11-25T00:00:00Z",
            }
            body = json.dumps(data).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8"))
        except ValueError:
            payload = {}
        MockProviderHandler.seen.append({
            "path": self.path,
            "authorization": self.headers.get("Authorization"),
            "x-api-key": self.headers.get("x-api-key"),
            "x-goog-api-key": self.headers.get("x-goog-api-key"),
            "payload": payload,
        })
        prompt_text = json.dumps(payload, ensure_ascii=False)
        if "SLOW_TEST" in prompt_text:
            time.sleep(0.35)
        if "FLAKY_ONCE" in prompt_text:
            now = time.time()
            if MockProviderHandler.flaky_until is None:
                MockProviderHandler.flaky_until = now + 1.0
            if now < MockProviderHandler.flaky_until:
                body = json.dumps({"error": "transient mock failure"}).encode("utf-8")
                self.send_response(503)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
        mission_report = "deliverable" in prompt_text
        placeholder_report = "PLACEHOLDER_DELIVERABLE" in prompt_text
        incomplete_report = "INCOMPLETE_REPORT" in prompt_text
        needs_approval = "NEEDS_APPROVAL" in prompt_text and "任务：需求边界与验收" in prompt_text
        invalid_gate = "INVALID_GATE" in prompt_text and not needs_approval
        if placeholder_report:
            report_text = json.dumps({
                "summary": "已完成任务并提交交付物。",
                "done": ["完成主要工作"],
                "next": ["按验收标准复核交付物"],
                "risks": ["未发现新增风险"],
                "solution": "已按验收标准完成。",
                "evidence": ["任务执行报告"],
                "deliverable": "已完成任务并提交交付物。",
                "needsBoss": [],
            }, ensure_ascii=False)
        elif incomplete_report:
            report_text = json.dumps({
                "summary": "Partial mock report",
                "deliverable": "# Partial deliverable\n\nThis repaired partial report still contains a concrete, usable deliverable with implementation notes and verification steps so the quality gate can evaluate the repair path instead of treating it as a placeholder.",
            }, ensure_ascii=False)
        else:
            report_text = json.dumps({
            "summary": "Mock agent report", "done": ["mock step"],
            "next": ["review"], "risks": ["mock risk"],
            "solution": "mock fallback and verification", "evidence": ["mock"],
            "deliverable": "# Mock deliverable\n\nThis is a test artifact with enough concrete content to pass the usable-deliverable gate. It includes the implementation notes, verification steps and the exact files a reviewer should check before accepting the task.",
            "needsBoss": ["spend"] if needs_approval else (["technical"] if invalid_gate else []),
            "approval": ({
                "type": "spend", "title": "Mock spend approval",
                "description": "Approve a small test spend.", "amount": 10,
                "currency": "CNY"
            } if needs_approval else None),
        }, ensure_ascii=False)
        if self.path.endswith("/chat/completions"):
            data = {
                "choices": [{"message": {"content": report_text if mission_report else "OK from openai"}}],
                "usage": {"prompt_tokens": 7, "completion_tokens": 2},
            }
        elif self.path.endswith("/messages"):
            data = {
                "content": [{"type": "text", "text": report_text if mission_report else "OK from anthropic"}],
                "usage": {"input_tokens": 5, "output_tokens": 2},
            }
        elif ":generateContent" in self.path:
            data = {
                "candidates": [{"content": {"parts": [
                    {"text": report_text if mission_report else "OK from gemini"}]}}],
                "usageMetadata": {"promptTokenCount": 6, "candidatesTokenCount": 2},
            }
        else:
            self.send_response(404)
            self.end_headers()
            return
        body = json.dumps(data).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class BridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.port = free_port()
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.mock = ThreadingHTTPServer(("127.0.0.1", 0), MockProviderHandler)
        cls.mock_port = cls.mock.server_address[1]
        threading.Thread(target=cls.mock.serve_forever, daemon=True).start()
        providers = {
            "deepseek": {
                "apiKey": "test-openai",
                "baseUrl": "http://127.0.0.1:%d/v1" % cls.mock_port,
                "model": "mock-openai",
            },
            "gemini": {
                "apiKey": "test-gemini",
                "baseUrl": "http://127.0.0.1:%d/v1beta" % cls.mock_port,
                "model": "mock-gemini",
            },
            "anthropic": {
                "apiKey": "test-anthropic",
                "baseUrl": "http://127.0.0.1:%d/v1" % cls.mock_port,
                "model": "mock-claude",
            },
        }
        providers_path = Path(cls.tmp.name) / "providers.json"
        providers_path.write_text(json.dumps(providers), "utf-8")
        cls.providers_path = providers_path
        cls.providers_original = providers_path.read_text("utf-8")
        env = {
            key: value for key, value in os.environ.items()
            if not key.startswith((
                "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
                "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
                "ARK_", "WORKBUDDY_", "OLLAMA_",
            ))
        }
        # Isolated environment credentials for the detection/configure flow.
        env["MOONSHOT_API_KEY"] = "test-env-kimi"
        env["AGENT_OFFICE_KIMI_BASE_URL"] = "http://127.0.0.1:%d/v1" % cls.mock_port
        env["AGENT_OFFICE_KIMI_MODEL"] = "mock-kimi-env"
        env["BRIDGE_STATE_DIR"] = cls.tmp.name
        env["BRIDGE_STATE"] = str(Path(cls.tmp.name) / "bridge-state.json")
        env["BRIDGE_PROVIDERS"] = str(providers_path)
        env["AGENT_OFFICE_UPDATE_API"] = (
            "http://127.0.0.1:%d/update/latest" % cls.mock_port
        )
        env["AGENT_OFFICE_UPDATE_MODE"] = "archive"
        cls.proc = subprocess.Popen(
            [sys.executable, "-I", str(BRIDGE), "--port", str(cls.port)],
            cwd=cls.tmp.name,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        deadline = time.time() + 45
        cls.session = ""
        while time.time() < deadline:
            token_file = Path(cls.tmp.name) / "browser-session.token"
            if token_file.exists():
                cls.session = token_file.read_text("utf-8").strip()
            try:
                status, _ = cls.request("/health")
                if status == 200:
                    return
            except (urllib.error.URLError, ConnectionError, OSError):
                pass
            time.sleep(0.1)
        cls.proc.terminate()
        raise RuntimeError("bridge did not start")

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.mock.shutdown()
        cls.mock.server_close()
        cls.tmp.cleanup()

    @classmethod
    def request(cls, path, method="GET", body=None, headers=None, timeout=15):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(
            cls.base + path,
            data=data,
            method=method,
            headers={"Content-Type": "application/json",
                     "Origin": "http://127.0.0.1:5173",
                     "X-Agent-Office-Session": cls.session, **(headers or {})},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                raw = res.read().decode("utf-8")
                return res.status, json.loads(raw) if raw.startswith(("{", "[")) else raw
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return exc.code, json.loads(raw) if raw.startswith(("{", "[")) else raw

    @classmethod
    def raw_request(cls, path, body, headers=None):
        req = urllib.request.Request(
            cls.base + path, data=body, method="POST",
            headers={"Content-Type": "application/octet-stream",
                     "Origin": "http://127.0.0.1:5173",
                     "X-Agent-Office-Session": cls.session, **(headers or {})},
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                raw = res.read().decode("utf-8")
                return res.status, json.loads(raw) if raw.startswith(("{", "[")) else raw
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return exc.code, json.loads(raw) if raw.startswith(("{", "[")) else raw

    @classmethod
    def anon_request(cls, path, method="GET", body=None, headers=None, timeout=15):
        """A request with no Origin, as a CLI/curl/agent would send."""
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(
            cls.base + path, data=data, method=method,
            headers={"Content-Type": "application/json", **(headers or {})},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                raw = res.read().decode("utf-8")
                return res.status, json.loads(raw) if raw.startswith(("{", "[")) else raw
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return exc.code, json.loads(raw) if raw.startswith(("{", "[")) else raw

    def make_signed_headers(self, agent_id, secret, body=None):
        raw = b"" if body is None else json.dumps(body).encode("utf-8")
        stamp = str(int(time.time()))
        signature = hmac.new(bytes.fromhex(secret),
                             (stamp + ".").encode("utf-8") + raw,
                             hashlib.sha256).hexdigest()
        return raw, {
            "X-Agent-Id": agent_id,
            "X-Agent-Signature": signature,
            "X-Agent-Timestamp": stamp,
        }

    def make_pair(self):
        status, data = self.request("/pair/code", "POST", {})
        self.assertEqual(status, 200)
        return data["pair"]

    def test_health(self):
        status, data = self.request("/health")
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])
        self.assertEqual(data["service"], "agent-office-bridge")
        self.assertTrue(data["version"])
        self.assertTrue(data["bootId"])
        self.assertIn("execution", data)
        self.assertIn("evidence", data)

    def test_execution_capabilities_endpoint(self):
        status, data = self.request("/execution/capabilities")
        self.assertEqual(status, 200)
        self.assertIn("execution", data)
        self.assertIn("evidence", data)
        self.assertTrue(data["evidence"]["available"])
        self.assertIn("backend", data["execution"])

    def test_mission_workspace_flow(self):
        status, recommendation = self.request("/missions/recommend", "POST", {
            "title": "Recommendation",
            "description": "Build a tested landing page with copy, design, code and QA.",
            "acceptance": "Recommendation includes concrete executors.",
        })
        self.assertEqual(status, 200, recommendation)
        self.assertTrue(recommendation["tasks"])
        self.assertTrue(recommendation["suggestedMemberIds"])
        self.assertTrue(recommendation["preferredExecutors"])
        self.assertTrue(all(t["estimate"]["tokens"] > 0 for t in recommendation["tasks"]))

        status, data = self.request("/missions", "POST", {
            "title": "Bridge mission test",
            "description": "Build a tested landing page with copy, design, code and QA.",
            "acceptance": "Landing page works and tests pass.",
            "autoDiscuss": False,
        })
        self.assertEqual(status, 201, data)
        mission = data["mission"]
        self.assertTrue(mission["conversationId"])
        self.assertGreaterEqual(len(mission["tasks"]), 4)
        self.assertTrue(mission["coverage"]["noIdle"])
        member = mission["members"][0]

        status, overview = self.request("/missions/overview")
        self.assertEqual(status, 200)
        self.assertTrue(any(m["id"] == mission["id"] for m in overview["missions"]))

        status, msg = self.request(
            "/conversations/%s/messages" % mission["conversationId"], "POST",
            {"senderId": "boss", "senderType": "boss", "text": "bridge chat"},
        )
        self.assertEqual(status, 201)
        self.assertEqual(msg["message"]["text"], "bridge chat")

        status, upload = self.raw_request(
            "/files", b"# bridge document\n",
            {"X-Filename": "bridge.md", "X-Mime": "text/markdown",
             "X-Mission-Id": mission["id"],
             "X-Conversation-Id": mission["conversationId"]},
        )
        self.assertEqual(status, 200, upload)
        artifact = upload["artifact"]
        self.assertIn("bridge document", artifact["extractedText"])
        status, attached = self.request(
            "/conversations/%s/messages" % mission["conversationId"], "POST",
            {"senderId": "boss", "senderType": "boss", "text": "attachment",
             "attachmentIds": [artifact["id"]]},
        )
        self.assertEqual(status, 201)
        self.assertEqual(attached["message"]["attachments"][0]["name"], "bridge.md")
        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", "/files/%s/raw" % artifact["id"],
                         headers={"Origin": "http://127.0.0.1:5173",
                                  "X-Agent-Office-Session": self.session})
            res = conn.getresponse()
            self.assertEqual(res.status, 200)
            self.assertIn(b"bridge document", res.read())
        finally:
            conn.close()

        status, error = self.request(
            "/conversations/%s/messages" % mission["conversationId"], "POST",
            {"senderId": member["id"], "senderType": "agent", "type": "report",
             "report": {"summary": "x", "done": [], "next": ["y"], "risks": ["z"],
                        "solution": ""}},
        )
        self.assertEqual(status, 400)
        self.assertEqual(error["code"], "report_needs_solution")

        status, report = self.request(
            "/conversations/%s/messages" % mission["conversationId"], "POST",
            {"senderId": member["id"], "senderType": "agent", "type": "report",
             "report": {"summary": "need budget", "done": ["r"], "next": ["buy"],
                        "risks": ["cost"], "solution": "buy smallest first",
                        "needsBoss": ["spend"],
                        "approval": {"type": "spend", "title": "Bridge spend",
                                     "amount": 10}}},
        )
        self.assertEqual(status, 201)
        status, approvals = self.request("/approvals?status=pending")
        approval = next(a for a in approvals["approvals"] if a["title"] == "Bridge spend")
        status, resolved = self.request(
            "/approvals/%s/resolve" % approval["id"], "POST",
            {"decision": "approved", "note": "ok"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(resolved["approval"]["status"], "approved")

        status, direct = self.request("/conversations", "POST", {
            "kind": "direct", "memberIds": [member["id"]],
        })
        self.assertEqual(status, 201)
        direct_id = direct["conversation"]["id"]
        status, _ = self.request(
            "/conversations/%s/messages" % direct_id, "POST",
            {"senderId": "boss", "senderType": "boss", "type": "text",
             "text": "用一句话介绍你能做什么。"},
        )
        self.assertEqual(status, 201)
        reply = None
        deadline = time.time() + 45
        while time.time() < deadline:
            _, listing = self.request("/conversations/%s/messages?since=0" % direct_id)
            reply = next((m for m in listing["messages"]
                          if m.get("senderType") == "agent"
                          and (m.get("meta") or {}).get("chatReply")), None)
            if reply:
                break
            time.sleep(0.15)
        self.assertIsNotNone(reply, "direct chat agent reply")
        self.assertTrue(reply.get("text"))
        status, _ = self.request("/conversations/%s" % direct_id, "DELETE")
        self.assertEqual(status, 200)
        group_ids = [m["id"] for m in mission["members"][:2]]
        if len(group_ids) >= 2:
            status, group = self.request("/conversations", "POST", {
                "kind": "group", "memberIds": group_ids,
            })
            self.assertEqual(status, 201)
            group_id = group["conversation"]["id"]
            status, _ = self.request(
                "/conversations/%s/messages" % group_id, "POST",
                {"senderId": "boss", "senderType": "boss", "type": "text",
                 "text": "大家好，各自用一句话说明能负责什么。"},
            )
            self.assertEqual(status, 201)
            group_reply = None
            deadline = time.time() + 45
            while time.time() < deadline:
                _, listing = self.request("/conversations/%s/messages?since=0" % group_id)
                group_reply = next((m for m in listing["messages"]
                                    if m.get("senderType") == "agent"
                                    and (m.get("meta") or {}).get("chatReply")), None)
                if group_reply:
                    break
                time.sleep(0.15)
            self.assertIsNotNone(group_reply, "group chat agent reply")
            status, _ = self.request("/conversations/%s" % group_id, "DELETE")
            self.assertEqual(status, 200)
        status, _ = self.request("/missions/%s" % mission["id"], "DELETE")
        self.assertEqual(status, 200)

    def test_memory_api_and_search(self):
        status, created = self.request("/memories", "POST", {
            "title": "Rollback drill",
            "text": "Always rehearse a rollback before a public launch.",
            "scope": "workspace",
            "tags": ["launch", "risk"],
            "pinned": True,
        })
        self.assertEqual(status, 201)
        memory_id = created["memory"]["id"]
        status, listing = self.request("/memories")
        self.assertEqual(status, 200)
        self.assertTrue(any(row["id"] == memory_id for row in listing["memories"]))
        status, found = self.request("/search?q=" + urllib.parse.quote("rollback"))
        self.assertEqual(status, 200)
        self.assertTrue(any(row["id"] == memory_id for row in found["memories"]))
        status, updated = self.request("/memories/" + memory_id, "PATCH", {
            "title": "Rollback drill v2", "pinned": False
        })
        self.assertEqual(status, 200)
        self.assertEqual(updated["memory"]["title"], "Rollback drill v2")
        self.assertEqual(self.request("/memories/" + memory_id, "DELETE")[0], 200)

    def test_conversation_unread_pin_mute_and_rename(self):
        status, directory = self.request("/missions/agents")
        self.assertEqual(status, 200)
        members = [a["id"] for a in directory["agents"][:2]]
        self.assertGreaterEqual(len(members), 2)
        status, created = self.request("/conversations", "POST", {
            "kind": "group", "title": "Chat metadata", "memberIds": members,
        })
        self.assertEqual(status, 201, created)
        conversation = created["conversation"]
        self.assertFalse(conversation["pinned"])
        self.assertFalse(conversation["muted"])
        self.assertEqual(conversation["unreadCount"], 0)
        self.assertEqual(conversation["readSeq"], 0)
        status, boss = self.request(
            "/conversations/%s/messages" % conversation["id"], "POST",
            {"senderId": "boss", "senderType": "boss", "type": "proposal", "text": "hello"},
        )
        self.assertEqual(status, 201, boss)
        after_boss = self.request("/conversations/%s" % conversation["id"])[1]["conversation"]
        self.assertEqual(after_boss["readSeq"], boss["message"]["seq"])
        self.assertEqual(after_boss["unreadCount"], 0)
        status, reply = self.request(
            "/conversations/%s/messages" % conversation["id"], "POST",
            {"senderId": members[0], "senderType": "agent", "type": "text", "text": "reply"},
        )
        self.assertEqual(status, 201, reply)
        after_reply = self.request("/conversations/%s" % conversation["id"])[1]["conversation"]
        self.assertEqual(after_reply["unreadCount"], 1)
        self.assertEqual(after_reply["lastSeq"], reply["message"]["seq"])
        status, patched = self.request(
            "/conversations/%s" % conversation["id"], "PATCH",
            {"title": "Renamed room", "pinned": True, "muted": True,
             "readSeq": reply["message"]["seq"]},
        )
        self.assertEqual(status, 200, patched)
        row = patched["conversation"]
        self.assertEqual(row["title"], "Renamed room")
        self.assertTrue(row["pinned"])
        self.assertTrue(row["muted"])
        self.assertEqual(row["unreadCount"], 0)
        status, bad = self.request(
            "/conversations/%s" % conversation["id"], "PATCH", {"readSeq": "nope"})
        self.assertEqual(status, 400, bad)
        self.request("/conversations/%s" % conversation["id"], "DELETE")

    def test_mission_group_chat_replies_during_active_autorun(self):
        status, data = self.request("/missions", "POST", {
            "title": "Active chat auto mission",
            "description": "SLOW_TEST: build and verify a landing page with QA.",
            "acceptance": "The mission group still answers the boss while auto-run is active.",
            "autoDiscuss": False,
            "autoRun": True,
        })
        self.assertEqual(status, 201, data)
        mission = data["mission"]
        mission_id = mission["id"]
        conversation_id = mission["conversationId"]
        active = ("queued", "discussing", "running", "waiting_boss")
        auto_status = ""
        deadline = time.time() + 15
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            auto_status = ((detail.get("mission") or {}).get("autoRun") or {}).get("status") or ""
            if auto_status in active or auto_status in ("done", "error", "stopped"):
                break
            time.sleep(0.1)
        self.assertIn(auto_status, active, detail)
        status, sent = self.request(
            "/conversations/%s/messages" % conversation_id, "POST",
            {"senderId": "boss", "senderType": "boss", "type": "text",
             "text": "执行中收到请回复一句进度。"},
        )
        self.assertEqual(status, 201, sent)
        reply = None
        deadline = time.time() + 45
        while time.time() < deadline:
            _, listing = self.request("/conversations/%s/messages?since=0" % conversation_id)
            reply = next((m for m in listing["messages"]
                          if m.get("senderType") == "agent"
                          and (m.get("meta") or {}).get("chatReply")), None)
            if reply:
                break
            time.sleep(0.2)
        self.assertIsNotNone(reply, "mission group agent reply during auto-run")
        self.assertTrue(reply.get("text"))
        self.request("/missions/%s/autorun/stop" % mission_id, "POST", {})
        time.sleep(0.5)
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_mcp_server_protocol(self):
        status, init = self.request("/mcp", "POST", {
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                       "clientInfo": {"name": "test", "version": "1"}},
        })
        self.assertEqual(status, 200, init)
        self.assertEqual(init["result"]["serverInfo"]["name"], "agent-office")
        status, tools = self.request("/mcp", "POST", {
            "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {},
        })
        self.assertEqual(status, 200, tools)
        self.assertGreaterEqual(len(tools["result"]["tools"]), 5)
        self.assertIn("agent_office_list_tasks",
                      [tool["name"] for tool in tools["result"]["tools"]])

        self.request("/agents", "POST", {
            "id": "ext-mcp-test", "name": "MCP Test", "runtime": "mcp",
            "skills": ["mcp"], "role": "operator",
        })
        status, result = self.request("/mcp", "POST", {
            "jsonrpc": "2.0", "id": 3, "method": "tools/call",
            "params": {"name": "agent_office_list_tasks", "arguments": {}},
        }, headers={"X-Agent-Id": "ext-mcp-test"})
        self.assertEqual(status, 200, result)
        self.assertFalse(result["result"]["isError"])
        self.assertIn("tasks", result["result"]["content"][0]["text"])
        status, bad = self.request("/mcp", "POST", {
            "jsonrpc": "2.0", "id": 4, "method": "tools/call",
            "params": {"name": "agent_office_list_tasks", "arguments": {}},
        })
        self.assertEqual(status, 200)
        self.assertTrue(bad["result"]["isError"])
        self.request("/agents/ext-mcp-test", "DELETE")

    def test_mcp_deliverable_and_evidence_receipt(self):
        agent_id = "ext-mcp-evidence"
        self.request("/agents", "POST", {
            "id": agent_id, "name": "Evidence Worker", "runtime": "mcp",
            "skills": ["mcp", "test"], "role": "engineer",
        })
        status, data = self.request("/missions", "POST", {
            "title": "MCP evidence mission",
            "description": "Deliver a tested text artifact through MCP.",
            "acceptance": "The artifact and report have a verified receipt.",
            "memberIds": [agent_id],
            "autoRun": False,
            "autoDiscuss": False,
        })
        self.assertEqual(status, 201, data)
        mission = data["mission"]
        task = next(t for t in mission["tasks"] if t["assigneeId"] == agent_id)
        status, uploaded = self.request("/mcp", "POST", {
            "jsonrpc": "2.0", "id": 10, "method": "tools/call",
            "params": {"name": "agent_office_upload_deliverable", "arguments": {
                "taskId": task["id"], "name": "test/test_ok.py",
                "content": "import unittest\nclass T(unittest.TestCase):\n"
                           "    def test_ok(self): self.assertTrue(True)\n",
            }},
        }, headers={"X-Agent-Id": agent_id})
        self.assertEqual(status, 200, uploaded)
        payload = json.loads(uploaded["result"]["content"][0]["text"])
        self.assertTrue(payload["ok"], payload)
        artifact_id = payload["artifact"]["id"]
        status, reported = self.request("/mcp", "POST", {
            "jsonrpc": "2.0", "id": 11, "method": "tools/call",
            "params": {"name": "agent_office_report_task", "arguments": {
                "taskId": task["id"], "status": "review",
                "artifactIds": [artifact_id],
                "report": {
                    "summary": "MCP deliverable submitted",
                    "done": ["uploaded test file"],
                    "next": ["run tests"],
                    "risks": ["none"],
                    "solution": "Use the local sandbox",
                    "evidence": ["test/test_ok.py"],
                },
            }},
        }, headers={"X-Agent-Id": agent_id})
        self.assertEqual(status, 200, reported)
        reported_payload = json.loads(reported["result"]["content"][0]["text"])
        self.assertTrue(reported_payload["ok"], reported_payload)
        self.assertTrue(reported_payload["task"].get("evidence"))
        status, full = self.request("/missions/" + mission["id"])
        self.assertEqual(status, 200)
        full_task = next(t for t in full["mission"]["tasks"] if t["id"] == task["id"])
        self.assertEqual(full_task["evidence"][0]["source"], "external-agent")
        self.assertFalse(full_task["evidence"][0]["attestation"]["identityVerified"])
        status, verified = self.request(
            "/missions/%s/evidence/verify" % mission["id"], "POST", {})
        self.assertEqual(status, 200, verified)
        self.assertEqual(verified["verification"]["status"], "valid",
                         verified["verification"])
        self.assertEqual(verified["verification"]["receipts"][0]["checks"]["artifacts"], "passed")
        self.assertEqual(len(verified["verification"]["receipts"][0]["artifacts"]), 1)
        self.request("/missions/%s" % mission["id"], "DELETE")
        self.request("/agents/%s" % agent_id, "DELETE")

    def test_mcp_signed_report_marks_agent_identity_verified(self):
        agent_id = "ext-mcp-signed"
        status, created = self.request("/agents", "POST", {
            "id": agent_id, "name": "Signed Worker", "runtime": "mcp",
            "skills": ["mcp", "test"], "role": "engineer",
        })
        self.assertEqual(status, 200, created)
        secret = created.get("signingSecret") or ""
        self.assertTrue(secret, created)
        self.assertEqual(created["agent"]["signingKeyId"],
                         hashlib.sha256(bytes.fromhex(secret)).hexdigest()[:16])
        status, catalog = self.request("/agents")
        self.assertNotIn(secret, json.dumps(catalog))
        status, data = self.request("/missions", "POST", {
            "title": "Signed MCP mission",
            "description": "Verify signed MCP reports and evidence receipts.",
            "acceptance": "Signed report is marked identity verified.",
            "memberIds": [agent_id],
            "autoRun": False,
            "autoDiscuss": False,
        })
        self.assertEqual(status, 201, data)
        mission = data["mission"]
        task = next(t for t in mission["tasks"] if t["assigneeId"] == agent_id)
        body = {
            "jsonrpc": "2.0", "id": 21, "method": "tools/call",
            "params": {"name": "agent_office_report_task", "arguments": {
                "taskId": task["id"], "status": "review",
                "report": {
                    "summary": "Signed report", "done": ["verified"],
                    "next": ["continue"], "risks": ["none"],
                    "solution": "Use the signed channel",
                    "evidence": ["signature"],
                },
            }},
        }
        raw = json.dumps(body).encode("utf-8")
        stamp = str(int(time.time()))
        signature = hmac.new(bytes.fromhex(secret),
                             (stamp + ".").encode("utf-8") + raw,
                             hashlib.sha256).hexdigest()
        status, reported = self.request("/mcp", "POST", body, headers={
            "X-Agent-Id": agent_id,
            "X-Agent-Signature": signature,
            "X-Agent-Timestamp": stamp,
        })
        self.assertEqual(status, 200, reported)
        self.assertNotIn("error", reported, reported)
        payload = json.loads(reported["result"]["content"][0]["text"])
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["task"]["evidence"][0]["attestation"]["identityBasis"],
                         "agent-hmac")
        self.assertTrue(payload["task"]["evidence"][0]["attestation"]["identityVerified"])
        status, verified = self.request(
            "/missions/%s/evidence/verify" % mission["id"], "POST", {})
        self.assertEqual(status, 200, verified)
        self.assertEqual(verified["verification"]["status"], "valid")
        # A signature over different bytes must be rejected.
        bad = dict(body)
        bad["id"] = 22
        bad_raw = json.dumps(bad).encode("utf-8")
        bad_sig = hmac.new(bytes.fromhex(secret),
                           (stamp + ".").encode("utf-8") + bad_raw,
                           hashlib.sha256).hexdigest()
        status, rejected = self.request("/mcp", "POST", bad, headers={
            "X-Agent-Id": agent_id,
            "X-Agent-Signature": bad_sig[:-2] + "00",
            "X-Agent-Timestamp": stamp,
        })
        self.assertEqual(status, 200, rejected)
        self.assertIn("error", rejected, rejected)
        # The exact signed request is replay-protected.
        status, replay = self.request("/mcp", "POST", body, headers={
            "X-Agent-Id": agent_id,
            "X-Agent-Signature": signature,
            "X-Agent-Timestamp": stamp,
        })
        self.assertEqual(status, 200, replay)
        self.assertIn("error", replay, replay)
        status, rotated = self.request(
            "/agents/%s/signing-key" % agent_id, "POST", {})
        self.assertEqual(status, 200, rotated)
        self.assertNotEqual(rotated.get("signingSecret"), secret)
        self.assertTrue(rotated.get("agent", {}).get("signingKeyId"))
        state_path = Path(self.tmp.name) / "bridge-state.json"
        self.assertEqual(state_path.stat().st_mode & 0o777, 0o600)
        self.request("/missions/%s" % mission["id"], "DELETE")
        self.request("/agents/%s" % agent_id, "DELETE")

    def test_external_agent_role_and_avatar(self):
        status, meta = self.request("/agents")
        self.assertEqual(status, 200)
        self.assertTrue(meta["meta"]["roles"])
        self.assertTrue(meta["meta"]["avatars"])

        status, data = self.request("/agents", "POST", {
            "id": "ext-role-test", "name": "Role Test", "runtime": "test",
            "skills": ["research"], "role": "qa", "avatar": "fox",
        })
        self.assertEqual(status, 200, data)
        self.assertEqual(data["agent"]["role"], "qa")
        self.assertEqual(data["agent"]["logoText"], "🦊")

        status, data = self.request("/agents/ext-role-test", "PATCH", {
            "role": "design", "avatar": "custom", "avatarText": "Z9",
            "avatarColor": "#123456",
        })
        self.assertEqual(status, 200, data)
        self.assertEqual(data["agent"]["role"], "design")
        self.assertEqual(data["agent"]["logoText"], "Z9")
        status, directory = self.request("/missions/agents")
        row = next(a for a in directory["agents"] if a["id"] == "ext-role-test")
        self.assertEqual(row["role"], "design")
        self.assertEqual(row["logoText"], "Z9")
        self.assertEqual(row["logoColor"], "#123456")

        status, invalid = self.request("/agents/ext-role-test", "PATCH", {"role": "wizard"})
        self.assertEqual(status, 400)
        status, recommendation = self.request("/missions/recommend", "POST", {
            "description": "Design a landing page and run QA.",
            "acceptance": "Design and QA are covered.",
        })
        self.assertEqual(status, 200, recommendation)
        self.assertEqual(recommendation["scope"], "external")
        self.assertIn("ext-role-test", recommendation["suggestedMemberIds"])
        self.assertTrue(any(agent["id"] == "ext-role-test"
                            for task in recommendation["tasks"]
                            for agent in task["recommended"]))
        self.request("/agents/ext-role-test", "DELETE")

    def test_mission_ai_task_run(self):
        status, data = self.request("/missions", "POST", {
            "title": "AI run mission",
            "description": "Produce a concrete plan and a deliverable for a landing page.",
            "acceptance": "A report and a Markdown deliverable are stored.",
            "autoDiscuss": False,
        })
        self.assertEqual(status, 201, data)
        mission = data["mission"]
        self.assertTrue(mission["workflow"]["enabled"])
        self.assertEqual(mission["workflow"]["version"], "2.0")
        self.assertTrue(mission["workflow"]["contract"]["artifactId"])
        task = next(t for t in mission["tasks"] if t["status"] == "assigned")
        self.assertTrue(task["taskCard"]["successCriteria"])
        self.assertNotEqual(task["verifierId"], task["assigneeId"])
        status, result = self.request(
            "/missions/%s/tasks/%s/run" % (mission["id"], task["id"]), "POST", {})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["task"]["status"], "review")
        self.assertTrue(result["artifact"]["extractedText"])
        self.assertIn("Mock deliverable", result["artifact"]["extractedText"])
        self.assertTrue(result["provider"])
        self.assertTrue(result["verification"]["workflow"]["independent"])
        task_dir = Path(self.tmp.name) / "uploads" / ("task-" + task["id"])
        self.assertTrue(task_dir.is_dir(), task_dir)
        self.assertTrue(any(task_dir.iterdir()))
        self.assertTrue(any(
            "多 Agent 工作流 v2.0" in json.dumps(row.get("payload") or {}, ensure_ascii=False)
            for row in MockProviderHandler.seen
        ))
        self.assertGreater(result["usage"]["tokensIn"], 0)
        self.assertGreater(result["task"]["actual"]["tokens"], 0)
        status, calls = self.request("/model-calls?missionId=" + mission["id"])
        self.assertEqual(status, 200)
        self.assertTrue(calls["calls"])
        self.assertGreater(calls["summary"]["tokensOut"], 0)
        self.assertTrue(any(c["purpose"] == "task" for c in calls["calls"]))
        detail = self.request("/missions/" + mission["id"])[1]["mission"]
        self.assertIn("contextInsight", detail)
        self.assertGreater(detail["contextInsight"]["estimatedInputTokens"], 0)
        messages = self.request(
            "/conversations/%s/messages" % mission["conversationId"])[1]["messages"]
        self.assertTrue(any(m["type"] == "report" and m.get("usage", {}).get("tokensIn", 0) > 0
                            for m in messages))
        self.request("/missions/%s" % mission["id"], "DELETE")

    def test_mission_autorun_rejects_placeholder_deliverable(self):
        status, data = self.request("/missions", "POST", {
            "title": "Placeholder delivery guard",
            "description": "PLACEHOLDER_DELIVERABLE: produce a concrete deliverable.",
            "acceptance": "The task must not be marked done without a usable artifact.",
            "autoDiscuss": False,
            "autoRun": True,
        })
        self.assertEqual(status, 201, data)
        mission_id = data["mission"]["id"]
        deadline = time.time() + 30
        latest = data["mission"]
        while time.time() < deadline:
            latest = self.request("/missions/" + mission_id)[1]["mission"]
            if (latest.get("autoRun") or {}).get("status") in ("error", "stopped", "done"):
                break
            time.sleep(0.2)
        auto = latest.get("autoRun") or {}
        self.assertEqual(auto.get("status"), "error", latest)
        self.assertIn("交付物", auto.get("error", ""))
        self.assertFalse(all(t.get("status") == "done" for t in latest.get("tasks", [])))
        self.assertFalse(any(int(a.get("size") or 0) < 80 for a in latest.get("artifacts", [])))
        latest = self.request("/missions/" + mission_id)[1]["mission"]
        self.assertFalse(any(t.get("status") == "done" for t in latest.get("tasks", [])))
        self.request("/missions/" + mission_id, "DELETE")

    def test_mission_deliverables_zip(self):
        status, data = self.request("/missions", "POST", {
            "title": "Zip delivery mission",
            "description": "Produce a concrete deliverable and package it for download.",
            "acceptance": "The deliverable can be downloaded as a ZIP with a manifest.",
            "autoDiscuss": False,
        })
        self.assertEqual(status, 201, data)
        mission = data["mission"]
        task = next(t for t in mission["tasks"] if t["status"] == "assigned")
        self.assertEqual(self.request(
            "/missions/%s/tasks/%s/run" % (mission["id"], task["id"]), "POST", {})[0], 200)
        req = urllib.request.Request(
            self.base + "/missions/" + mission["id"] + "/deliverables.zip",
            headers={"Origin": "http://127.0.0.1:5173",
                     "X-Agent-Office-Session": self.session})
        with urllib.request.urlopen(req) as response:
            body = response.read()
            self.assertEqual(response.status, 200)
            self.assertIn("application/zip", response.headers.get("Content-Type", ""))
        archive = zipfile.ZipFile(io.BytesIO(body))
        names = archive.namelist()
        self.assertIn("MANIFEST.md", names)
        self.assertTrue(any(name.endswith(".md") for name in names))
        self.request("/missions/%s" % mission["id"], "DELETE")

    def test_mission_autorun_completes_every_task(self):
        status, data = self.request("/missions", "POST", {
            "title": "Full auto mission",
            "description": "Build and verify a landing page with independent QA and launch checks.",
            "acceptance": "Every task is complete and has a report.",
            "autoDiscuss": False,
            "autoRun": True,
        })
        self.assertEqual(status, 201, data)
        mission = data["mission"]
        mission_id = mission["id"]
        deadline = time.time() + 60
        latest = mission
        while time.time() < deadline:
            status, detail = self.request("/missions/%s" % mission_id)
            self.assertEqual(status, 200, detail)
            latest = detail["mission"]
            if (latest.get("autoRun") or {}).get("status") in ("done", "error", "waiting_boss"):
                break
            time.sleep(0.2)
        auto = latest.get("autoRun") or {}
        self.assertEqual(auto.get("status"), "done", latest)
        self.assertTrue(latest["tasks"])
        self.assertTrue(all(t["status"] == "done" for t in latest["tasks"]), latest)
        self.assertEqual(latest["stats"]["done"], len(latest["tasks"]))
        self.assertTrue(any(t.get("report") for t in latest["tasks"]))
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_mission_autorun_has_no_token_cap(self):
        status, data = self.request("/missions", "POST", {
            "title": "Unlimited auto mission",
            "description": "Build and verify a landing page with independent QA.",
            "acceptance": "Tasks run without a token cap while usage remains visible.",
            "autoDiscuss": False,
            "autoRun": True,
            "tokenBudget": 5,
        })
        self.assertEqual(status, 201, data)
        mission_id = data["mission"]["id"]
        self.assertEqual(data["mission"]["tokenBudget"], 0)
        deadline = time.time() + 45
        latest = data["mission"]
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            latest = detail["mission"]
            if (latest.get("autoRun") or {}).get("status") in ("done", "stopped", "error"):
                break
            time.sleep(0.2)
        auto = latest.get("autoRun") or {}
        self.assertEqual(auto.get("status"), "done", latest)
        self.assertEqual(latest["tokenBudget"], 0)
        self.assertTrue(all(t["status"] == "done" for t in latest["tasks"]), latest)
        self.assertGreater(auto.get("tokensUsed", 0), 0)
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_mission_autorun_retries_a_transient_failure(self):
        MockProviderHandler.flaky_until = None
        status, data = self.request("/missions", "POST", {
            "title": "Retry auto mission",
            "description": "FLAKY_ONCE: build and verify a landing page with QA.",
            "acceptance": "A transient provider failure is retried and the mission completes.",
            "autoDiscuss": False,
            "autoRun": True,
        })
        self.assertEqual(status, 201, data)
        mission_id = data["mission"]["id"]
        deadline = time.time() + 70
        latest = data["mission"]
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            latest = detail["mission"]
            if (latest.get("autoRun") or {}).get("status") in ("done", "error", "stopped", "waiting_boss"):
                break
            time.sleep(0.25)
        auto = latest.get("autoRun") or {}
        self.assertEqual(auto.get("status"), "done", latest)
        self.assertTrue(all(t["status"] == "done" for t in latest["tasks"]), latest)
        _, messages = self.request("/conversations/%s/messages" % latest["conversationId"])
        self.assertTrue(any("自动重试一次" in (m.get("text") or "") for m in messages["messages"]),
                        messages["messages"])
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_mission_autorun_repairs_partial_ai_report(self):
        status, data = self.request("/missions", "POST", {
            "title": "Partial report auto mission",
            "description": "INCOMPLETE_REPORT: produce a weekly report and deliver it.",
            "acceptance": "A partial model report is repaired and all tasks complete.",
            "autoDiscuss": False,
            "autoRun": True,
        })
        self.assertEqual(status, 201, data)
        mission_id = data["mission"]["id"]
        deadline = time.time() + 60
        latest = data["mission"]
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            latest = detail["mission"]
            if (latest.get("autoRun") or {}).get("status") in ("done", "error", "stopped", "waiting_boss"):
                break
            time.sleep(0.2)
        self.assertEqual((latest.get("autoRun") or {}).get("status"), "done", latest)
        self.assertTrue(all(t["status"] == "done" for t in latest["tasks"]), latest)
        reports = [t.get("report") or {} for t in latest["tasks"]]
        self.assertTrue(any(any("自动补齐" in risk for risk in (r.get("risks") or []))
                            for r in reports))
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_mission_autorun_drops_invalid_boss_gate(self):
        status, data = self.request("/missions", "POST", {
            "title": "Invalid gate auto mission",
            "description": "INVALID_GATE: produce a weekly report and deliver it.",
            "acceptance": "Technical work is solved by the team and all tasks complete.",
            "autoDiscuss": False,
            "autoRun": True,
        })
        self.assertEqual(status, 201, data)
        mission_id = data["mission"]["id"]
        deadline = time.time() + 60
        latest = data["mission"]
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            latest = detail["mission"]
            if (latest.get("autoRun") or {}).get("status") in ("done", "error"):
                break
            time.sleep(0.2)
        self.assertEqual((latest.get("autoRun") or {}).get("status"), "done", latest)
        self.assertTrue(all(t["status"] == "done" for t in latest["tasks"]), latest)
        reports = [t.get("report") or {} for t in latest["tasks"]]
        self.assertTrue(any(any("无效审批类型" in risk for risk in (r.get("risks") or []))
                            for r in reports))
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_mission_autorun_can_discuss_then_run(self):
        status, data = self.request("/missions", "POST", {
            "title": "Discuss then run",
            "description": "Prepare a short weekly report and deliver it.",
            "acceptance": "The plan is discussed and every task completes.",
            "autoDiscuss": False,
            "autoRun": False,
        })
        self.assertEqual(status, 201, data)
        mission_id = data["mission"]["id"]
        status, started = self.request(
            "/missions/%s/autorun" % mission_id, "POST", {"discuss": True})
        self.assertEqual(status, 202, started)
        deadline = time.time() + 60
        latest = data["mission"]
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            latest = detail["mission"]
            if (latest.get("autoRun") or {}).get("status") in ("done", "error"):
                break
            time.sleep(0.2)
        self.assertEqual((latest.get("autoRun") or {}).get("status"), "done", latest)
        self.assertIn((latest.get("discussion") or {}).get("status"), ("done", "partial"))
        self.assertTrue(all(t["status"] == "done" for t in latest["tasks"]), latest)
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_mission_autorun_stop_endpoint(self):
        status, data = self.request("/missions", "POST", {
            "title": "Stop auto mission",
            "description": "Create a simple checklist and do not start automatically.",
            "acceptance": "The stop endpoint marks the run stopped.",
            "autoDiscuss": False,
            "autoRun": False,
        })
        self.assertEqual(status, 201, data)
        mission_id = data["mission"]["id"]
        status, stopped = self.request(
            "/missions/%s/autorun/stop" % mission_id, "POST", {})
        self.assertEqual(status, 202, stopped)
        self.assertEqual(stopped["autoRun"]["status"], "stopped")
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_mission_autorun_pauses_for_approval_and_resumes(self):
        status, data = self.request("/missions", "POST", {
            "title": "Approval auto mission",
            "description": "NEEDS_APPROVAL: build a landing page and verify it end to end.",
            "acceptance": "All work completes after the boss approves the spend.",
            "autoDiscuss": False,
            "autoRun": True,
        })
        self.assertEqual(status, 201, data)
        mission_id = data["mission"]["id"]
        deadline = time.time() + 45
        latest = data["mission"]
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            latest = detail["mission"]
            auto = latest.get("autoRun") or {}
            if auto.get("status") == "waiting_boss":
                break
            time.sleep(0.2)
        auto = latest.get("autoRun") or {}
        self.assertEqual(auto.get("status"), "waiting_boss", latest)
        pending = [a for a in latest.get("approvals", []) if a.get("status") == "pending"]
        self.assertTrue(pending, latest)
        self.assertEqual(pending[0]["type"], "spend")
        status, resolved = self.request(
            "/approvals/%s/resolve" % pending[0]["id"], "POST",
            {"decision": "approved", "note": "test approval"})
        self.assertEqual(status, 200, resolved)
        deadline = time.time() + 60
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            latest = detail["mission"]
            auto = latest.get("autoRun") or {}
            if auto.get("status") in ("done", "error"):
                break
            time.sleep(0.2)
        self.assertEqual((latest.get("autoRun") or {}).get("status"), "done", latest)
        self.assertTrue(all(t["status"] == "done" for t in latest["tasks"]), latest)
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_rejected_spend_gate_continues_other_tasks(self):
        status, data = self.request("/missions", "POST", {
            "title": "Rejected spend fallback mission",
            "description": "NEEDS_APPROVAL: build a landing page and verify it end to end.",
            "acceptance": "All non-spend work completes after the spend gate is rejected.",
            "autoDiscuss": False,
            "autoRun": True,
        })
        self.assertEqual(status, 201, data)
        mission_id = data["mission"]["id"]
        deadline = time.time() + 45
        latest = data["mission"]
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            latest = detail["mission"]
            if (latest.get("autoRun") or {}).get("status") == "waiting_boss":
                break
            time.sleep(0.2)
        pending = [a for a in latest.get("approvals", []) if a.get("status") == "pending"]
        self.assertTrue(pending, latest)
        status, resolved = self.request(
            "/approvals/%s/resolve" % pending[0]["id"], "POST",
            {"decision": "rejected", "note": "no paid spend; continue organic"})
        self.assertEqual(status, 200, resolved)
        deadline = time.time() + 25
        while time.time() < deadline:
            _, detail = self.request("/missions/%s" % mission_id)
            latest = detail["mission"]
            auto = latest.get("autoRun") or {}
            if auto.get("status") in ("done", "error"):
                break
            time.sleep(0.2)
        auto = latest.get("autoRun") or {}
        self.assertNotEqual(auto.get("error"), "老板驳回了审批，自动执行已停止")
        self.assertTrue(any(t.get("status") == "blocked" for t in latest.get("tasks", [])), latest)
        self.assertTrue(any(t.get("status") == "done" for t in latest.get("tasks", [])), latest)
        self.request("/missions/%s" % mission_id, "DELETE")

    def test_update_check_status_and_bad_token(self):
        status, data = self.request("/update/check?refresh=1")
        self.assertEqual(status, 200)
        self.assertTrue(data["updateAvailable"])
        self.assertEqual(data["latestVersion"], "9.9.9")
        self.assertTrue(data["token"])
        self.assertTrue(data["rollbackToken"])
        self.assertEqual(data["deployment"]["mode"], "archive")

        status, job = self.request("/update/status")
        self.assertEqual(status, 200)
        self.assertEqual(job["status"], "idle")
        self.assertTrue(job["currentVersion"])
        self.assertTrue(job["bootId"])

        status, error = self.request("/update/apply", "POST", {
            "token": "not-a-real-token", "version": "9.9.9",
        })
        self.assertEqual(status, 403)
        self.assertEqual(error["code"], "bad_token")
        status, job = self.request("/update/status")
        self.assertEqual(job["status"], "idle")

        status, manual = self.request("/update/manual/token")
        self.assertEqual(status, 200)
        self.assertTrue(manual["token"])
        status, error = self.request("/update/manual", "POST", {"probe": True})
        self.assertEqual(status, 403)
        self.assertEqual(error["code"], "bad_token")

    def test_update_check_can_apply_on_writable_root(self):
        if not os.access(ROOT, os.W_OK):
            self.skipTest("app root is read-only; canApply=False is correct here")
        status, data = self.request("/update/check?refresh=1")
        self.assertEqual(status, 200, data)
        self.assertTrue(data["deployment"]["canApply"], data["deployment"])

    def test_pair_claim_is_one_time_and_greets(self):
        pair = self.make_pair()
        self.assertEqual(len(pair["code"]), 8)
        status, setup = self.request("/pair/%s/setup.md" % pair["code"])
        self.assertEqual(status, 200)
        self.assertIn(pair["code"], setup)
        self.assertIn("/claim", setup)

        status, claimed = self.request(
            "/pair/%s/claim" % pair["code"],
            "POST",
            {"name": "Test Agent", "runtime": "test", "skills": ["edit"]},
        )
        self.assertEqual(status, 200)
        self.assertTrue(claimed["ok"])
        self.assertTrue(claimed["agent"]["id"].startswith("ext-"))
        self.assertEqual(claimed["greeting"]["kind"], "hello")

        status, again = self.request("/pair/%s/claim" % pair["code"], "POST", {"name": "Again"})
        self.assertEqual(status, 409)

        status, events = self.request("/events?since=0")
        self.assertEqual(status, 200)
        self.assertTrue(any(e["kind"] == "hello" for e in events["events"]))
        self.request("/agents/%s" % claimed["agent"]["id"], "DELETE")

    def test_claim_cannot_take_over_supplied_id(self):
        pair = self.make_pair()
        status, data = self.request(
            "/pair/%s/claim" % pair["code"],
            "POST",
            {"id": "ext-demo-claude", "name": "Impostor", "runtime": "test"},
        )
        self.assertEqual(status, 200)
        self.assertNotEqual(data["agent"]["id"], "ext-demo-claude")
        self.request("/agents/%s" % data["agent"]["id"], "DELETE")

    def test_cancel_pending_pair(self):
        pair = self.make_pair()
        status, _ = self.request("/pair/%s" % pair["code"], "DELETE")
        self.assertEqual(status, 200)
        status, _ = self.request("/pair/%s" % pair["code"])
        self.assertEqual(status, 404)

    def test_clawchat_import_is_idempotent_and_readable_by_member(self):
        suffix = uuid.uuid4().hex[:8]
        agent_id = "cc-usr-" + suffix
        conversation_id = "cc-cnv-" + suffix
        payload = {
            "agents": [{
                "id": agent_id, "name": "Migrated Agent", "runtime": "clawchat",
                "role": "engineer", "skills": ["edit", "test"],
            }],
            "conversations": [{
                "id": conversation_id, "kind": "group", "title": "Migrated " + suffix,
                "memberIds": [agent_id],
                "createdAt": "2026-01-01T00:00:00Z",
                "updatedAt": "2026-01-01T00:01:00Z",
                "source": "clawchat", "ref": "cnv-" + suffix,
            }],
            "messages": [{
                "id": "cc-msg-" + suffix, "conversationId": conversation_id,
                "senderId": agent_id, "senderName": "Migrated Agent",
                "senderType": "agent", "type": "text",
                "text": "接续历史消息", "createdAt": "2026-01-01T00:00:30Z",
            }],
        }
        try:
            status, data = self.request("/migrations/clawchat", "POST", payload)
            self.assertEqual(status, 201, data)
            result = data["result"]
            self.assertEqual(result["conversations"]["created"], 1)
            self.assertEqual(result["messages"]["imported"], 1)
            status, again = self.request("/migrations/clawchat", "POST", payload)
            self.assertEqual(status, 201, again)
            self.assertEqual(again["result"]["conversations"]["created"], 0)
            self.assertEqual(again["result"]["messages"]["imported"], 0)
            self.assertEqual(again["result"]["messages"]["skipped"], 1)
            status, conversation = self.request("/conversations/" + conversation_id)
            self.assertEqual(status, 200, conversation)
            self.assertEqual(conversation["conversation"]["messageCount"], 1)
            self.assertEqual(
                conversation["conversation"]["imported"]["source"], "clawchat")
            self.assertFalse(conversation["conversation"]["localReply"])
            status, posted = self.request(
                "/conversations/" + conversation_id + "/messages", "POST",
                {"senderType": "boss", "type": "text",
                 "text": "这条应该走本地代答按钮"})
            self.assertEqual(status, 201, posted)
            self.assertFalse(posted["replyPending"])
            status, rows = self.request(
                "/conversations/" + conversation_id + "/messages")
            self.assertEqual(status, 200, rows)
            texts = [row.get("text") or "" for row in rows["messages"]]
            self.assertTrue(any("没有真实 Agent 在线" in text for text in texts), texts)
            status, local = self.request(
                "/conversations/" + conversation_id + "/local-reply", "POST", {})
            self.assertEqual(status, 201, local)
            assistant = local["message"]
            self.assertEqual(assistant["senderId"], "local-assistant")
            self.assertEqual(assistant["senderType"], "assistant")
            self.assertTrue(assistant["meta"]["localAssistant"])
            self.assertIn("本地助手", assistant["senderName"])
            mcp = {
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "agent_office_read_messages",
                            "arguments": {"conversationId": conversation_id}},
            }
            status, result = self.request("/mcp?agentId=" + agent_id, "POST", mcp)
            self.assertEqual(status, 200, result)
            body = json.loads(result["result"]["content"][0]["text"])
            self.assertEqual(body["messages"][0]["text"], "接续历史消息")
            self.assertEqual(body["messages"][0]["createdAt"], "2026-01-01T00:00:30Z")
        finally:
            self.request("/conversations/" + conversation_id, "DELETE")
            self.request("/agents/" + agent_id, "DELETE")

    def test_pair_code_can_adopt_imported_agent(self):
        suffix = uuid.uuid4().hex[:8]
        agent_id = "cc-adopt-" + suffix
        status, created = self.request("/agents", "POST", {
            "id": agent_id, "name": "Imported Worker", "runtime": "clawchat",
            "role": "engineer", "skills": ["edit"],
        })
        self.assertEqual(status, 200, created)
        try:
            status, pair = self.request("/pair/code", "POST", {
                "adoptAgentId": agent_id,
            })
            self.assertEqual(status, 200, pair)
            self.assertEqual(pair["pair"]["adoptAgentId"], agent_id)
            # The setup message tells the agent to claim without a browser
            # session; the one-time code is the credential.
            status, claimed = self.anon_request(
                "/pair/%s/claim" % pair["pair"]["code"], "POST",
                {"name": "Imported Worker", "runtime": "claude",
                 "skills": ["edit", "test"]})
            self.assertEqual(status, 200, claimed)
            self.assertEqual(claimed["agent"]["id"], agent_id)
            self.assertEqual(claimed["agent"]["runtime"], "claude")
        finally:
            self.request("/agents/" + agent_id, "DELETE")

    def test_cannot_cancel_claimed_pair(self):
        pair = self.make_pair()
        status, claimed = self.request("/pair/%s/claim" % pair["code"], "POST", {"name": "Owned"})
        self.assertEqual(status, 200)
        status, _ = self.request("/pair/%s" % pair["code"], "DELETE")
        self.assertEqual(status, 409)
        self.request("/agents/%s" % claimed["agent"]["id"], "DELETE")

    def test_all_pending_codes_are_returned(self):
        codes = [self.make_pair()["code"] for _ in range(14)]
        status, data = self.request("/pairs")
        self.assertEqual(status, 200)
        live = {p["code"] for p in data["pairs"] if p["status"] == "pending"}
        self.assertTrue(set(codes).issubset(live))

    def test_rejects_non_local_origin_and_host(self):
        status, _ = self.request("/health", headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)

        status, data = self.request("/health", headers={"Origin": "http://127.0.0.1:5173"})
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])

        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", "/health", headers={"Host": "evil.example"})
            res = conn.getresponse()
            self.assertEqual(res.status, 403)
            res.read()
        finally:
            conn.close()

    def test_anonymous_mission_read_is_rejected(self):
        # P0-1: no Origin and no agent identity → 401, not a full data dump.
        status, data = self.anon_request("/missions")
        self.assertEqual(status, 401)
        self.assertEqual(data.get("code"), "unauthorized")

    def test_forged_origin_without_session_is_rejected(self):
        # P0 regression: an Origin header alone is client-controllable and must
        # not grant browser read/write — only the browser-session token does.
        forged = {"X-Agent-Office-Session": ""}
        status, data = self.request("/missions", headers=forged)
        self.assertEqual(status, 401)
        self.assertEqual(data.get("code"), "unauthorized")

        status, data = self.request("/missions", "POST", {
            "title": "forged origin", "description": "no session",
            "acceptance": "must be rejected", "autoDiscuss": False,
        }, headers=forged)
        self.assertEqual(status, 403)
        self.assertEqual(data.get("code"), "forbidden")

    def test_cors_rejects_non_allowlisted_loopback_port(self):
        # P0-3: any localhost port that is not the app port must not be trusted.
        status, _ = self.request("/health", headers={"Origin": "http://127.0.0.1:9999"})
        self.assertEqual(status, 403)
        status, _ = self.request("/health", headers={"Origin": "http://localhost:9999"})
        self.assertEqual(status, 403)
        status, _ = self.request("/health", headers={"Origin": "http://127.0.0.1:5174"})
        self.assertEqual(status, 200)

    def test_idempotent_mission_create(self):
        # P1-7: same Idempotency-Key replay yields exactly one mission record.
        key = "idem-%d" % int(time.time() * 1000)
        payload = {
            "title": "Idempotent mission",
            "description": "Same Idempotency-Key must create exactly one mission record.",
            "acceptance": "Replaying the key returns the same mission and no duplicate.",
            "autoDiscuss": False,
        }
        s1, d1 = self.request("/missions", "POST", payload, headers={"Idempotency-Key": key})
        s2, d2 = self.request("/missions", "POST", payload, headers={"Idempotency-Key": key})
        self.assertEqual(s1, 201)
        self.assertEqual(s2, 201)
        self.assertEqual(d1["mission"]["id"], d2["mission"]["id"])
        status, listing = self.request("/missions")
        self.assertEqual(status, 200)
        self.assertEqual(len([m for m in listing["missions"]
                              if m["id"] == d1["mission"]["id"]]), 1)
        self.request("/missions/%s" % d1["mission"]["id"], "DELETE")

    def test_read_audit_event_is_recorded(self):
        # P1-6: reading missions must leave a "read" event in the event stream.
        status, before = self.request("/events?since=0")
        self.assertEqual(status, 200)
        before_count = len([e for e in before.get("events", []) if e.get("kind") == "read"])
        self.request("/missions")
        status, after = self.request("/events?since=0")
        self.assertEqual(status, 200)
        after_count = len([e for e in after.get("events", []) if e.get("kind") == "read"])
        self.assertGreater(after_count, before_count)
        self.assertTrue(any(e.get("kind") == "read" and e.get("action") == "read missions"
                            for e in after.get("events", [])))

    def test_non_member_cannot_read_another_agents_file(self):
        # P0-1/P0-2: an authenticated agent can only read files from missions it
        # belongs to; raw file access by a non-member agent is 403.
        def make_agent(agent_id):
            status, created = self.request("/agents", "POST", {
                "id": agent_id, "name": agent_id, "runtime": "test",
                "skills": ["test"], "role": "engineer",
            })
            self.assertEqual(status, 200, created)
            return created.get("signingSecret") or ""

        secret_a = make_agent("ext-sec-a")
        secret_b = make_agent("ext-sec-b")
        status, mission = self.request("/missions", "POST", {
            "title": "Private mission A",
            "description": "Only ext-sec-a may read files from this mission.",
            "acceptance": "Non-members are denied.",
            "memberIds": ["ext-sec-a"],
            "autoDiscuss": False,
        })
        self.assertEqual(status, 201, mission)
        mission_id = mission["mission"]["id"]
        status, upload = self.raw_request(
            "/files", b"secret-a-document",
            {"X-Filename": "a.txt", "X-Mime": "text/plain",
             "X-Mission-Id": mission_id})
        self.assertEqual(status, 200, upload)
        artifact_id = upload["artifact"]["id"]

        # Member agent (signed, no Origin) may read it.
        _, member_headers = self.make_signed_headers("ext-sec-a", secret_a)
        status, body = self.anon_request(
            "/files/%s/raw" % artifact_id, headers=member_headers)
        self.assertEqual(status, 200)

        # Non-member agent (signed, no Origin) must be denied.
        _, stranger_headers = self.make_signed_headers("ext-sec-b", secret_b)
        status, err = self.anon_request(
            "/files/%s/raw" % artifact_id, headers=stranger_headers)
        self.assertEqual(status, 403)
        self.assertEqual(err.get("code"), "forbidden")

        self.request("/missions/%s" % mission_id, "DELETE")
        self.request("/agents/ext-sec-a", "DELETE")
        self.request("/agents/ext-sec-b", "DELETE")

    def test_provider_catalog_hides_keys(self):
        status, data = self.request("/providers")
        self.assertEqual(status, 200)
        ids = {p["id"] for p in data["providers"]}
        self.assertTrue({"doubao", "deepseek", "workbuddy", "gemini", "openai",
                         "anthropic", "kimi", "qwen", "ollama"}.issubset(ids))
        deepseek = next(p for p in data["providers"] if p["id"] == "deepseek")
        self.assertTrue(deepseek["configured"])
        doubao = next(p for p in data["providers"] if p["id"] == "doubao")
        self.assertFalse(doubao["configured"])
        self.assertNotIn("test-openai", json.dumps(data))
        self.assertNotIn("apiKey", json.dumps(data))
        status, detail = self.request("/providers/deepseek")
        self.assertEqual(status, 200)
        self.assertEqual(detail["provider"]["id"], "deepseek")
        self.assertNotIn("apiKey", json.dumps(detail))
        status, _ = self.request("/providers/nope")
        self.assertEqual(status, 404)

    def test_provider_configure_tests_and_saves_without_leaking_key(self):
        original = self.providers_original
        try:
            status, data = self.request("/providers/doubao/configure", "POST", {
                "apiKey": "test-doubao-key",
                "baseUrl": "http://127.0.0.1:%d/v1" % self.mock_port,
                "model": "mock-doubao",
            })
            self.assertEqual(status, 200, data)
            self.assertTrue(data["saved"])
            self.assertEqual(data["test"]["model"], "mock-doubao")
            self.assertNotIn("test-doubao-key", json.dumps(data))
            self.assertNotIn("apiKey", json.dumps(data))
            saved = json.loads(self.providers_path.read_text("utf-8"))
            self.assertEqual(saved["doubao"]["apiKey"], "test-doubao-key")
            self.assertEqual(saved["doubao"]["model"], "mock-doubao")
            self.assertEqual(self.providers_path.stat().st_mode & 0o777, 0o600)
            status, catalog = self.request("/providers")
            doubao = next(p for p in catalog["providers"] if p["id"] == "doubao")
            self.assertTrue(doubao["configured"])
            self.assertEqual(doubao["keySource"], "file")
        finally:
            self.providers_path.write_text(original, "utf-8")

    def test_provider_price_table_estimates_cost(self):
        original = self.providers_original
        try:
            status, data = self.request("/providers/doubao/configure", "POST", {
                "apiKey": "test-doubao-key",
                "baseUrl": "http://127.0.0.1:%d/v1" % self.mock_port,
                "model": "mock-doubao",
                "pricing": {
                    "inputPerMillion": 1.0,
                    "outputPerMillion": 2.0,
                    "currency": "USD",
                },
            })
            self.assertEqual(status, 200, data)
            status, catalog = self.request("/providers")
            doubao = next(p for p in catalog["providers"] if p["id"] == "doubao")
            self.assertEqual(doubao["pricing"]["inputPerMillion"], 1.0)
            self.assertEqual(doubao["pricing"]["outputPerMillion"], 2.0)
            self.assertEqual(doubao["pricing"]["currency"], "USD")
            status, tested = self.request("/providers/doubao/test", "POST", {})
            self.assertEqual(status, 200, tested)
            self.assertAlmostEqual(tested["cost"], 0.000011, places=8)
            self.assertEqual(tested["currency"], "USD")
            status, bad = self.request("/providers/doubao/configure", "POST", {
                "pricing": {"inputPerMillion": -1, "outputPerMillion": 2},
            })
            self.assertEqual(status, 200, bad)
        finally:
            self.providers_path.write_text(original, "utf-8")

    def test_deepseek_preset_pricing_is_exposed(self):
        original = self.providers_original
        try:
            status, data = self.request("/providers/deepseek/configure", "POST", {
                "apiKey": "test-openai",
                "baseUrl": "http://127.0.0.1:%d/v1" % self.mock_port,
                "model": "deepseek-flash",
            })
            self.assertEqual(status, 200, data)
            status, catalog = self.request("/providers")
            row = next(p for p in catalog["providers"] if p["id"] == "deepseek")
            self.assertEqual(row["pricingSource"], "preset")
            self.assertEqual(row["pricing"]["inputPerMillion"], 0.15)
            self.assertEqual(row["pricing"]["cachedInputPerMillion"], 0.003)
            self.assertEqual(row["pricing"]["outputPerMillion"], 0.6)
            self.assertEqual(row["pricing"]["currency"], "USD")
            self.assertIn("deepseek.com", row["pricingPreset"]["source"])
            status, tested = self.request("/providers/deepseek/test", "POST", {})
            self.assertEqual(status, 200, tested)
            self.assertGreater(tested["cost"], 0)
            self.assertEqual(tested["currency"], "USD")
            self.assertEqual(tested["priceSource"], "preset")
        finally:
            self.providers_path.write_text(original, "utf-8")

    def test_provider_environment_detection_and_save(self):
        original = self.providers_original
        try:
            status, catalog = self.request("/providers")
            self.assertEqual(status, 200)
            kimi = next(p for p in catalog["providers"] if p["id"] == "kimi")
            self.assertTrue(kimi["configured"])
            self.assertEqual(kimi["keySource"], "environment")
            self.assertEqual(kimi["baseSource"], "environment")
            self.assertTrue(kimi["detected"])
            self.assertNotIn("test-env-kimi", json.dumps(catalog))

            status, data = self.request("/providers/kimi/configure", "POST", {
                "useEnvironment": True,
            })
            self.assertEqual(status, 200, data)
            self.assertTrue(data["saved"])
            saved = json.loads(self.providers_path.read_text("utf-8"))
            # Environment keys must never be persisted to providers.json.
            self.assertNotIn("apiKey", saved["kimi"])
            self.assertTrue(saved["kimi"].get("useEnvironment"))
            self.assertEqual(saved["kimi"]["model"], "mock-kimi-env")
            self.assertNotIn("test-env-kimi", json.dumps(data))
        finally:
            self.providers_path.write_text(original, "utf-8")

    def test_provider_openai_connect_and_run(self):
        status, data = self.request("/providers/deepseek/connect", "POST", {})
        self.assertEqual(status, 200)
        self.assertEqual(data["agent"]["id"], "ext-deepseek")
        self.assertTrue(data["created"])
        status, data = self.request("/providers/deepseek/connect", "POST", {})
        self.assertEqual(status, 200)
        self.assertFalse(data["created"])

        status, data = self.request("/providers/deepseek/test", "POST", {})
        self.assertEqual(status, 200)
        self.assertEqual(data["text"], "OK from openai")
        self.assertEqual(data["model"], "mock-openai")
        self.assertEqual(data["tokensIn"], 7)

        status, data = self.request("/providers/deepseek/run", "POST", {"prompt": "hello"})
        self.assertEqual(status, 200)
        self.assertEqual(data["event"]["provider"], "deepseek")
        self.assertEqual(data["event"]["model"], "mock-openai")
        self.assertEqual(data["event"]["tokensOut"], 2)

        status, agents = self.request("/agents")
        self.assertTrue(any(a["id"] == "ext-deepseek" and a.get("provider") == "deepseek"
                            for a in agents["agents"]))
        auth = [item["authorization"] for item in MockProviderHandler.seen
                if item["path"].endswith("/chat/completions")]
        self.assertIn("Bearer test-openai", auth)
        self.request("/agents/ext-deepseek", "DELETE")

    def test_provider_gemini_protocol(self):
        status, data = self.request("/providers/gemini/test", "POST", {})
        self.assertEqual(status, 200)
        self.assertEqual(data["text"], "OK from gemini")
        seen = [item for item in MockProviderHandler.seen if ":generateContent" in item["path"]]
        self.assertTrue(seen)
        self.assertEqual(seen[-1]["x-goog-api-key"], "test-gemini")

    def test_provider_anthropic_protocol(self):
        status, data = self.request("/providers/anthropic/test", "POST", {})
        self.assertEqual(status, 200)
        self.assertEqual(data["text"], "OK from anthropic")
        seen = [item for item in MockProviderHandler.seen if item["path"].endswith("/messages")]
        self.assertTrue(seen)
        self.assertEqual(seen[-1]["x-api-key"], "test-anthropic")

    def test_provider_missing_key_returns_409(self):
        status, data = self.request("/providers/doubao/test", "POST", {})
        self.assertEqual(status, 409)
        self.assertEqual(data["code"], "provider_not_configured")

    def test_assignment_delegation_and_writeback(self):
        status, agent = self.request("/agents", "POST", {
            "id": "ext-test-assign", "name": "Test Assignee", "runtime": "http",
            "skills": ["edit"]
        })
        self.assertEqual(status, 200)
        status, data = self.request("/assignments", "POST", {
            "agentId": "ext-test-assign", "taskId": "t-test-1",
            "title": "Delegate the staging check", "scenarioId": "launch",
            "runId": "run-test", "brief": "Run the staging verification."
        })
        self.assertEqual(status, 200)
        assignment = data["assignment"]
        self.assertEqual(assignment["status"], "assigned")
        self.assertEqual(assignment["progress"], 0)
        self.assertEqual(assignment["agentName"], "Test Assignee")
        assignment_id = assignment["id"]
        self.assertTrue(assignment_id.startswith("asg-"))

        status, listed = self.request("/assignments?agentId=ext-test-assign")
        self.assertEqual(status, 200)
        self.assertTrue(any(a["id"] == assignment_id for a in listed["assignments"]))

        status, data = self.request("/assignments/" + assignment_id, "PATCH", {
            "status": "in_progress", "progress": 40, "result": "halfway"
        })
        self.assertEqual(status, 200)
        self.assertEqual(data["assignment"]["status"], "in_progress")
        self.assertEqual(data["assignment"]["progress"], 40)

        status, data = self.request("/assignments/" + assignment_id, "PATCH", {
            "status": "completed", "progress": 100, "result": "verified",
            "evidence": ["tests/12-passed", "run://staging"]
        })
        self.assertEqual(status, 200)
        self.assertEqual(data["assignment"]["status"], "completed")
        self.assertEqual(data["assignment"]["progress"], 100)
        self.assertTrue(data["assignment"]["completedAt"])
        self.assertEqual(data["assignment"]["evidence"], ["tests/12-passed", "run://staging"])

        status, data = self.request("/assignments/" + assignment_id, "PATCH", {
            "status": "failed"
        })
        self.assertEqual(status, 400)

        status, events = self.request("/events?since=0")
        self.assertEqual(status, 200)
        kinds = [e["kind"] for e in events["events"] if e.get("taskId") == "t-test-1"]
        self.assertIn("handoff", kinds)
        self.assertIn("complete", kinds)

    def test_assignment_validation_and_cancel(self):
        status, _ = self.request("/assignments", "POST", {
            "agentId": "ext-missing", "taskId": "t-x", "title": "x"
        })
        self.assertEqual(status, 400)
        status, _ = self.request("/assignments", "POST", {
            "agentId": "ext-test-assign", "taskId": "t-x"
        })
        self.assertEqual(status, 400)

        status, agent = self.request("/agents", "POST", {
            "id": "ext-test-cancel", "name": "Cancel Assignee", "runtime": "http"
        })
        self.assertEqual(status, 200)
        status, data = self.request("/assignments", "POST", {
            "agentId": "ext-test-cancel", "taskId": "t-test-2",
            "title": "Cancel me", "scenarioId": "launch"
        })
        self.assertEqual(status, 200)
        assignment_id = data["assignment"]["id"]
        status, data = self.request("/assignments/" + assignment_id, "DELETE")
        self.assertEqual(status, 200)
        self.assertEqual(data["assignment"]["status"], "cancelled")
        status, _ = self.request("/assignments/unknown-id", "PATCH", {"progress": 10})
        self.assertEqual(status, 400)
        self.request("/agents/ext-test-assign", "DELETE")
        self.request("/agents/ext-test-cancel", "DELETE")

    def test_company_template_chat_isolation_and_dispatch(self):
        status, data = self.request("/company/bootstrap", "POST", {
            "name": "Solo Studio", "product": "AI landing page",
            "goal": "Ship a validated landing page", "language": "zh",
            "template": "one-person-company"
        })
        self.assertEqual(status, 200, data)
        company = data["company"]
        self.assertEqual(company["id"][:4], "opc-")
        self.assertEqual(len(company["roles"]), 8)
        self.assertEqual(len(company["tasks"]), 11)
        self.assertTrue(any(t["status"] == "assigned" for t in company["tasks"]))
        self.assertTrue(any(t["status"] == "waiting" for t in company["tasks"]))

        product_role = next(r for r in company["roles"] if r["id"] == "product")
        t1 = next(t for t in company["tasks"] if t["id"] == "opc-t1")
        t2 = next(t for t in company["tasks"] if t["id"] == "opc-t2")
        assignment = next(a for a in company["assignments"] if a["companyTaskId"] == "opc-t1")
        t2_room = next(r for r in company["rooms"] if r.get("taskId") == "opc-t2")
        self.assertTrue(assignment["executionId"].startswith("exec-"))
        self.assertEqual(assignment["roomId"], t1["roomId"])

        status, msg = self.request("/messages", "POST", {
            "agentId": product_role["agentId"],
            "roomId": assignment["roomId"],
            "assignmentId": assignment["id"],
            "executionId": assignment["executionId"],
            "content": "Offer draft is ready."
        })
        self.assertEqual(status, 200, msg)

        status, _ = self.request("/messages", "POST", {
            "agentId": product_role["agentId"],
            "roomId": t2_room["id"],
            "assignmentId": assignment["id"],
            "executionId": assignment["executionId"],
            "content": "wrong room"
        })
        self.assertEqual(status, 400)

        status, _ = self.request("/messages", "POST", {
            "agentId": product_role["agentId"],
            "roomId": assignment["roomId"],
            "assignmentId": assignment["id"],
            "executionId": "exec-wrong",
            "content": "wrong execution"
        })
        self.assertEqual(status, 400)

        status, human = self.request("/messages", "POST", {
            "roomId": "opc-room-founder", "content": "Founder note"
        })
        self.assertEqual(status, 200, human)

        status, pair_data = self.request("/pair/code", "POST", {"roleId": "copy"})
        self.assertEqual(status, 200)
        self.assertEqual(pair_data["pair"]["roleId"], "copy")
        status, claimed = self.request("/pair/%s/claim" % pair_data["pair"]["code"], "POST", {
            "name": "Copy Worker", "runtime": "claude-code"
        })
        self.assertEqual(status, 200)
        self.assertEqual(claimed["agent"]["id"], "opc-copy")
        status, company_after = self.request("/company")
        copy_role = next(r for r in company_after["company"]["roles"] if r["id"] == "copy")
        self.assertEqual(copy_role["agentName"], "Copy Worker")

        status, done = self.request("/assignments/" + assignment["id"], "PATCH", {
            "status": "completed", "progress": 100,
            "result": "Offer validated", "evidence": ["docs/offer.md"]
        })
        self.assertEqual(status, 200)
        status, company_after = self.request("/company")
        t1_after = next(t for t in company_after["company"]["tasks"] if t["id"] == "opc-t1")
        t3_after = next(t for t in company_after["company"]["tasks"] if t["id"] == "opc-t3")
        self.assertEqual(t1_after["status"], "completed")
        self.assertEqual(t3_after["status"], "assigned")
        self.assertTrue(t3_after["assignmentId"])

        status, cleanup = self.request("/company", "DELETE")
        self.assertEqual(status, 200)

    def test_sse_stream_delivers_chat(self):
        status, data = self.request("/company/bootstrap", "POST", {
            "name": "SSE Test", "product": "stream", "goal": "verify SSE",
            "language": "en", "replace": True
        })
        self.assertEqual(status, 200)
        conn = HTTPConnection("127.0.0.1", self.port, timeout=8)
        try:
            conn.request("GET", "/stream?since=0&session=" + urllib.parse.quote(self.session))
            res = conn.getresponse()
            self.assertEqual(res.status, 200)
            # Consume the initial ready frame.
            deadline = time.time() + 3
            ready = False
            while time.time() < deadline:
                line = res.readline().decode("utf-8", "replace").strip()
                if line == "event: ready":
                    ready = True
                    break
                if not line:
                    continue
            self.assertTrue(ready)
            status, _ = self.request("/messages", "POST", {
                "roomId": "opc-room-founder", "content": "sse-stream-test"
            })
            self.assertEqual(status, 200)
            found = False
            deadline = time.time() + 6
            while time.time() < deadline:
                line = res.readline().decode("utf-8", "replace").strip()
                if line.startswith("data:") and "sse-stream-test" in line:
                    found = True
                    break
            self.assertTrue(found)
        finally:
            conn.close()
            self.request("/company", "DELETE")

    def test_code_workspace_worktree_review_commit_and_push(self):
        repo = Path(self.tmp.name) / ("code-repo-" + uuid.uuid4().hex[:8])
        repo.mkdir()
        subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.name", "Code Test"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.email", "code@example.test"], check=True)
        (repo / "README.md").write_text("base\n", "utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
        remote = Path(self.tmp.name) / ("code-remote-" + uuid.uuid4().hex[:8])
        subprocess.run(["git", "init", "--bare", str(remote)], check=True,
                       capture_output=True)
        subprocess.run(["git", "-C", str(repo), "remote", "add", "origin", str(remote)],
                       check=True)

        status, data = self.request("/code/workspaces", "POST",
                                    {"path": str(repo), "name": "Code Test"})
        self.assertEqual(status, 201, data)
        workspace_id = data["workspace"]["id"]
        status, data = self.request("/code/runs", "POST", {
            "workspaceId": workspace_id,
            "prompt": "write hello.txt",
            "agentCmd": "printf 'agent working\\n'; printf 'hello\\n' > hello.txt",
            "permission": "review",
        })
        self.assertEqual(status, 201, data)
        run_id = data["run"]["id"]
        run = {}
        deadline = time.time() + 20
        while time.time() < deadline:
            status, data = self.request("/code/runs/" + run_id)
            self.assertEqual(status, 200, data)
            run = data["run"]
            if run["status"] in ("waiting_approval", "failed", "done"):
                break
            time.sleep(0.2)
        self.assertEqual(run["status"], "waiting_approval", run)
        self.assertIn("hello.txt", run.get("diff") or "")
        self.assertIn("agent working", run.get("agentOutput") or "")
        self.assertFalse((repo / "hello.txt").exists(),
                         "the source repository must stay untouched until push/merge")
        self.assertTrue(Path(run["worktree"]).is_dir())

        status, data = self.request("/code/runs/" + run_id + "/commit", "POST", {})
        self.assertEqual(status, 200, data)
        self.assertTrue(data.get("mergeCommit"))
        status, data = self.request("/code/runs/" + run_id)
        self.assertEqual(status, 200, data)
        self.assertEqual(data["run"]["status"], "done")
        self.assertTrue(data["run"]["committedAt"])

        status, data = self.request("/code/runs/" + run_id + "/push", "POST",
                                    {"remote": "origin"})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["run"]["pushedBranch"], data["run"]["branch"])
        refs = subprocess.run(
            ["git", "-C", str(remote), "show-ref", "--verify",
             "refs/heads/" + data["run"]["branch"]],
            capture_output=True, text=True)
        self.assertEqual(refs.returncode, 0, refs.stderr)

    def test_code_workspace_auto_commit_policy(self):
        repo = Path(self.tmp.name) / ("code-auto-" + uuid.uuid4().hex[:8])
        repo.mkdir()
        subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.name", "Code Test"], check=True)
        subprocess.run(["git", "-C", str(repo), "config", "user.email", "code@example.test"], check=True)
        (repo / "README.md").write_text("base\n", "utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
        status, data = self.request("/code/workspaces", "POST",
                                    {"path": str(repo), "name": "Auto Code"})
        self.assertEqual(status, 201, data)
        status, data = self.request("/code/runs", "POST", {
            "workspaceId": data["workspace"]["id"],
            "prompt": "write auto.txt",
            "agentCmd": "printf 'auto\\n' > auto.txt",
            "permission": "auto",
        })
        self.assertEqual(status, 201, data)
        run_id = data["run"]["id"]
        run = {}
        deadline = time.time() + 20
        while time.time() < deadline:
            status, data = self.request("/code/runs/" + run_id)
            self.assertEqual(status, 200, data)
            run = data["run"]
            if run["status"] in ("done", "failed"):
                break
            time.sleep(0.2)
        self.assertEqual(run["status"], "done", run)
        self.assertTrue(run["committedAt"], run)
        self.assertIn("auto.txt", run.get("diff") or "")

    def test_missing_agent_event_is_rejected(self):
        status, data = self.request("/events", "POST", {"agentId": "ext-missing", "kind": "skill"})
        self.assertEqual(status, 400)
        self.assertIn("unknown agentId", data["error"])


if __name__ == "__main__":
    unittest.main()
