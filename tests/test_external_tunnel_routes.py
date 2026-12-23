#!/usr/bin/env python3
"""External agent public tunnel routes + A2A status (T200-3)."""
from __future__ import annotations

import http.client
import json
import os
import re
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

BRIDGE = ROOT / "bridge.py"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"
TUNNEL_URL = "https://fake-tunnel-test.trycloudflare.com"
A2A_KEY_RE = re.compile(r"^[0-9a-f]{32}$")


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


class ExternalTunnelRoutesBridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-ext-tunnel-")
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
        self.fake_bin = self.root / "fake-cloudflared"
        self.fake_bin.write_text(
            "#!/bin/sh\n"
            "printf '%s\\n' 'INF |  " + TUNNEL_URL + "  |' >&2\n"
            "exec sleep 60\n",
            encoding="utf-8")
        self.fake_bin.chmod(0o755)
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
            "AGENT_OFFICE_CLOUDFLARED_BIN": str(self.fake_bin),
            "AGENT_OFFICE_TUNNEL_NO_DOWNLOAD": "1",
            "AGENT_OFFICE_TUNNEL_URL_TIMEOUT": "10",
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

    def stop_fake_tunnel_processes(self):
        try:
            output = subprocess.run(
                ["ps", "-axo", "pid=,command="],
                capture_output=True, text=True, timeout=5).stdout
        except Exception:
            return
        needle = str(self.fake_bin)
        for line in output.splitlines():
            parts = line.strip().split(None, 1)
            if len(parts) != 2 or needle not in parts[1]:
                continue
            if parts[1].startswith("ps "):
                continue
            try:
                os.kill(int(parts[0]), 9)
            except (ValueError, OSError):
                pass

    def tearDown(self):
        if self.proc and self.proc.poll() is None:
            try:
                self.request("/extensions/external-agents/tunnel/stop",
                             "POST", {})
            except Exception:
                pass
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self.proc = None
        self.stop_fake_tunnel_processes()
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

    def assert_a2a(self, a2a, base_url):
        self.assertIs(a2a.get("enabled"), True)
        self.assertRegex(a2a.get("key"), A2A_KEY_RE)
        self.assertEqual(
            a2a.get("cardUrl"), base_url + "/.well-known/agent-card.json")
        self.assertEqual(
            a2a.get("endpointUrl"),
            base_url + "/a2a?key=" + a2a["key"])

    def test_tunnel_routes_and_status(self):
        # 1. Browser session required; initial status shape.
        status, _, _ = self.request(
            "/extensions/external-agents", session=False)
        self.assertEqual(status, 401)

        status, payload, _ = self.request("/extensions/external-agents")
        self.assertEqual(status, 200)
        self.assertIs(payload.get("ok"), True)
        server = payload["server"]
        self.assertIs(server.get("running"), True)
        self.assertEqual(server.get("port"), self.external_port)
        self.assertIn("directBaseUrl", server)
        direct_base = server["directBaseUrl"]
        self.assertTrue(
            direct_base.startswith("http://")
            or direct_base.startswith("https://"))
        self.assertEqual(server.get("baseUrl"), direct_base)

        tunnel = payload["tunnel"]
        self.assertIs(tunnel.get("running"), False)
        self.assertIs(tunnel.get("available"), True)
        self.assertEqual(tunnel.get("url"), "")
        for key in ("port", "pid", "startedAt", "binary"):
            self.assertIn(key, tunnel)

        a2a = payload["a2a"]
        self.assert_a2a(a2a, direct_base)
        self.assertTrue(a2a["cardUrl"].endswith(
            "/.well-known/agent-card.json"))
        self.assertIn("/a2a?key=", a2a["endpointUrl"])

        # 2. Start tunnel -> 200 + tunnel URL; status reflects it.
        status, started, _ = self.request(
            "/extensions/external-agents/tunnel/start", "POST", {})
        self.assertEqual(status, 200)
        self.assertIs(started.get("ok"), True)
        self.assertIs(started["tunnel"].get("running"), True)
        self.assertEqual(started["tunnel"].get("url"), TUNNEL_URL)
        self.assertEqual(started.get("baseUrl"), TUNNEL_URL)
        self.assert_a2a(started["a2a"], TUNNEL_URL)

        status, payload, _ = self.request("/extensions/external-agents")
        self.assertEqual(status, 200)
        self.assertEqual(payload["server"]["baseUrl"], TUNNEL_URL)
        # directBaseUrl 每次按当时的网卡路由重算（LAN IP 探测瞬时失败会回退
        # 127.0.0.1），只断言形状与端口，不与前一次调用逐字比较以免负载下抖动。
        self.assertRegex(
            str(payload["server"]["directBaseUrl"]),
            r"^https?://[^/]+:%d$" % self.external_port)
        self.assertIs(payload["tunnel"].get("running"), True)
        self.assertEqual(payload["tunnel"].get("url"), TUNNEL_URL)
        self.assertTrue(
            payload["a2a"]["cardUrl"].startswith(TUNNEL_URL))
        self.assert_a2a(payload["a2a"], TUNNEL_URL)

        # 3. Invite uses tunnel URL unless explicit baseUrl is given.
        status, created, _ = self.request(
            "/extensions/external-agents/invites", "POST", {})
        self.assertEqual(status, 201)
        code = created["invite"]["code"]
        self.assertEqual(created["baseUrl"], TUNNEL_URL)
        self.assertIn(TUNNEL_URL, created["instruction"])
        self.assertIn("/join/%s" % code, created["instruction"])

        explicit_base = "http://127.0.0.1:%d" % self.external_port
        status, explicit, _ = self.request(
            "/extensions/external-agents/invites", "POST",
            {"baseUrl": explicit_base + "/"})
        self.assertEqual(status, 201)
        self.assertEqual(explicit["baseUrl"], explicit_base)
        self.assertIn(explicit_base, explicit["instruction"])
        self.assertNotIn(TUNNEL_URL, explicit["instruction"])

        # 4. Stop tunnel -> baseUrl falls back to direct; restartable.
        status, stopped, _ = self.request(
            "/extensions/external-agents/tunnel/stop", "POST", {})
        self.assertEqual(status, 200)
        self.assertIs(stopped.get("ok"), True)
        self.assertIs(stopped["tunnel"].get("running"), False)
        self.assertEqual(stopped["tunnel"].get("url"), "")

        status, payload, _ = self.request("/extensions/external-agents")
        self.assertEqual(status, 200)
        self.assertEqual(
            payload["server"]["baseUrl"],
            payload["server"]["directBaseUrl"])
        self.assertRegex(
            str(payload["server"]["directBaseUrl"]),
            r"^https?://[^/]+:%d$" % self.external_port)
        self.assertIs(payload["tunnel"].get("running"), False)
        self.assert_a2a(payload["a2a"], payload["server"]["directBaseUrl"])

        status, restarted, _ = self.request(
            "/extensions/external-agents/tunnel/start", "POST", {})
        self.assertEqual(status, 200)
        self.assertIs(restarted["tunnel"].get("running"), True)
        self.assertEqual(restarted["tunnel"].get("url"), TUNNEL_URL)
        self.assertEqual(restarted.get("baseUrl"), TUNNEL_URL)

        status, error, _ = self.request(
            "/extensions/external-agents/tunnel/does-not-exist")
        self.assertEqual(status, 404)
        self.assertEqual(error.get("code"), "not_found")
        status, error, _ = self.request(
            "/extensions/external-agents/tunnel/start")
        self.assertGreaterEqual(status, 400)
        self.assertLess(status, 500)
        self.assertNotEqual(status, 200)
        status, error, _ = self.request(
            "/extensions/external-agents/tunnel/stop")
        self.assertGreaterEqual(status, 400)
        self.assertLess(status, 500)

        # Final explicit stop so tearDown leaves no cloudflared child.
        status, stopped, _ = self.request(
            "/extensions/external-agents/tunnel/stop", "POST", {})
        self.assertEqual(status, 200)
        self.assertIs(stopped["tunnel"].get("running"), False)


class ExternalTunnelPublicBaseTest(unittest.TestCase):
    """ExtensionRuntime wires the tunnel base into ExternalAgentServer."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-ext-base-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.port = free_port()

    def tearDown(self):
        server = getattr(self, "ext_runtime", None)
        server = getattr(server, "external_agent_server", None)
        if server is not None:
            server.stop()
        self.tmp.cleanup()

    def make_runtime(self):
        import extension_runtime
        import extensions
        import mcp_runtime
        os.environ["AO_EXTERNAL_AGENTS_HOST"] = "127.0.0.1"
        os.environ["AO_EXTERNAL_AGENTS_PORT"] = str(self.port)
        try:
            store = extensions.ExtensionStore(self.state, home_dir=self.home)
            runtime = mcp_runtime.McpRuntime(self.state)
            self.ext_runtime = extension_runtime.ExtensionRuntime(
                self.state, store, runtime)
        finally:
            os.environ.pop("AO_EXTERNAL_AGENTS_HOST", None)
            os.environ.pop("AO_EXTERNAL_AGENTS_PORT", None)
        return self.ext_runtime

    def test_public_base_getter_wired_and_empty_without_tunnel(self):
        ext = self.make_runtime()
        server = ext.external_agent_server
        self.assertIsNotNone(server)
        getter = server.public_base_getter
        self.assertTrue(callable(getter))
        self.assertEqual(getter(), "")
        self.assertEqual(ext._external_tunnel_base(), "")

        # Simulate a running tunnel: getter returns the public URL and the
        # server's Card picks it up when the request Host matches.
        class FakeTunnel:
            def status(self):
                return {"running": True, "url": TUNNEL_URL + "/",
                        "port": 0, "pid": 0, "startedAt": "",
                        "binary": "", "available": True}

        ext.tunnel_manager = FakeTunnel()
        self.assertEqual(getter(), TUNNEL_URL)

        import http.client
        conn = http.client.HTTPConnection(
            "127.0.0.1", server.port, timeout=5)
        try:
            conn.request(
                "GET", "/.well-known/agent-card.json",
                headers={"Host": "fake-tunnel-test.trycloudflare.com"})
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
        finally:
            conn.close()
        self.assertEqual(resp.status, 200)
        card = json.loads(raw)
        self.assertEqual(
            card["url"],
            TUNNEL_URL + "/a2a?key=" + ext.external_agents.a2a_key())

        # A request for a different Host falls back to http + request host.
        conn = http.client.HTTPConnection(
            "127.0.0.1", server.port, timeout=5)
        try:
            conn.request(
                "GET", "/.well-known/agent-card.json",
                headers={"Host": "127.0.0.1:%d" % server.port})
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
        finally:
            conn.close()
        card = json.loads(raw)
        self.assertEqual(
            card["url"],
            "http://127.0.0.1:%d/a2a?key=%s"
            % (server.port, ext.external_agents.a2a_key()))


if __name__ == "__main__":
    unittest.main()
