#!/usr/bin/env python3
"""External agent management routes + Needs You source (T96-3)."""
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
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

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


def wait_for_port_closed(port, timeout=4.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                pass
        except OSError:
            return True
        time.sleep(0.05)
    return False


class FakeExternalStore:
    def __init__(self, rows=None, error=None):
        self.rows = list(rows or [])
        self.error = error
        self.calls = 0

    def pending_results(self):
        self.calls += 1
        if self.error is not None:
            raise self.error
        return list(self.rows)


class FakeAgentChat:
    def __init__(self, items=None):
        self.items = list(items or [])

    def pending_permission_items(self):
        return list(self.items)


class ExplodingText:
    def __str__(self):
        raise RuntimeError("cannot stringify")


class NeedsYouExternalAgentsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-ny-external-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def test_collects_completed_and_failed_pending_results(self):
        long_output = "HEAD-" + ("输出" * 220) + "-TAIL"
        expected_detail = long_output.strip()[-300:]
        rows = [
            {
                "id": "ext-task-aaaa",
                "agentId": "ext-agt-1111",
                "title": "写一首秋天的诗",
                "status": "completed",
                "completedAt": "2026-12-22T10:05:00Z",
                "acknowledgedAt": "",
                "result": {"ok": True, "output": long_output + "\n"},
            },
            {
                "id": "ext-task-bbbb",
                "agentId": "ext-agt-2222",
                "title": "长" * 200,
                "status": "failed",
                "completedAt": "2026-12-22T10:06:00Z",
                "acknowledgedAt": "",
                "result": {"ok": False, "output": "命令失败\n"},
            },
        ]
        store = FakeExternalStore(rows)
        collector = needs_you.NeedsYouCollector(
            self.state, external_agents=store)
        result = collector.collect()

        self.assertEqual(store.calls, 1)
        self.assertTrue(result["ok"])
        self.assertEqual(result["counts"]["total"], 2)
        self.assertEqual(result["counts"]["byKind"], {"external_result": 2})
        items = {row["id"]: row for row in result["items"]}
        self.assertEqual(
            set(items),
            {"external_result:ext-task-aaaa",
             "external_result:ext-task-bbbb"})
        for row in items.values():
            self.assertTrue(ITEM_KEYS.issubset(row.keys()))

        done = items["external_result:ext-task-aaaa"]
        self.assertEqual(done["kind"], "external_result")
        self.assertEqual(done["source"], "external_agents")
        self.assertEqual(done["workspaceId"], "")
        self.assertEqual(done["title"], "外部 Agent 完成：写一首秋天的诗")
        self.assertEqual(len(done["detail"]), 300)
        self.assertEqual(done["detail"], expected_detail)
        self.assertTrue(done["detail"].endswith("-TAIL"))
        self.assertEqual(done["createdAt"], "2026-12-22T10:05:00Z")
        self.assertEqual(done["actions"], [{"id": "view", "label": "查看结果"}])
        self.assertEqual(done["risk"], "low")
        self.assertEqual(done["deepLink"], {
            "view": "external",
            "agentId": "ext-agt-1111",
            "taskId": "ext-task-aaaa",
        })

        failed = items["external_result:ext-task-bbbb"]
        self.assertEqual(failed["title"][:len("外部 Agent 失败：")],
                         "外部 Agent 失败：")
        self.assertEqual(len(failed["title"]), 120)
        self.assertEqual(failed["detail"], "命令失败")
        self.assertEqual(failed["createdAt"], "2026-12-22T10:06:00Z")
        self.assertEqual(failed["deepLink"], {
            "view": "external",
            "agentId": "ext-agt-2222",
            "taskId": "ext-task-bbbb",
        })

    def test_store_failure_and_malformed_rows_are_isolated(self):
        chat = FakeAgentChat([{
            "sessionId": "ags-aaaa1111",
            "requestId": "req-1",
            "workspaceId": "ws-1",
            "toolName": "Bash",
            "description": "执行命令",
            "risk": "high",
            "createdAt": "2026-12-22T10:00:00Z",
        }])
        failing = FakeExternalStore(error=RuntimeError("store down"))
        result = needs_you.NeedsYouCollector(
            self.state, agent_chat_module=chat,
            external_agents=failing).collect()
        self.assertEqual([row["id"] for row in result["items"]],
                         ["permission:ags-aaaa1111:req-1"])
        self.assertEqual(result["counts"]["byKind"], {"permission": 1})

        malformed = FakeExternalStore([
            None,
            {
                "id": "ext-task-bad",
                "agentId": "ext-agt-1",
                "title": ExplodingText(),
                "status": "completed",
                "completedAt": "2026-12-22T10:00:00Z",
                "result": {"ok": True, "output": "x"},
            },
            {
                "id": "ext-task-good",
                "agentId": "ext-agt-1",
                "title": "正常任务",
                "status": "completed",
                "completedAt": "2026-12-22T10:01:00Z",
                "result": {"ok": True, "output": "ok"},
            },
        ])
        result = needs_you.NeedsYouCollector(
            self.state, agent_chat_module=chat,
            external_agents=malformed).collect()
        ids = [row["id"] for row in result["items"]]
        self.assertIn("external_result:ext-task-good", ids)
        self.assertNotIn("external_result:ext-task-bad", ids)
        self.assertIn("permission:ags-aaaa1111:req-1", ids)
        self.assertEqual(result["counts"]["byKind"], {
            "permission": 1,
            "external_result": 1,
        })

        none_result = needs_you.NeedsYouCollector(self.state).collect()
        self.assertEqual(none_result["items"], [])


class ExternalAgentsBridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-ext-routes-bridge-")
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
        self.external_port = free_port()
        while self.external_port == self.port:
            self.external_port = free_port()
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
            "AO_EXTERNAL_AGENTS_HOST": "0.0.0.0",
            "AO_EXTERNAL_AGENTS_PORT": str(self.external_port),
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
                status, _, _ = self.request("/health", session=False,
                                            origin=None)
                if status == 200:
                    return
            except Exception:
                pass
            time.sleep(0.05)
        self.fail("bridge did not start: " + self.log.read_text(
            encoding="utf-8", errors="replace")[-1200:])

    def tearDown(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self.proc = None
        wait_for_port_closed(self.external_port)
        time.sleep(0.15)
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
            return resp.status, payload, dict(resp.getheaders())
        finally:
            conn.close()

    def external_request(self, base_url, method, path, body=None, token=None):
        parsed = urlsplit(base_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 80
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        conn = http.client.HTTPConnection(host, port, timeout=20)
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else None
            return resp.status, payload
        finally:
            conn.close()

    def test_real_bridge_external_agents_flow(self):
        # Browser session is required; runtime server reports actual port.
        status, payload, _ = self.request(
            "/extensions/external-agents", session=False)
        self.assertEqual(status, 401)

        status, payload, _ = self.request("/extensions/external-agents")
        self.assertEqual(status, 200)
        self.assertIs(payload.get("ok"), True)
        server = payload["server"]
        self.assertIs(server.get("running"), True)
        self.assertEqual(server.get("port"), self.external_port)
        self.assertIn("host", server)
        self.assertIn("baseUrl", server)
        self.assertEqual(payload["agents"], [])
        self.assertEqual(payload["invites"], [])
        self.assertEqual(payload["tasks"], [])

        status, status_payload, _ = self.request(
            "/extensions/external-agents/status")
        self.assertEqual(status, 200)
        self.assertIs(status_payload.get("ok"), True)
        self.assertIs(status_payload["server"].get("running"), True)
        self.assertEqual(
            status_payload["server"].get("port"), self.external_port)

        # Create invite without baseUrl -> detected base URL + instruction.
        status, created, _ = self.request(
            "/extensions/external-agents/invites", "POST", {})
        self.assertEqual(status, 201)
        self.assertIs(created.get("ok"), True)
        invite = created["invite"]
        code = invite["code"]
        base_url = created["baseUrl"]
        self.assertTrue(
            base_url.startswith("http://")
            or base_url.startswith("https://"))
        self.assertIn(":%d" % self.external_port, base_url)
        instruction = created["instruction"]
        self.assertIn(base_url, instruction)
        self.assertIn("/join/%s" % code, instruction)
        self.assertIn(
            'curl -fsSL "%s/join/%s" | python3 - --name "<朋友Agent>"'
            % (base_url, code),
            instruction)
        self.assertEqual(
            instruction.splitlines(),
            [
                "你是外部 Agent，请接入我的 Agent Office 并待命（保持命令运行，不要退出）。",
                "在终端执行：",
                'curl -fsSL "%s/join/%s" | python3 - --name "<朋友Agent>"'
                % (base_url, code),
                "接入后我会在工作台给你派任务；收到任务请直接执行并回传结果。",
            ])

        # External agent joins via the returned baseUrl's /api/claim.
        status, claimed = self.external_request(
            base_url, "POST", "/api/claim",
            {"code": code, "name": "朋友 Agent"})
        self.assertEqual(status, 200)
        token = claimed["token"]
        self.assertTrue(token)
        agent_id = claimed["agent"]["id"]

        status, payload, _ = self.request("/extensions/external-agents")
        self.assertEqual(status, 200)
        self.assertEqual(len(payload["agents"]), 1)
        agent = payload["agents"][0]
        self.assertEqual(agent["id"], agent_id)
        self.assertEqual(agent["name"], "朋友 Agent")
        self.assertEqual(agent["status"], "online")
        self.assertEqual(payload["invites"][0]["status"], "claimed")

        # Dispatch a task; no Needs You item until a result is submitted.
        status, dispatched, _ = self.request(
            "/extensions/external-agents/tasks", "POST", {
                "agentId": agent_id,
                "title": "写一首秋天的诗",
                "prompt": "请回复一首关于秋天的四行短诗",
            })
        self.assertEqual(status, 201)
        self.assertIs(dispatched.get("ok"), True)
        task = dispatched["task"]
        task_id = task["id"]
        self.assertEqual(task["status"], "queued")
        self.assertEqual(task["title"], "写一首秋天的诗")

        status, listed, _ = self.request(
            "/extensions/external-agents/tasks?agentId=%s&limit=5"
            % agent_id)
        self.assertEqual(status, 200)
        self.assertIs(listed.get("ok"), True)
        self.assertEqual([row["id"] for row in listed["tasks"]], [task_id])

        status, ny, _ = self.request("/extensions/needs-you")
        self.assertEqual(status, 200)
        self.assertNotIn(
            "external_result:%s" % task_id,
            [row.get("id") for row in ny["items"]])

        status, polled = self.external_request(
            base_url, "GET", "/api/tasks", token=token)
        self.assertEqual(status, 200)
        self.assertIn(task_id, [row["id"] for row in polled["tasks"]])

        status, _ = self.external_request(
            base_url, "POST", "/api/tasks/%s/claim" % task_id, {},
            token=token)
        self.assertEqual(status, 200)

        output_text = "EXTERNAL_AGENT_DONE\n秋天的诗第一行\n第二行"
        status, submitted = self.external_request(
            base_url, "POST", "/api/tasks/%s/result" % task_id,
            {"ok": True, "output": output_text}, token=token)
        self.assertEqual(status, 200)
        completed_at = submitted["task"]["completedAt"]
        self.assertEqual(submitted["task"]["status"], "completed")

        status, ny, _ = self.request("/extensions/needs-you")
        self.assertEqual(status, 200)
        matches = [row for row in ny["items"]
                   if row.get("id") == "external_result:%s" % task_id]
        self.assertEqual(len(matches), 1)
        item = matches[0]
        self.assertTrue(ITEM_KEYS.issubset(item.keys()))
        self.assertEqual(item["kind"], "external_result")
        self.assertEqual(item["source"], "external_agents")
        self.assertEqual(item["workspaceId"], "")
        self.assertEqual(item["title"], "外部 Agent 完成：写一首秋天的诗")
        self.assertEqual(item["detail"], output_text)
        self.assertEqual(item["createdAt"], completed_at)
        self.assertEqual(item["actions"], [{"id": "view", "label": "查看结果"}])
        self.assertEqual(item["risk"], "low")
        self.assertEqual(item["deepLink"], {
            "view": "external",
            "agentId": agent_id,
            "taskId": task_id,
        })
        self.assertEqual(ny["counts"]["byKind"].get("external_result"), 1)

        # Acknowledging the result removes it from Needs You.
        status, acked, _ = self.request(
            "/extensions/external-agents/tasks/%s/ack" % task_id,
            "POST", {})
        self.assertEqual(status, 200)
        self.assertIs(acked.get("ok"), True)
        self.assertTrue(acked["task"]["acknowledgedAt"])

        status, ny, _ = self.request("/extensions/needs-you")
        self.assertEqual(status, 200)
        self.assertNotIn(
            "external_result:%s" % task_id,
            [row.get("id") for row in ny["items"]])
        self.assertNotIn("external_result", ny["counts"]["byKind"])

        # Explicit baseUrl is used verbatim (minus trailing slash), then revoked.
        explicit_base = "http://127.0.0.1:%d/" % self.external_port
        status, explicit, _ = self.request(
            "/extensions/external-agents/invites", "POST",
            {"baseUrl": explicit_base})
        self.assertEqual(status, 201)
        self.assertEqual(explicit["baseUrl"],
                         "http://127.0.0.1:%d" % self.external_port)
        self.assertIn(
            'curl -fsSL "http://127.0.0.1:%d/join/%s"'
            % (self.external_port, explicit["invite"]["code"]),
            explicit["instruction"])
        status, revoked, _ = self.request(
            "/extensions/external-agents/invites/%s/revoke"
            % explicit["invite"]["id"], "POST", {})
        self.assertEqual(status, 200)
        self.assertIs(revoked.get("ok"), True)
        self.assertEqual(revoked["invite"]["status"], "revoked")

        # Invalid baseUrl -> 400 invalid_base_url.
        for bad_body in (
                {"baseUrl": "ftp://example.com"},
                {"baseUrl": "http://bad host:8790"},
                {"baseUrl": "http://" + "a" * 300},
                {"baseUrl": "http://"},
                {"baseUrl": 123}):
            status, error, _ = self.request(
                "/extensions/external-agents/invites", "POST", bad_body)
            self.assertEqual(status, 400, bad_body)
            self.assertEqual(error.get("code"), "invalid_base_url")

        # Unknown subpaths / wrong methods.
        status, error, _ = self.request(
            "/extensions/external-agents/does-not-exist")
        self.assertEqual(status, 404)
        self.assertEqual(error.get("code"), "not_found")
        status, error, _ = self.request(
            "/extensions/external-agents/status", "POST", {})
        self.assertEqual(status, 405)
        self.assertEqual(error.get("code"), "method_not_allowed")
        status, error, _ = self.request("/extensions/external-agents/invites")
        self.assertEqual(status, 405)
        self.assertEqual(error.get("code"), "method_not_allowed")

        # Remove agent -> 200; removed agent disappears from the list.
        status, removed, _ = self.request(
            "/extensions/external-agents/agents/%s/remove" % agent_id,
            "POST", {})
        self.assertEqual(status, 200)
        self.assertIs(removed.get("ok"), True)
        self.assertEqual(removed.get("removed"), agent_id)
        status, payload, _ = self.request("/extensions/external-agents")
        self.assertEqual(status, 200)
        self.assertEqual(payload["agents"], [])
        status, error, _ = self.request(
            "/extensions/external-agents/agents/%s/remove" % agent_id,
            "POST", {})
        self.assertEqual(status, 404)
        self.assertEqual(error.get("code"), "agent_not_found")


if __name__ == "__main__":
    unittest.main()
