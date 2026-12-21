#!/usr/bin/env python3
"""MCP runtime + local plugin routes for the Ecosystem Center (E1)."""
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

import extension_runtime  # noqa: E402
import extensions  # noqa: E402
import mcp_runtime  # noqa: E402

BRIDGE = ROOT / "bridge.py"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"
SECRET_TOKEN = "super-secret-token-xyz123"


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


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


class FakeHandler:
    def __init__(self):
        self.browser = True
        self.response = None

    def send_json(self, payload, status=200):
        self.response = (payload, status)


def wait_for(predicate, timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.05)
    return predicate()


class ExtensionRuntimeTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-ext-runtime-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.script = self.root / "fake_mcp.py"
        self.script.write_text(
            "import os, time\n"
            "print('MCP_READY_MARKER', flush=True)\n"
            "print('TOKEN=' + os.environ.get('MCP_TEST_TOKEN', ''), flush=True)\n"
            "time.sleep(120)\n",
            encoding="utf-8")
        self.store = extensions.ExtensionStore(self.state, home_dir=self.home)
        self.runtime = mcp_runtime.McpRuntime(self.state)
        self.ext_runtime = extension_runtime.ExtensionRuntime(
            self.state, self.store, self.runtime)

    def tearDown(self):
        for server_id in list(self.runtime.data.get("servers") or {}):
            try:
                self.runtime.stop(server_id)
            except Exception:
                pass
        self.tmp.cleanup()

    def create_stdio_server(self, name="demo-stdio"):
        created = self.store.create_server({
            "name": name,
            "transport": "stdio",
            "command": sys.executable,
            "args": ["-u", str(self.script)],
            "env": {"MCP_TEST_TOKEN": SECRET_TOKEN},
        })["server"]
        return created["id"]

    def make_plugin_source(self, folder="plugin-src", plugin_id="demo-plugin"):
        source = self.root / folder
        (source / "skills").mkdir(parents=True, mode=0o700)
        (source / "agent-office-plugin.json").write_text(json.dumps({
            "id": plugin_id,
            "name": "Demo Plugin",
            "version": "1.0.0",
            "description": "本地演示插件",
            "entry": "main.py",
            "skills": ["skills/demo.md"],
            "permissions": ["filesystem:read", "network:loopback"],
        }, ensure_ascii=False), encoding="utf-8")
        (source / "main.py").write_text("print('not executed')\n", encoding="utf-8")
        (source / "skills" / "demo.md").write_text("# Demo\n", encoding="utf-8")
        return source

    def call(self, method, path, qs=None, body=None):
        handler = FakeHandler()
        self.ext_runtime.handle(
            handler, method, path, qs or {}, body,
            redact=lambda value, _secrets: value)
        return handler.response


class ExtensionRuntimeRouteTest(ExtensionRuntimeTestBase):
    def test_handles_only_new_runtime_and_plugin_routes(self):
        handles = self.ext_runtime.handles
        self.assertTrue(handles("GET", "/extensions/mcp-runtime"))
        self.assertTrue(handles("POST", "/extensions/mcp-servers/mcp-0123456789ab/start"))
        self.assertTrue(handles("GET", "/extensions/mcp-servers/mcp-0123456789ab/logs"))
        self.assertTrue(handles("DELETE", "/extensions/mcp-servers/mcp-0123456789ab"))
        self.assertTrue(handles("GET", "/extensions/plugins"))
        self.assertTrue(handles("POST", "/extensions/plugins/install"))
        self.assertTrue(handles("POST", "/extensions/plugins/demo-plugin/enable"))
        self.assertFalse(handles("GET", "/extensions/mcp-servers/mcp-0123456789ab"))
        self.assertFalse(handles("PATCH", "/extensions/mcp-servers/mcp-0123456789ab"))
        self.assertFalse(handles("GET", "/extensions/catalog"))
        self.assertFalse(handles("POST", "/extensions/skills/agent-office-orchestration/install"))

    def test_stdio_lifecycle_logs_health_stop_proof_and_delete_guard(self):
        server_id = self.create_stdio_server()
        payload, status = self.call("GET", "/extensions/mcp-runtime")
        self.assertEqual(status, 200)
        self.assertEqual(payload["count"], 1)
        self.assertEqual(payload["servers"][0]["serverId"], server_id)
        self.assertEqual(payload["servers"][0]["status"], "unknown")

        payload, status = self.call(
            "POST", "/extensions/mcp-servers/%s/start" % server_id)
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["status"]["status"], "running")
        self.assertTrue(payload["status"]["processAlive"])

        payload, status = self.call(
            "GET", "/extensions/mcp-servers/%s/status" % server_id)
        self.assertEqual(status, 200)
        self.assertTrue(payload["status"]["processAlive"])

        def ready_log():
            result, code = self.call(
                "GET", "/extensions/mcp-servers/%s/logs" % server_id,
                qs={"tail": ["50"]})
            if code != 200:
                return None
            text = result["logs"]["text"]
            return result if "MCP_READY_MARKER" in text else None

        logs_payload = wait_for(ready_log)
        self.assertIsNotNone(logs_payload, "runtime logs never showed the marker")
        logs_text = logs_payload["logs"]["text"]
        self.assertIn("MCP_READY_MARKER", logs_text)
        self.assertNotIn(SECRET_TOKEN, logs_text)
        self.assertIn("TOKEN=***", logs_text)

        payload, status = self.call(
            "POST", "/extensions/mcp-servers/%s/test" % server_id)
        self.assertEqual(status, 200)
        self.assertTrue(payload["health"]["healthy"])
        self.assertTrue(payload["health"]["ok"])
        self.assertEqual(payload["health"]["transport"], "stdio")

        payload, status = self.call(
            "DELETE", "/extensions/mcp-servers/%s" % server_id)
        self.assertEqual(status, 409)
        self.assertEqual(payload["code"], "server_running")

        payload, status = self.call(
            "POST", "/extensions/mcp-servers/%s/stop" % server_id)
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"]["status"], "stopped")
        self.assertTrue(payload["status"]["stopProof"]["confirmed"])

        payload, status = self.call(
            "GET", "/extensions/mcp-servers/%s/health" % server_id)
        self.assertEqual(status, 200)
        self.assertFalse(payload["health"]["healthy"])

        payload, status = self.call(
            "DELETE", "/extensions/mcp-servers/%s" % server_id)
        self.assertEqual(status, 200)
        self.assertTrue(payload["removed"])

    def test_restart_and_error_mapping(self):
        server_id = self.create_stdio_server()
        first, status = self.call(
            "POST", "/extensions/mcp-servers/%s/start" % server_id)
        self.assertEqual(status, 200)
        first_pid = first["status"]["pid"]
        payload, status = self.call(
            "POST", "/extensions/mcp-servers/%s/restart" % server_id)
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"]["status"], "running")
        self.assertNotEqual(payload["status"]["pid"], first_pid)

        payload, status = self.call(
            "POST", "/extensions/mcp-servers/%s/start" % server_id)
        self.assertEqual(status, 409)
        self.assertEqual(payload["code"], "already_running")
        self.assertIn("details", payload)

        payload, status = self.call(
            "GET", "/extensions/mcp-servers/%s/logs" % server_id,
            qs={"tail": ["0"]})
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "bad_tail")

        payload, status = self.call(
            "GET", "/extensions/mcp-servers/mcp-ffffffffffff/status")
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "unknown_server")

        payload, status = self.call(
            "POST", "/extensions/mcp-servers/not-an-id/start")
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "bad_server_id")

        payload, status = self.call(
            "GET", "/extensions/mcp-servers/%s/start" % server_id)
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")

        http_server = self.store.create_server({
            "name": "remote-http",
            "transport": "http",
            "url": "https://mcp.example.test/mcp",
        })["server"]["id"]
        payload, status = self.call(
            "POST", "/extensions/mcp-servers/%s/start" % http_server)
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "unsupported_transport")
        payload, status = self.call(
            "GET", "/extensions/mcp-servers/%s/health" % http_server)
        self.assertEqual(status, 200)
        self.assertFalse(payload["health"]["healthy"])
        self.assertEqual(payload["health"]["errorCode"], "non_loopback")

        payload, status = self.call(
            "GET", "/extensions/mcp-servers/%s/unknown-action" % server_id)
        self.assertEqual(status, 404)

    def test_local_plugin_install_enable_disable_uninstall(self):
        source = self.make_plugin_source()
        payload, status = self.call("GET", "/extensions/plugins")
        self.assertEqual(status, 200)
        self.assertEqual(payload["count"], 0)

        payload, status = self.call(
            "POST", "/extensions/plugins/install", body={"path": str(source)})
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertFalse(payload["idempotent"])
        plugin = payload["plugin"]
        self.assertEqual(plugin["id"], "demo-plugin")
        self.assertEqual(plugin["name"], "Demo Plugin")
        self.assertEqual(plugin["version"], "1.0.0")
        self.assertEqual(plugin["entry"], "main.py")
        self.assertEqual(plugin["skills"], ["skills/demo.md"])
        self.assertEqual(
            plugin["permissions"], ["filesystem:read", "network:loopback"])
        self.assertTrue(plugin["enabled"])
        self.assertEqual(plugin["status"], "installed")

        payload, status = self.call(
            "POST", "/extensions/plugins/install", body={"path": str(source)})
        self.assertEqual(status, 200)
        self.assertTrue(payload["idempotent"])

        payload, status = self.call("GET", "/extensions/plugins")
        self.assertEqual(status, 200)
        self.assertEqual(payload["count"], 1)
        self.assertEqual(payload["plugins"][0]["id"], "demo-plugin")

        payload, status = self.call(
            "GET", "/extensions/plugins/demo-plugin")
        self.assertEqual(status, 200)
        self.assertEqual(payload["plugin"]["description"], "本地演示插件")

        payload, status = self.call(
            "POST", "/extensions/plugins/demo-plugin/disable")
        self.assertEqual(status, 200)
        self.assertFalse(payload["plugin"]["enabled"])

        payload, status = self.call(
            "POST", "/extensions/plugins/demo-plugin/enable")
        self.assertEqual(status, 200)
        self.assertTrue(payload["plugin"]["enabled"])

        payload, status = self.call(
            "DELETE", "/extensions/plugins/demo-plugin")
        self.assertEqual(status, 200)
        self.assertTrue(payload["removed"])

        payload, status = self.call("GET", "/extensions/plugins")
        self.assertEqual(payload["count"], 0)
        payload, status = self.call("GET", "/extensions/plugins/demo-plugin")
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "not_found")

    def test_plugin_input_and_method_errors(self):
        payload, status = self.call(
            "POST", "/extensions/plugins/install", body={})
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "invalid_source")

        payload, status = self.call(
            "POST", "/extensions/plugins/install",
            body={"path": "x" * 5000})
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "invalid_source")

        payload, status = self.call(
            "POST", "/extensions/plugins/install",
            body={"path": str(self.root / "missing-plugin")})
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "not_found")

        payload, status = self.call(
            "GET", "/extensions/plugins/Bad_ID")
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "invalid_id")

        payload, status = self.call("POST", "/extensions/plugins")
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")

        payload, status = self.call(
            "GET", "/extensions/plugins/x/unknown/extra")
        self.assertEqual(status, 404)


class ExtensionRuntimeBridgeTest(ExtensionRuntimeTestBase):
    def setUp(self):
        super().setUp()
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
                      self.log.read_text(encoding="utf-8", errors="replace")[-800:])

    def _kill_bridge_runtime_children(self):
        state_path = self.state / "mcp-runtime" / "state.json"
        try:
            rows = json.loads(state_path.read_text(encoding="utf-8")).get(
                "servers") or {}
        except Exception:
            rows = {}
        for row in rows.values():
            if not isinstance(row, dict):
                continue
            pgid = row.get("pgid") or row.get("pid")
            try:
                os.killpg(int(pgid), 15)
            except Exception:
                pass

    def tearDown(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self._kill_bridge_runtime_children()
        super().tearDown()

    def request(self, path, method="GET", body=None, session=True,
                headers=None, origin=DEFAULT_ORIGIN):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req_headers = {"Content-Type": "application/json"}
        if session:
            req_headers["X-Agent-Office-Session"] = self.session
        if origin:
            req_headers["Origin"] = origin
        if headers:
            req_headers.update(headers)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            conn.request(method, path, body=data, headers=req_headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else None
            return resp.status, payload, dict(resp.getheaders())
        finally:
            conn.close()

    def test_real_bridge_runtime_and_plugin_routes(self):
        status, _, _ = self.request("/extensions/mcp-runtime", session=False)
        self.assertEqual(status, 401)

        status, created, _ = self.request(
            "/extensions/mcp-servers", "POST", {
                "name": "bridge-stdio",
                "transport": "stdio",
                "command": sys.executable,
                "args": ["-u", str(self.script)],
                "env": {"MCP_TEST_TOKEN": SECRET_TOKEN},
            })
        self.assertEqual(status, 200)
        server_id = created["server"]["id"]

        status, before, _ = self.request("/extensions/mcp-runtime")
        self.assertEqual(status, 200)
        row = next(item for item in before["servers"]
                   if item["serverId"] == server_id)
        self.assertEqual(row["status"], "unknown")
        self.assertEqual(row["name"], "bridge-stdio")

        status, started, _ = self.request(
            "/extensions/mcp-servers/%s/start" % server_id, "POST", {})
        self.assertEqual(status, 200)
        self.assertTrue(started["status"]["processAlive"])

        status, logs, _ = self.request(
            "/extensions/mcp-servers/%s/logs?tail=20" % server_id)
        self.assertEqual(status, 200)
        self.assertNotIn(SECRET_TOKEN, json.dumps(logs))

        def ready():
            code, payload, _ = self.request(
                "/extensions/mcp-servers/%s/logs?tail=20" % server_id)
            return payload if code == 200 and "MCP_READY_MARKER" in payload["logs"]["text"] else None

        logs = wait_for(ready)
        self.assertIsNotNone(logs)
        self.assertNotIn(SECRET_TOKEN, json.dumps(logs))
        # mcp_runtime masks with ***; the bridge-wide redactor may re-mask
        # credential assignments to [redacted].
        self.assertRegex(
            logs["logs"]["text"], r"TOKEN=(\*\*\*|\[redacted\])")

        status, health, _ = self.request(
            "/extensions/mcp-servers/%s/test" % server_id, "POST", {})
        self.assertEqual(status, 200)
        self.assertTrue(health["health"]["healthy"])

        status, denied, _ = self.request(
            "/extensions/mcp-servers/%s" % server_id, "DELETE")
        self.assertEqual(status, 409)
        self.assertEqual(denied["code"], "server_running")
        self.assertEqual(denied["error"],
                         "MCP server is running; stop it before deleting")

        status, stopped, _ = self.request(
            "/extensions/mcp-servers/%s/stop" % server_id, "POST", {})
        self.assertEqual(status, 200)
        self.assertTrue(stopped["status"]["stopProof"]["confirmed"])

        status, removed, _ = self.request(
            "/extensions/mcp-servers/%s" % server_id, "DELETE")
        self.assertEqual(status, 200)
        self.assertTrue(removed["removed"])

        source = self.make_plugin_source()
        status, installed, _ = self.request(
            "/extensions/plugins/install", "POST", {"path": str(source)})
        self.assertEqual(status, 200)
        self.assertTrue(installed["ok"])
        status, listed, _ = self.request("/extensions/plugins")
        self.assertEqual(status, 200)
        self.assertEqual(listed["count"], 1)
        status, disabled, _ = self.request(
            "/extensions/plugins/demo-plugin/disable", "POST", {})
        self.assertEqual(status, 200)
        self.assertFalse(disabled["plugin"]["enabled"])
        status, enabled, _ = self.request(
            "/extensions/plugins/demo-plugin/enable", "POST", {})
        self.assertEqual(status, 200)
        self.assertTrue(enabled["plugin"]["enabled"])
        status, uninstalled, _ = self.request(
            "/extensions/plugins/demo-plugin", "DELETE")
        self.assertEqual(status, 200)
        self.assertTrue(uninstalled["removed"])
        status, plugin_after, _ = self.request(
            "/extensions/plugins/demo-plugin")
        self.assertEqual(status, 404)
        self.assertEqual(plugin_after["code"], "not_found")

        registry = self.state / "plugins" / "registry.json"
        self.assertEqual(registry.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
