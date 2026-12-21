#!/usr/bin/env python3
"""Real-bridge route checks for the v1.94 worktree board and race API."""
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

import agentdb  # noqa: E402

BRIDGE = ROOT / "bridge.py"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"

FAKE_CLAUDE = """#!/usr/bin/env python3
import json, os, sys

if "--version" in sys.argv[1:]:
    print("fake-claude 1.0")
    sys.exit(0)
if sys.argv[1:3] == ["auth", "status"]:
    print(json.dumps({"loggedIn": True}))
    sys.exit(0)

with open(os.path.join(os.getcwd(), "race-claude.txt"), "w", encoding="utf-8") as fh:
    fh.write("race worker output\\n")
print("race-claude worker done", flush=True)
sys.exit(0)
"""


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


def wait_for(predicate, timeout=30.0, interval=0.2):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(interval)
    return predicate()


class WorkbenchRoutesBridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-workbench-routes-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.bin_dir = self.root / "bin"
        self.bin_dir.mkdir()
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self._make_git_repo(self.repo)

        fake_claude = self.bin_dir / "claude"
        fake_claude.write_text(FAKE_CLAUDE, encoding="utf-8")
        fake_claude.chmod(0o755)

        self.session = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        self.providers = self.state / "providers.json"
        self.providers.write_text("{}", encoding="utf-8")
        self.providers.chmod(0o600)
        # Pre-create agentdb in WAL mode so concurrent race runners do not
        # race on PRAGMA journal_mode=WAL from a brand-new database.
        conn = agentdb.connect(agentdb.default_db_path(self.state))
        agentdb.init_schema(conn)
        conn.close()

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
            "ANTHROPIC_API_KEY": "sk-ant-workbench-routes-fake",
            "PATH": str(self.bin_dir) + os.pathsep + "/usr/bin:/bin",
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

    def tearDown(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self._kill_runners()
        self.tmp.cleanup()

    @staticmethod
    def _make_git_repo(repo):
        (repo / "README.md").write_text("# Workbench routes E2E\n", encoding="utf-8")
        commands = [
            ["git", "-C", str(repo), "init", "-q"],
            ["git", "-C", str(repo), "config", "user.name", "Agent Office Test"],
            ["git", "-C", str(repo), "config", "user.email", "test@example.test"],
            ["git", "-C", str(repo), "add", "-A"],
            ["git", "-C", str(repo), "commit", "-qm", "base"],
        ]
        for cmd in commands:
            subprocess.run(cmd, check=True, capture_output=True)

    def _kill_runners(self):
        state_path = self.state / "code-workspaces.json"
        try:
            data = json.loads(state_path.read_text(encoding="utf-8"))
        except Exception:
            return
        for run in data.get("runs") or []:
            if not isinstance(run, dict):
                continue
            try:
                pid = int(run.get("pid") or 0)
            except (TypeError, ValueError):
                continue
            if pid <= 1:
                continue
            try:
                info = subprocess.run(
                    ["ps", "-p", str(pid), "-o", "command="],
                    capture_output=True, text=True, timeout=4)
            except Exception:
                continue
            if info.returncode != 0 or str(self.state) not in info.stdout:
                continue
            try:
                os.kill(pid, 15)
            except OSError:
                pass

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

    def test_workbench_routes_and_race_flow(self):
        status, _, _ = self.request(
            "/extensions/workbench/worktrees", session=False)
        self.assertEqual(status, 401)

        status, empty, _ = self.request("/extensions/workbench/worktrees")
        self.assertEqual(status, 200)
        self.assertTrue(empty["ok"])
        self.assertEqual(empty["cards"], [])
        self.assertEqual(empty["count"], 0)
        self.assertIn("generatedAt", empty)

        status, bad_limit, _ = self.request(
            "/extensions/workbench/worktrees?limit=abc")
        self.assertEqual(status, 400)
        self.assertEqual(bad_limit["code"], "bad_limit")
        self.assertIn("limit", bad_limit["error"])

        status, missing, _ = self.request("/extensions/workbench/missing")
        self.assertEqual(status, 404)
        self.assertEqual(missing["code"], "not_found")

        status, method_denied, _ = self.request(
            "/extensions/workbench/worktrees", "POST", {})
        self.assertEqual(status, 405)
        self.assertEqual(method_denied["code"], "method_not_allowed")

        status, race_denied, _ = self.request("/extensions/workbench/race")
        self.assertEqual(status, 405)
        self.assertEqual(race_denied["code"], "method_not_allowed")

        status, created, _ = self.request("/code/workspaces", "POST", {
            "path": str(self.repo), "name": "工作树路由测试仓库",
        })
        self.assertEqual(status, 201, created)
        workspace_id = (created.get("workspace") or {}).get("id")
        self.assertTrue(workspace_id)

        status, after_workspace, _ = self.request(
            "/extensions/workbench/worktrees")
        self.assertEqual(status, 200)
        self.assertEqual(after_workspace["cards"], [])
        self.assertEqual(after_workspace["count"], 0)

        status, one_agent, _ = self.request(
            "/extensions/workbench/race", "POST", {
                "workspaceId": workspace_id,
                "prompt": "写 race-claude.txt",
                "agents": [{"agentKind": "claude"}],
            })
        self.assertEqual(status, 400)
        self.assertEqual(one_agent["code"], "bad_race_agents")

        status, unknown_ws, _ = self.request(
            "/extensions/workbench/race", "POST", {
                "workspaceId": "ws-missing",
                "prompt": "写 race-claude.txt",
                "agents": [
                    {"agentKind": "claude", "permissionMode": "supervised"},
                    {"agentKind": "claude", "permissionMode": "auto-edits"},
                ],
            })
        self.assertEqual(status, 404)
        self.assertEqual(unknown_ws["code"], "workspace_not_found")

        status, raced, _ = self.request(
            "/extensions/workbench/race", "POST", {
                "workspaceId": workspace_id,
                "prompt": "同题竞速：写入 race-claude.txt",
                "agents": [
                    {"agentKind": "claude", "permissionMode": "supervised"},
                    {"agentKind": "claude", "permissionMode": "auto-edits"},
                ],
            })
        self.assertEqual(status, 201, raced)
        self.assertTrue(raced["ok"])
        self.assertEqual(raced["count"], 2)
        items = raced.get("items") or []
        self.assertEqual(len(items), 2)
        for item in items:
            self.assertEqual(item["agentKind"], "claude")
            self.assertEqual(item["error"], "")
            self.assertTrue(item["taskId"])
            self.assertTrue(item["dispatchId"])
            self.assertTrue(item["codeRunId"])

        def settled_cards():
            code, payload, _ = self.request(
                "/extensions/workbench/worktrees?limit=10")
            if code != 200 or not payload.get("ok"):
                return None
            cards = payload.get("cards") or []
            if len(cards) != 2:
                return None
            for card in cards:
                if not card.get("codeRunId") or not card.get("branch"):
                    return None
                if card.get("status") not in ("review", "done"):
                    return None
            return payload

        payload = wait_for(settled_cards, timeout=45.0)
        self.assertIsNotNone(
            payload,
            "worktrees did not settle with 2 cards: %s" % (
                self.request("/extensions/workbench/worktrees")[1],))
        cards = payload["cards"]
        self.assertEqual(payload["count"], 2)
        self.assertEqual(
            {card["codeRunId"] for card in cards},
            {item["codeRunId"] for item in items})
        branches = [card["branch"] for card in cards]
        self.assertEqual(len(set(branches)), 2, branches)
        for card in cards:
            self.assertEqual(card["workspaceId"], workspace_id)
            self.assertTrue(card["status"])
            self.assertEqual(card["agentKind"], "claude")
            self.assertIn(card["status"], ("review", "done"))

        status, filtered, _ = self.request(
            "/extensions/workbench/worktrees?workspaceId=%s" % workspace_id)
        self.assertEqual(status, 200)
        self.assertEqual(filtered["count"], 2)

        status, other, _ = self.request(
            "/extensions/workbench/worktrees?workspaceId=ws-other")
        self.assertEqual(status, 200)
        self.assertEqual(other["count"], 0)


if __name__ == "__main__":
    unittest.main()
