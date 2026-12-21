#!/usr/bin/env python3
"""Competitor observation radar (E3) unit, route and bridge tests."""
from __future__ import annotations

import calendar
import http.client
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import competitor_radar  # noqa: E402
import extension_runtime  # noqa: E402
import extensions  # noqa: E402
import mcp_runtime  # noqa: E402

BRIDGE = ROOT / "bridge.py"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"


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
                "ARK_", "WORKBUDDY_", "OLLAMA_", "GITHUB_", "GH_")):
            continue
        env[key] = value
    return env


class FakeHandler:
    def __init__(self):
        self.browser = True
        self.response = None

    def send_json(self, payload, status=200):
        self.response = (payload, status)


def make_fetcher(state):
    def fetcher(competitor, radar):
        phase = state.get("phase", 1)
        failing = set(state.get("failing") or [])
        cid = competitor["id"]
        if cid in failing:
            raise competitor_radar.RadarError(
                "GitHub API rate limit or access denied (HTTP 403)",
                "rate_limited", 502)
        repo = competitor["repo"]
        delta = 3 if phase >= 2 and cid == "orca" else 0
        return {
            "competitorId": cid,
            "name": competitor["name"],
            "repo": repo,
            "url": "https://github.com/" + repo,
            "description": "desc " + repo,
            "stars": 100 + delta,
            "forks": 10,
            "openIssues": 5 if cid != "orca" else 2,
            "releases": [{
                "tag": "v1.%d" % phase,
                "name": "v1.%d" % phase,
                "publishedAt": "2026-12-19T00:00:00Z",
                "url": "https://github.com/%s/releases/tag/v1.%d" % (repo, phase),
            }],
            "commits": [{
                "sha": "abc%04d" % phase,
                "message": "change %d" % phase,
                "date": "2026-12-19T00:00:00Z",
                "url": "https://github.com/%s/commit/abc%04d" % (repo, phase),
            }],
            "issues": [{
                "number": 7,
                "title": "phase %d issue" % phase,
                "state": "closed" if phase >= 2 else "open",
                "updatedAt": "2026-12-19T00:00:00Z",
                "url": "https://github.com/%s/issues/7" % repo,
            }],
            "partialErrors": [],
        }
    return fetcher


class CompetitorRadarStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-radar-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.state_dir = self.root / "state"
        self.state_dir.mkdir(mode=0o700)
        self.clock_state = {
            "now": float(calendar.timegm((2026, 12, 19, 10, 0, 0, 0, 0, 0)))
        }
        self.fetch_state = {"phase": 1, "failing": []}
        self.runs = []

        def create_run(body):
            self.runs.append(dict(body))
            return {"id": "run-radar-%d" % len(self.runs), "status": "ready"}

        self.radar = competitor_radar.CompetitorRadar(
            self.state_dir,
            clock=lambda: self.clock_state["now"],
            fetcher=make_fetcher(self.fetch_state),
            create_run=create_run,
            workspace_provider=lambda: "ws-1",
        )

    def test_route_handles_radar_paths(self):
        runtime = extension_runtime.ExtensionRuntime(
            self.state_dir,
            extensions.ExtensionStore(self.state_dir),
            runtime=mcp_runtime.McpRuntime(self.state_dir),
            radar=self.radar,
        )
        self.assertTrue(runtime.handles("GET", "/extensions/radar"))
        self.assertTrue(runtime.handles("POST", "/extensions/radar/refresh"))
        self.assertTrue(runtime.handles("POST", "/extensions/radar/matrix"))
        self.assertTrue(runtime.handles("GET", "/extensions/radar/reports/radar-2026-12-19"))
        self.assertFalse(runtime.handles("GET", "/extensions/radarx"))

        def call(method, path, body=None):
            handler = FakeHandler()
            runtime.handle(handler, method, path, {}, body,
                           redact=lambda value, _secrets: value)
            return handler.response

        payload, status = call("GET", "/extensions/radar")
        self.assertEqual(status, 200)
        self.assertEqual(payload["radar"]["competitors"][0]["id"], "orca")
        self.assertEqual(len(payload["radar"]["matrix"]), 5 * len(
            competitor_radar.CAPABILITIES))
        self.assertIsNone(payload["radar"]["latestReport"])

        payload, status = call("POST", "/extensions/radar/refresh", {})
        self.assertEqual(status, 200)
        self.assertEqual(payload["report"]["id"], "radar-2026-12-19")
        self.assertEqual(payload["radar"]["latestReport"]["id"], "radar-2026-12-19")

        payload, status = call("POST", "/extensions/radar/refresh")
        self.assertEqual(status, 200)
        self.assertEqual(payload["report"]["runId"], "run-radar-2")

        payload, status = call("GET", "/extensions/radar/reports/radar-2026-12-19")
        self.assertEqual(status, 200)
        self.assertIn("竞品观察雷达日报", payload["report"]["markdown"])

        payload, status = call(
            "POST", "/extensions/radar/matrix",
            {"changes": [{
                "competitorId": "cline",
                "capabilityId": "mcp_plugins",
                "status": "partial",
                "evidence": "https://github.com/cline/cline",
            }]})
        self.assertEqual(status, 200)
        self.assertEqual(payload["updated"], 1)

        payload, status = call(
            "POST", "/extensions/radar/matrix",
            {"changes": [{"competitorId": "cline",
                          "capabilityId": "mcp_plugins",
                          "status": "maybe"}]})
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "bad_matrix")

        payload, status = call("GET", "/extensions/radar/reports/bad-id")
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "invalid_id")

        payload, status = call("GET", "/extensions/radar/refresh")
        self.assertEqual(status, 405)
        payload, status = call("GET", "/extensions/radar/unknown")
        self.assertEqual(status, 404)

    def test_baseline_report_daily_diff_matrix_and_run_creation(self):
        state = self.radar.get_state()
        self.assertEqual(
            [row["id"] for row in state["competitors"]],
            ["orca", "cline", "n8n", "dify", "openhands"])
        self.assertTrue(state["competitors"][0]["priority"])
        orca_cells = {
            row["capabilityId"]: row for row in state["matrix"]
            if row["competitorId"] == "orca"
        }
        self.assertEqual(orca_cells["parallel_agents"]["status"], "yes")
        self.assertEqual(
            orca_cells["parallel_agents"]["evidence"],
            "https://github.com/stablyai/orca")

        first = self.radar.generate_report()
        self.assertEqual(first["id"], "radar-2026-12-19")
        self.assertTrue(first["matrixBaseline"])
        self.assertEqual(first["runId"], "run-radar-1")
        self.assertEqual(first["summary"]["competitors"], 5)
        self.assertIn("竞品观察雷达日报 · 2026-12-19", first["markdown"])
        self.assertIn("首次采集基线", first["markdown"])
        self.assertIn("首次记录能力矩阵基线", first["markdown"])
        self.assertIn("https://github.com/stablyai/orca/releases/tag/v1.1",
                      first["markdown"])
        self.assertIn("https://github.com/stablyai/orca/commit/abc0001",
                      first["markdown"])
        self.assertIn("run-radar-1", first["markdown"])
        self.assertEqual(len(self.runs), 1)
        self.assertIn("竞品观察雷达日报 2026-12-19", self.runs[0]["objective"])
        self.assertEqual(self.runs[0]["workspaceId"], "ws-1")

        state_file = self.state_dir / competitor_radar.STATE_FILENAME
        self.assertEqual(state_file.stat().st_mode & 0o777, 0o600)

        result = self.radar.update_matrix({"changes": [{
            "competitorId": "cline",
            "capabilityId": "mcp_plugins",
            "status": "partial",
            "evidence": "https://github.com/cline/cline",
        }]})
        self.assertEqual(result["updated"], 1)
        with self.assertRaises(competitor_radar.RadarError) as ctx:
            self.radar.update_matrix({"changes": [{
                "competitorId": "missing",
                "capabilityId": "mcp_plugins",
                "status": "yes",
            }]})
        self.assertEqual(ctx.exception.code, "bad_matrix")
        with self.assertRaises(competitor_radar.RadarError):
            self.radar.update_matrix({"changes": [{
                "competitorId": "cline",
                "capabilityId": "mcp_plugins",
                "status": "yes",
                "evidence": "javascript:alert(1)",
            }]})

        self.fetch_state["phase"] = 2
        self.clock_state["now"] += 24 * 3600
        second = self.radar.generate_report()
        self.assertEqual(second["id"], "radar-2026-12-20")
        self.assertFalse(second["matrixBaseline"])
        self.assertEqual(second["runId"], "run-radar-2")
        diff = {row["competitorId"]: row for row in second["diff"]}
        self.assertFalse(diff["orca"]["baseline"])
        self.assertEqual(diff["orca"]["starsDelta"], 3)
        self.assertEqual(
            [item["tag"] for item in diff["orca"]["newReleases"]], ["v1.2"])
        self.assertEqual(
            [item["sha"] for item in diff["orca"]["newCommits"]], ["abc0002"])
        self.assertEqual(diff["orca"]["newIssues"], [])
        self.assertEqual(
            [item["number"] for item in diff["orca"]["closedIssues"]], [7])
        self.assertEqual(len(second["matrixChanges"]), 1)
        change = second["matrixChanges"][0]
        self.assertEqual(change["competitorId"], "cline")
        self.assertEqual(change["from"], "unknown")
        self.assertEqual(change["to"], "partial")
        self.assertIn("Stars 103（+3）", second["markdown"])
        self.assertIn(
            "[v1.2](https://github.com/stablyai/orca/releases/tag/v1.2)",
            second["markdown"])
        self.assertIn(
            "Cline · MCP / 插件生态：未知 → 部分支持", second["markdown"])
        self.assertIn("https://github.com/cline/cline", second["markdown"])

        state = self.radar.get_state()
        self.assertEqual(
            [row["id"] for row in state["reports"]],
            ["radar-2026-12-20", "radar-2026-12-19"])
        self.assertEqual(state["lastSnapshotDate"], "2026-12-20")
        loaded = self.radar.get_report("radar-2026-12-20")
        self.assertIn("竞品观察雷达日报 · 2026-12-20", loaded["markdown"])
        with self.assertRaises(competitor_radar.RadarError) as ctx:
            self.radar.get_report("radar-2099-01-01")
        self.assertEqual(ctx.exception.status, 404)

        # Persisted state reloads with the same matrix and history.
        reloaded = competitor_radar.CompetitorRadar(
            self.state_dir, clock=lambda: self.clock_state["now"],
            fetcher=make_fetcher(self.fetch_state))
        matrix = {(row["competitorId"], row["capabilityId"]): row
                  for row in reloaded.get_state()["matrix"]}
        self.assertEqual(matrix[("cline", "mcp_plugins")]["status"], "partial")
        self.assertEqual(len(reloaded.get_state()["reports"]), 2)

    def test_partial_and_total_failures_and_missing_workspace(self):
        self.fetch_state["failing"] = ["dify"]
        report = self.radar.generate_report()
        self.assertEqual(len(report["errors"]), 1)
        self.assertEqual(report["errors"][0]["competitorId"], "dify")
        self.assertEqual(report["errors"][0]["code"], "rate_limited")
        self.assertIn("数据缺口", report["markdown"])
        self.assertEqual(report["summary"]["competitors"], 4)

        radar = competitor_radar.CompetitorRadar(
            self.root / "state2",
            clock=lambda: self.clock_state["now"],
            fetcher=make_fetcher({"failing": [
                "orca", "cline", "n8n", "dify", "openhands"]}),
            create_run=lambda body: {"id": "never"},
            workspace_provider=lambda: "",
        )
        with self.assertRaises(competitor_radar.RadarError) as ctx:
            radar.generate_report()
        self.assertEqual(ctx.exception.code, "radar_collect_failed")
        self.assertEqual(ctx.exception.status, 502)

        no_ws = competitor_radar.CompetitorRadar(
            self.root / "state3",
            clock=lambda: self.clock_state["now"],
            fetcher=make_fetcher({}),
            create_run=lambda body: {"id": "never"},
            workspace_provider=lambda: "",
        )
        report = no_ws.generate_report()
        self.assertEqual(report["runId"], "")
        self.assertIn("没有可用工作区", report["runError"])
        self.assertIn("工作台 Run：未创建", report["markdown"])

    def test_network_error_mapping_token_never_persisted_and_corrupt_backup(self):
        secret = "ghp_super_secret_token_value_123"
        radar = competitor_radar.CompetitorRadar(
            self.root / "state-net",
            clock=lambda: self.clock_state["now"],
            api_base="http://127.0.0.1:1",
            token=secret,
            timeout=0.4,
        )
        with self.assertRaises(competitor_radar.RadarError) as ctx:
            radar.generate_report()
        self.assertEqual(ctx.exception.code, "radar_collect_failed")
        self.assertNotIn(secret, str(ctx.exception))

        saved = competitor_radar.CompetitorRadar(
            self.root / "state-secret",
            clock=lambda: self.clock_state["now"],
            fetcher=make_fetcher({}),
            token=secret,
        )
        saved.generate_report()
        raw = (self.root / "state-secret" / competitor_radar.STATE_FILENAME).read_text(
            encoding="utf-8")
        self.assertNotIn(secret, raw)

        corrupt_dir = self.root / "state-corrupt"
        corrupt_dir.mkdir(mode=0o700)
        bad = corrupt_dir / competitor_radar.STATE_FILENAME
        bad.write_text("{not-json", encoding="utf-8")
        recovered = competitor_radar.CompetitorRadar(corrupt_dir)
        self.assertEqual(recovered.get_state()["competitors"][0]["id"], "orca")
        backups = list(corrupt_dir.glob("competitor-radar.json.corrupt-*"))
        self.assertEqual(len(backups), 1)


class _MockGitHubHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urlparse(self.path)
        parts = [part for part in parsed.path.split("/") if part]
        self.server.requests.append(parsed.path)
        phase = self.server.phase
        if len(parts) >= 3 and parts[0] == "repos":
            repo = parts[1] + "/" + parts[2]
            if len(parts) == 3:
                data = {
                    "full_name": repo,
                    "html_url": "https://github.com/" + repo,
                    "description": "mock " + repo,
                    "stargazers_count": 100 + phase * 5,
                    "forks_count": 10,
                    "open_issues_count": 3,
                    "pushed_at": "2026-12-19T00:00:00Z",
                }
            elif len(parts) == 4 and parts[3] == "releases":
                data = [{
                    "tag_name": "v1.%d" % phase,
                    "name": "v1.%d" % phase,
                    "published_at": "2026-12-19T00:00:00Z",
                    "html_url": "https://github.com/%s/releases/tag/v1.%d" % (
                        repo, phase),
                }]
            elif len(parts) == 4 and parts[3] == "commits":
                data = [{
                    "sha": "abc%04d" % phase,
                    "html_url": "https://github.com/%s/commit/abc%04d" % (
                        repo, phase),
                    "commit": {
                        "message": "mock commit %d" % phase,
                        "author": {"date": "2026-12-19T00:00:00Z"},
                    },
                }]
            elif len(parts) == 4 and parts[3] == "issues":
                data = [
                    {
                        "number": 1,
                        "title": "mock issue",
                        "state": "open",
                        "updated_at": "2026-12-19T00:00:00Z",
                        "html_url": "https://github.com/%s/issues/1" % repo,
                    },
                    {
                        "number": 2,
                        "title": "mock pr",
                        "state": "open",
                        "updated_at": "2026-12-19T00:00:00Z",
                        "html_url": "https://github.com/%s/pull/2" % repo,
                        "pull_request": {},
                    },
                ]
            else:
                self.send_response(404)
                self.end_headers()
                return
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

    def log_message(self, *args):
        pass


class CompetitorRadarBridgeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-radar-bridge-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.session = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        providers = self.state / "providers.json"
        providers.write_text("{}", encoding="utf-8")
        providers.chmod(0o600)

        self.mock = ThreadingHTTPServer(("127.0.0.1", 0), _MockGitHubHandler)
        self.mock.phase = 1
        self.mock.requests = []
        self.mock_thread = threading.Thread(
            target=self.mock.serve_forever, daemon=True)
        self.mock_thread.start()
        self.addCleanup(self.mock.server_close)
        self.addCleanup(self.mock.shutdown)

        self.port = free_port()
        self.log = self.root / "bridge.log"
        env = sanitized_environment()
        env.update({
            "HOME": str(self.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(providers),
            "AGENT_OFFICE_BRIDGE_URL": "http://127.0.0.1:%d" % self.port,
            "AO_PR_WATCH_AUTOPOLL": "0",
            "AO_RADAR_GITHUB_API": "http://127.0.0.1:%d" % self.mock.server_port,
            "GITHUB_TOKEN": "",
            "GH_TOKEN": "",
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
                status, _payload, _headers = self.request(
                    "/health", session=False, origin=None)
                if status == 200:
                    break
            except Exception:
                pass
            time.sleep(0.05)
        else:
            self.fail("bridge did not start: " +
                      self.log.read_text(encoding="utf-8", errors="replace")[-800:])

    def tearDown(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)

    def request(self, path, method="GET", body=None, session=True,
                origin=DEFAULT_ORIGIN, headers=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req_headers = {"Content-Type": "application/json"}
        if session:
            req_headers["X-Agent-Office-Session"] = self.session
        if origin:
            req_headers["Origin"] = origin
        if headers:
            req_headers.update(headers)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        try:
            conn.request(method, path, body=data, headers=req_headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else None
            return resp.status, payload, dict(resp.getheaders())
        finally:
            conn.close()

    def test_real_bridge_radar_routes_collect_and_diff(self):
        today = time.strftime("%Y-%m-%d", time.gmtime())
        report_id = "radar-" + today
        status, _, _ = self.request("/extensions/radar", session=False)
        self.assertEqual(status, 401)

        status, state, _ = self.request("/extensions/radar")
        self.assertEqual(status, 200, state)
        radar = state["radar"]
        self.assertEqual(radar["competitors"][0]["id"], "orca")
        self.assertIsNone(radar["latestReport"])
        self.assertFalse(any(path.startswith("/repos/")
                             for path in self.mock.requests))

        status, first, _ = self.request(
            "/extensions/radar/refresh", "POST", {})
        self.assertEqual(status, 200, first)
        report = first["report"]
        self.assertEqual(report["id"], report_id)
        self.assertTrue(report["matrixBaseline"])
        self.assertEqual(report["summary"]["competitors"], 5)
        self.assertIn("https://github.com/stablyai/orca/releases/tag/v1.1",
                      report["markdown"])
        self.assertIn("https://github.com/stablyai/orca/commit/abc0001",
                      report["markdown"])
        self.assertNotIn("/issues/1", report["markdown"])
        self.assertNotIn("/pull/2", report["markdown"])
        self.assertIn("没有可用工作区", report["runError"])
        self.assertEqual(report["runId"], "")
        self.assertEqual(first["radar"]["latestReport"]["id"], report_id)

        state_file = self.state / competitor_radar.STATE_FILENAME
        self.assertEqual(state_file.stat().st_mode & 0o777, 0o600)

        status, matrix, _ = self.request(
            "/extensions/radar/matrix", "POST", {
                "changes": [{
                    "competitorId": "cline",
                    "capabilityId": "mcp_plugins",
                    "status": "partial",
                    "evidence": "https://github.com/cline/cline",
                }]})
        self.assertEqual(status, 200, matrix)
        self.assertEqual(matrix["updated"], 1)

        self.mock.phase = 2
        status, second, _ = self.request(
            "/extensions/radar/refresh", "POST", {})
        self.assertEqual(status, 200, second)
        report2 = second["report"]
        self.assertFalse(report2["matrixBaseline"])
        self.assertIn("Stars 110（+5）", report2["markdown"])
        self.assertIn(
            "[v1.2](https://github.com/stablyai/orca/releases/tag/v1.2)",
            report2["markdown"])
        self.assertIn(
            "Cline · MCP / 插件生态：未知 → 部分支持", report2["markdown"])

        status, stored, _ = self.request(
            "/extensions/radar/reports/" + report_id)
        self.assertEqual(status, 200, stored)
        self.assertIn("竞品观察雷达日报 · " + today,
                      stored["report"]["markdown"])

        status, bad, _ = self.request(
            "/extensions/radar/matrix", "POST",
            {"changes": [{"competitorId": "orca",
                          "capabilityId": "unknown_cap",
                          "status": "yes"}]})
        self.assertEqual(status, 400, bad)
        self.assertEqual(bad["code"], "bad_matrix")


if __name__ == "__main__":
    unittest.main()
