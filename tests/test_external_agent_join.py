#!/usr/bin/env python3
"""Tests for the external Agent connector script (T96-2).

Self-contained: spins up a temporary stub HTTP server on 127.0.0.1 and runs
``external_agent_join.py`` as a subprocess. Does not import T96-1 modules.
"""
from __future__ import annotations

import ast
import importlib.util
import json
import os
import subprocess
import sys
import sysconfig
import tempfile
import threading
import time
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "external_agent_join.py"
TOKEN = "ext-tok-" + "a" * 32
CODE = "ABCD2345"
TASK_ID = "ext-task-000000000001"


class StubState:
    def __init__(self, tasks=None, claim_error=None, unauthorized=False,
                 unauthorized_paths=None, fail_tasks_times=0,
                 poll_interval=0.05, heartbeat_interval=0.5):
        self.lock = threading.Lock()
        self.tasks = list(tasks or [])
        self.claim_error = claim_error
        self.unauthorized = unauthorized
        self.unauthorized_paths = set(unauthorized_paths or ())
        self.fail_tasks_times = int(fail_tasks_times)
        self.poll_interval = poll_interval
        self.heartbeat_interval = heartbeat_interval
        self.claim_payload = None
        self.heartbeats = 0
        self.task_claims = []
        self.results = []
        self.claimed_ids = set()


class StubHandler(BaseHTTPRequestHandler):
    server_version = "AOJoinStub/1.0"

    def log_message(self, fmt, *args):  # noqa: A002
        return

    @property
    def state(self):
        return self.server.state

    def _send_json(self, status, payload):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        try:
            self.wfile.write(raw)
        except OSError:
            pass

    def _read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length > 0 else b""
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return {}

    def _auth_ok(self, path):
        if self.state.unauthorized or path in self.state.unauthorized_paths:
            return False
        header = (self.headers.get("Authorization") or "").strip()
        return header == "Bearer " + TOKEN

    def _reject_unauthorized(self):
        self._send_json(401, {"error": "无效的访问令牌", "code": "unauthorized"})

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/tasks":
            if not self._auth_ok(path):
                self._reject_unauthorized()
                return
            with self.state.lock:
                if self.state.fail_tasks_times > 0:
                    self.state.fail_tasks_times -= 1
                    self._send_json(500, {"error": "服务器内部错误",
                                          "code": "internal_error"})
                    return
                pending = [
                    {"id": row["id"], "title": row["title"],
                     "prompt": row["prompt"]}
                    for row in self.state.tasks
                    if row["id"] not in self.state.claimed_ids
                ]
            self._send_json(200, {"ok": True, "tasks": pending})
            return
        self._send_json(404, {"error": "接口不存在", "code": "not_found"})

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/claim":
            body = self._read_json()
            with self.state.lock:
                self.state.claim_payload = body
                error = self.state.claim_error
            if error is not None:
                status, payload = error
                self._send_json(status, payload)
                return
            self._send_json(200, {
                "ok": True,
                "agent": {
                    "id": "ext-agt-0123456789ab",
                    "name": body.get("name") or "外部 Agent",
                },
                "token": TOKEN,
                "pollInterval": self.state.poll_interval,
                "heartbeatInterval": self.state.heartbeat_interval,
            })
            return
        if path == "/api/heartbeat":
            self._read_json()
            if not self._auth_ok(path):
                self._reject_unauthorized()
                return
            with self.state.lock:
                self.state.heartbeats += 1
            self._send_json(200, {"ok": True,
                                  "agent": {"id": "ext-agt-0123456789ab"}})
            return
        if path.startswith("/api/tasks/") and path.endswith("/claim"):
            self._read_json()
            if not self._auth_ok(path):
                self._reject_unauthorized()
                return
            task_id = urllib.parse.unquote(
                path[len("/api/tasks/"):-len("/claim")])
            with self.state.lock:
                task = next(
                    (row for row in self.state.tasks if row["id"] == task_id),
                    None)
                if task is None:
                    self._send_json(404, {"error": "任务不存在",
                                          "code": "task_not_found"})
                    return
                self.state.task_claims.append(task_id)
                self.state.claimed_ids.add(task_id)
            self._send_json(200, {"ok": True, "task": {
                "id": task["id"], "title": task["title"],
                "prompt": task["prompt"]}})
            return
        if path.startswith("/api/tasks/") and path.endswith("/result"):
            body = self._read_json()
            if not self._auth_ok(path):
                self._reject_unauthorized()
                return
            task_id = urllib.parse.unquote(
                path[len("/api/tasks/"):-len("/result")])
            with self.state.lock:
                self.state.results.append((task_id, body))
            self._send_json(200, {"ok": True, "task": {"id": task_id}})
            return
        self._send_json(404, {"error": "接口不存在", "code": "not_found"})


class StubServer:
    def __init__(self, state):
        self.state = state
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), StubHandler)
        self.httpd.daemon_threads = True
        self.httpd.state = state
        self.thread = threading.Thread(
            target=self.httpd.serve_forever,
            kwargs={"poll_interval": 0.05},
            name="ao-join-stub",
            daemon=True)

    @property
    def base(self):
        host, port = self.httpd.server_address[:2]
        return "http://%s:%d" % (host, port)

    def start(self):
        self.thread.start()
        return self

    def stop(self):
        try:
            self.httpd.shutdown()
        except Exception:
            pass
        try:
            self.httpd.server_close()
        except Exception:
            pass
        self.thread.join(timeout=5)


def _is_stdlib_module(name):
    top = name.split(".")[0]
    if top in getattr(sys, "stdlib_module_names", ()):
        return True
    if top in sys.builtin_module_names:
        return True
    try:
        spec = importlib.util.find_spec(top)
    except (ImportError, ValueError):
        return False
    origin = getattr(spec, "origin", "") or ""
    if origin.startswith(("built-in", "frozen")):
        return True
    stdlib_dir = sysconfig.get_paths()["stdlib"]
    try:
        relative = Path(origin).resolve().relative_to(
            Path(stdlib_dir).resolve())
    except (ValueError, OSError):
        return False
    return not any(part in ("site-packages", "dist-packages")
                   for part in relative.parts)


class ExternalAgentJoinTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-join-test-")
        self.addCleanup(self.tmp.cleanup)

    def start_stub(self, **kwargs):
        self.state = StubState(**kwargs)
        self.stub = StubServer(self.state).start()
        self.addCleanup(self.stub.stop)
        return self.state

    def run_connector(self, *extra, code=CODE, timeout=30):
        args = [
            sys.executable, str(SCRIPT),
            "--base", self.stub.base,
            "--code", code,
        ]
        args.extend(extra)
        started = time.monotonic()
        proc = subprocess.run(
            args, capture_output=True, text=True, timeout=timeout,
            stdin=subprocess.DEVNULL)
        return proc, time.monotonic() - started

    def combined(self, proc):
        return proc.stdout + proc.stderr

    # ------------------------------------------------------ contract
    def test_placeholder_constants_present(self):
        text = SCRIPT.read_text(encoding="utf-8")
        self.assertIn('JOIN_BASE = "__AO_JOIN_BASE__"', text)
        self.assertIn('JOIN_CODE = "__AO_JOIN_CODE__"', text)

    def test_script_imports_only_stdlib(self):
        text = SCRIPT.read_text(encoding="utf-8")
        compile(text, str(SCRIPT), "exec")
        tree = ast.parse(text)
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    imported.add(alias.name.split(".")[0])
            elif isinstance(node, ast.ImportFrom):
                if node.level == 0 and node.module:
                    imported.add(node.module.split(".")[0])
        self.assertTrue(imported)
        for name in sorted(imported):
            self.assertTrue(
                _is_stdlib_module(name), "非标准库 import: %s" % name)

    def test_agent_command_templates_match_contract(self):
        namespace = {"__name__": "external_agent_join_under_test"}
        exec(compile(SCRIPT.read_text(encoding="utf-8"), str(SCRIPT), "exec"),
             namespace)
        self.assertEqual(
            namespace["AGENT_COMMANDS"],
            {
                "claude": 'claude -p "$AGENT_OFFICE_PROMPT"',
                "codex": ('codex exec --sandbox workspace-write '
                          '"$AGENT_OFFICE_PROMPT"'),
                "gemini": ('gemini --prompt "$AGENT_OFFICE_PROMPT" '
                           "--sandbox --approval-mode auto_edit"),
            })

    # -------------------------------------------------------- flows
    def test_once_success_runs_cmd_and_submits_result(self):
        state = self.start_stub(tasks=[{
            "id": TASK_ID, "title": "打印问候", "prompt": "hello ao prompt"}])
        proc, _ = self.run_connector(
            "--name", "朋友 Agent", "--once",
            "--agent", "cmd", "--cmd", 'echo "DONE:$AGENT_OFFICE_PROMPT"',
            "--poll-interval", "0.05", "--heartbeat-interval", "1")
        self.assertEqual(proc.returncode, 0, self.combined(proc))
        self.assertEqual(state.claim_payload.get("code"), CODE)
        self.assertEqual(state.claim_payload.get("name"), "朋友 Agent")
        self.assertEqual(state.claim_payload.get("runtime"),
                         "python-connector")
        self.assertEqual(state.claim_payload.get("skills"), ["cmd"])
        self.assertEqual(state.heartbeats, 1)
        self.assertEqual(state.task_claims, [TASK_ID])
        self.assertEqual(len(state.results), 1)
        result_task_id, result = state.results[0]
        self.assertEqual(result_task_id, TASK_ID)
        self.assertIs(result.get("ok"), True)
        self.assertIn("DONE:", result.get("output", ""))
        self.assertIn("hello ao prompt", result.get("output", ""))
        self.assertEqual(result.get("exitCode"), 0)
        self.assertIsInstance(result.get("durationMs"), int)
        self.assertGreaterEqual(result.get("durationMs", -1), 0)
        self.assertIn("[ao-join] 连接 " + self.stub.base, proc.stdout)
        self.assertIn("[ao-join] 已接入：朋友 Agent", proc.stdout)
        self.assertIn("等待任务…（Ctrl+C 退出）", proc.stdout)
        self.assertIn("[ao-join] 任务完成：打印问候", proc.stdout)
        self.assertNotIn(TOKEN, self.combined(proc))

    def test_once_failure_reports_exit_code_and_stderr(self):
        state = self.start_stub(tasks=[{
            "id": TASK_ID, "title": "会失败", "prompt": "please fail"}])
        proc, _ = self.run_connector(
            "--once", "--agent", "cmd",
            "--cmd", 'echo "boom-stderr" >&2; exit 3')
        self.assertEqual(proc.returncode, 0, self.combined(proc))
        self.assertEqual(len(state.results), 1)
        _, result = state.results[0]
        self.assertIs(result.get("ok"), False)
        self.assertEqual(result.get("exitCode"), 3)
        self.assertIn("boom-stderr", result.get("output", ""))
        self.assertIn("[ao-join] 任务失败：会失败", proc.stdout)
        self.assertNotIn(TOKEN, self.combined(proc))

    def test_once_timeout_reports_timeout(self):
        state = self.start_stub(tasks=[{
            "id": TASK_ID, "title": "会超时", "prompt": "sleep"}])
        proc, elapsed = self.run_connector(
            "--once", "--agent", "cmd", "--cmd", "sleep 5",
            "--timeout", "0.5")
        self.assertEqual(proc.returncode, 0, self.combined(proc))
        self.assertLess(elapsed, 4.0)
        self.assertEqual(len(state.results), 1)
        _, result = state.results[0]
        self.assertIs(result.get("ok"), False)
        self.assertIn("超时", result.get("output", ""))
        self.assertIn("[ao-join] 任务失败：会超时", proc.stdout)

    def test_once_without_tasks_exits_zero(self):
        state = self.start_stub()
        proc, _ = self.run_connector(
            "--once", "--agent", "cmd", "--cmd", 'echo "unused"')
        self.assertEqual(proc.returncode, 0, self.combined(proc))
        self.assertEqual(state.results, [])
        self.assertEqual(state.task_claims, [])
        self.assertIn("[ao-join] 已接入：", proc.stdout)

    def test_claim_failure_prints_error_and_exits_nonzero(self):
        self.start_stub(claim_error=(410, {
            "error": "接入码已使用或已过期，请在 Agent Office 重新生成",
            "code": "invite_unavailable",
        }))
        proc, _ = self.run_connector(
            "--once", "--agent", "cmd", "--cmd", 'echo "hi"')
        self.assertNotEqual(proc.returncode, 0)
        combined = self.combined(proc)
        self.assertIn("[ao-join]", combined)
        self.assertIn("接入码已使用或已过期", combined)
        self.assertNotIn("invite_unavailable", combined)

    def test_unauthorized_heartbeat_exits_one(self):
        state = self.start_stub(
            tasks=[{"id": TASK_ID, "title": "t", "prompt": "p"}],
            unauthorized=True)
        proc, _ = self.run_connector(
            "--once", "--agent", "cmd", "--cmd", 'echo "hi"')
        self.assertEqual(proc.returncode, 1, self.combined(proc))
        combined = self.combined(proc)
        self.assertIn("401", combined)
        self.assertIn("令牌", combined)
        self.assertEqual(state.results, [])

    def test_unauthorized_tasks_exits_one(self):
        state = self.start_stub(
            tasks=[{"id": TASK_ID, "title": "t", "prompt": "p"}],
            unauthorized_paths={"/api/tasks"})
        proc, _ = self.run_connector(
            "--once", "--agent", "cmd", "--cmd", 'echo "hi"')
        self.assertEqual(proc.returncode, 1, self.combined(proc))
        self.assertIn("401", self.combined(proc))
        self.assertEqual(state.results, [])

    def test_transient_5xx_retries_without_crashing(self):
        state = self.start_stub(
            tasks=[{"id": TASK_ID, "title": "重试任务", "prompt": "retry"}],
            fail_tasks_times=1)
        proc, _ = self.run_connector(
            "--once", "--agent", "cmd",
            "--cmd", 'echo "OK:$AGENT_OFFICE_PROMPT"',
            "--poll-interval", "0.05")
        self.assertEqual(proc.returncode, 0, self.combined(proc))
        self.assertIn("获取任务失败（HTTP 500）", proc.stdout)
        self.assertIn("重试", proc.stdout)
        self.assertEqual(len(state.results), 1)
        self.assertIs(state.results[0][1].get("ok"), True)
        self.assertIn("OK:retry", state.results[0][1].get("output", ""))

    def test_cwd_used_and_missing_cwd_falls_back(self):
        state = self.start_stub(tasks=[{
            "id": TASK_ID, "title": "pwd", "prompt": "pwd"}])
        proc, _ = self.run_connector(
            "--once", "--agent", "cmd", "--cmd", "pwd -P",
            "--cwd", os.path.join(self.tmp.name, "no-such-dir"))
        self.assertEqual(proc.returncode, 0, self.combined(proc))
        self.assertIn("回退当前目录", proc.stdout)
        _, result = state.results[0]
        self.assertIs(result.get("ok"), True)
        self.assertEqual(result.get("output", "").strip(),
                         os.path.realpath(os.getcwd()))

    def test_existing_cwd_is_used(self):
        state = self.start_stub(tasks=[{
            "id": TASK_ID, "title": "pwd", "prompt": "pwd"}])
        proc, _ = self.run_connector(
            "--once", "--agent", "cmd", "--cmd", "pwd -P",
            "--cwd", self.tmp.name)
        self.assertEqual(proc.returncode, 0, self.combined(proc))
        self.assertNotIn("回退当前目录", proc.stdout)
        _, result = state.results[0]
        self.assertEqual(result.get("output", "").strip(),
                         os.path.realpath(self.tmp.name))


if __name__ == "__main__":
    unittest.main()
