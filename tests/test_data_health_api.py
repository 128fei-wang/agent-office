#!/usr/bin/env python3
"""Data health browser API and browser_report sanitization tests."""
from __future__ import annotations

import copy
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import health_check  # noqa: E402


BRIDGE = ROOT / "bridge.py"
OPENER = build_opener(ProxyHandler({}))
SENSITIVE_PREFIXES = (
    "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
    "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
    "ARK_", "WORKBUDDY_", "OLLAMA_",
)

FAKE_PROVIDER_SECRET = "ao-provider-api-sentinel-7f3c9a1e5b2d"
FAKE_LOG_SECRET = "ao-log-sentinel-4b2d8e6c1a9f"
FAKE_REMOTE_USER = "ao-remote-user-sentinel"
FAKE_REMOTE_PASSWORD = "ao-remote-pass-sentinel-91ac"
FAKE_QUERY_TOKEN = "ao-query-token-sentinel-2e7b"


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=30.0, interval=0.1, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("%s: %r" % (message, last_error))
    raise AssertionError("timed out waiting for " + message)


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def healthy_orchestration():
    return {
        "version": 1,
        "runs": [],
        "tasks": [],
        "dispatches": [],
        "messages": [],
        "gates": [],
        "handoffs": [],
        "coordinatorBindings": {},
        "next": 1,
    }


def healthy_code_workspaces():
    return {
        "version": 1,
        "workspaces": [],
        "runs": [],
        "setupRuns": {},
    }


def make_git_repo(path):
    path.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env.update({
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_TERMINAL_PROMPT": "0",
    })
    for args in (
            ("init", "-q"),
            ("config", "user.name", "Data Health Test"),
            ("config", "user.email", "health@example.invalid")):
        subprocess.run(
            ["git", "-C", str(path)] + list(args),
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            env=env,
            timeout=20,
        )
    (path / "README.md").write_text("base\n", encoding="utf-8")
    for args in (("add", "-A"), ("commit", "-qm", "base")):
        subprocess.run(
            ["git", "-C", str(path)] + list(args),
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            env=env,
            timeout=20,
        )
    remote = "https://%s:%s@example.invalid/team/private-repo.git?token=%s" % (
        FAKE_REMOTE_USER, FAKE_REMOTE_PASSWORD, FAKE_QUERY_TOKEN)
    subprocess.run(
        ["git", "-C", str(path), "remote", "add", "origin", remote],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        env=env,
        timeout=20,
    )
    return path


def find_check(report, section, check_id):
    return next(
        item for item in report.get(section, {}).get("checks", [])
        if item.get("id") == check_id
    )


def snapshot_tree(root):
    items = {}
    for path in sorted(Path(root).rglob("*")):
        rel = path.relative_to(root).as_posix()
        if path.is_symlink():
            items[rel] = ("symlink", os.readlink(path))
        elif path.is_dir():
            items[rel] = ("dir",)
        else:
            info = path.stat()
            items[rel] = (
                "file", info.st_mtime_ns, info.st_size, path.read_bytes())
    return items


class LocalTCPServer:
    """Count localhost TCP connections without sending any HTTP data."""

    def __init__(self):
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.sock.settimeout(0.1)
        self.port = self.sock.getsockname()[1]
        self.stop_event = threading.Event()
        self.lock = threading.Lock()
        self.connections = 0
        self.thread = threading.Thread(target=self._serve, daemon=True)

    def _serve(self):
        while not self.stop_event.is_set():
            try:
                conn, _addr = self.sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            with self.lock:
                self.connections += 1
            conn.close()

    def count(self):
        with self.lock:
            return self.connections

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, exc_type, exc, traceback):
        self.stop_event.set()
        try:
            self.sock.close()
        except OSError:
            pass
        self.thread.join(timeout=2)


class BrowserReportTest(unittest.TestCase):
    def test_unknown_details_and_sensitive_text_are_removed(self):
        injected_secret = "ao-inline-key-sentinel-1234"
        long_hex = "0123456789abcdef0123456789abcdef"
        report = {
            "generatedAt": "2026-12-16T00:00:00Z",
            "version": "1",
            "overall": "warn",
            "data": {
                "status": "warn",
                "checks": [{
                    "id": "data.state-dir",
                    "status": "warn",
                    "summary": (
                        "中文摘要保留；用户 ao-private-name；"
                        "路径 /Users/ao-user/private/state；"
                        "Windows C:\\Users\\ao-user\\repo；"
                        "file:///tmp/ao-file；"
                        "https://remote-user:remote-pass@example.test/"
                        "org/repo.git?token=query-token；"
                        "ssh://ssh-user:ssh-pass@example.test/"
                        "org/private.git；"
                        "Authorization: Bearer bearer-abcdef123456；"
                        "apiKey=" + injected_secret + "；"
                        "sk-live-secret-1234567890；"
                        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhbGljZSJ9."
                        "signature123456；"
                        "hex " + long_hex + "；" +
                        ("长文本" * 120)
                    ),
                    "details": {
                        "path": "/Users/ao-user/.agent-office",
                        "apiKey": injected_secret,
                        "username": "ao-private-name",
                        "unknown": {"token": "must-not-copy"},
                        "mode": "0700",
                        "counts": {
                            "ok": 1, "total": 1, "mystery": 99,
                        },
                        "providers": [{
                            "id": "p1",
                            "name": "Provider One",
                            "apiKey": FAKE_PROVIDER_SECRET,
                            "baseUrl": "https://u:p@example.test/v1",
                            "path": "/tmp/provider",
                        }],
                        "agents": [{
                            "id": "claude",
                            "name": "Claude Code",
                            "version": "1.2.3",
                            "available": True,
                            "path": "/Users/ao-user/.local/bin/claude",
                        }],
                        "workspaces": [{
                            "id": "ws-1",
                            "name": "Repo /Users/ao-user/private/repo",
                            "path": "C:\\Users\\ao-user\\repo",
                            "remote": "https://u:p@example.test/repo.git",
                            "projectMode": "git",
                            "exists": True,
                        }],
                    },
                }],
                "counts": {"warn": 1, "total": 1},
                "summary": "状态摘要 /Users/ao-user/private/state",
            },
            "sources": {
                "status": "ok",
                "checks": [],
                "counts": {"ok": 0, "total": 0},
                "summary": "数据源摘要",
            },
        }
        original = copy.deepcopy(report)

        result = health_check.browser_report(
            report, max_checks=10, max_text=300)
        serialized = json.dumps(result, ensure_ascii=False)

        self.assertEqual(report, original)
        self.assertEqual(result["overall"], "warn")
        self.assertEqual(result["data"]["summary"], "状态摘要 [redacted]")
        self.assertIn("数据源摘要", result["sources"]["summary"])
        check = result["data"]["checks"][0]
        self.assertIn("中文摘要保留", check["summary"])
        self.assertLessEqual(len(check["summary"]), 300)
        for forbidden in (
                "/Users/ao-user", "/tmp/ao-file", "C:\\Users",
                "file://", "remote-user", "remote-pass", "query-token",
                "ssh-user", "ssh-pass", "eyJhbGci", "signature123456",
                "Authorization", "Bearer", injected_secret,
                "ao-private-name", FAKE_PROVIDER_SECRET, long_hex,
                "must-not-copy",
                "sk-live-secret", "example.test/org/repo",
                ".agent-office"):
            self.assertNotIn(forbidden, serialized)
        details = check["details"]
        self.assertEqual(details["counts"], {"ok": 1, "total": 1})
        self.assertEqual(details["mode"], "0700")
        self.assertNotIn("path", details)
        self.assertNotIn("unknown", details)
        self.assertNotIn("apiKey", details)
        self.assertEqual(
            details["providers"], [{"id": "p1", "name": "Provider One"}])
        self.assertEqual(details["agents"], [{
            "id": "claude", "name": "Claude Code",
            "version": "1.2.3", "available": True,
        }])
        workspace = details["workspaces"][0]
        self.assertEqual(workspace["id"], "ws-1")
        self.assertEqual(workspace["name"], "Repo [redacted]")
        self.assertNotIn("path", workspace)
        self.assertNotIn("remote", workspace)

    def test_secret_value_found_in_report_is_scrubbed_everywhere(self):
        short_secret = "ao-secret-word-only"
        report = {
            "generatedAt": "2026-12-16T00:00:00Z",
            "version": "1",
            "overall": "ok",
            "data": {
                "status": "ok",
                "checks": [{
                    "id": "data.custom",
                    "status": "ok",
                    "summary": "前缀 " + short_secret + " 后缀",
                    "details": {"apiKey": short_secret},
                }],
            },
            "sources": {"status": "ok", "checks": []},
        }
        result = health_check.browser_report(report)
        serialized = json.dumps(result, ensure_ascii=False)
        self.assertNotIn(short_secret, serialized)
        self.assertEqual(
            result["data"]["checks"][0]["summary"],
            "前缀 [redacted] 后缀",
        )

    def test_check_limit_and_text_limit_are_enforced(self):
        statuses = ("ok", "warn", "error", "skip", "ok")
        checks = [{
            "id": "data.check-%d" % index,
            "status": status,
            "summary": "第 %d 项中文摘要" % index + ("内容" * 50),
        } for index, status in enumerate(statuses)]
        report = {
            "generatedAt": "2026-12-16T00:00:00Z",
            "version": "1",
            "overall": "error",
            "data": {
                "status": "error",
                "checks": checks,
                "summary": "数据摘要",
            },
            "sources": {
                "status": "ok",
                "checks": [{
                    "id": "sources.one",
                    "status": "ok",
                    "summary": "源摘要",
                }],
            },
        }

        limited = health_check.browser_report(
            report, max_checks=3, max_text=40)
        section = limited["data"]
        self.assertEqual(len(section["checks"]), 3)
        self.assertEqual(section["status"], "error")
        self.assertEqual(section["counts"], {
            "ok": 2, "warn": 1, "error": 1, "skip": 1, "total": 5,
        })
        self.assertEqual(
            section["checks"][-1]["id"], "data.checks.truncated")
        self.assertIn("截断", section["checks"][-1]["summary"])
        self.assertIn("另有 3 项", section["checks"][-1]["summary"])
        for item in section["checks"]:
            self.assertLessEqual(len(item["summary"]), 40)
        self.assertEqual(len(limited["sources"]["checks"]), 1)

        one = health_check.browser_report(
            report, max_checks=1, max_text=200)
        self.assertEqual(len(one["data"]["checks"]), 1)
        self.assertEqual(one["data"]["checks"][0]["id"], "data.check-0")
        self.assertIn("截断", one["data"]["summary"])
        self.assertIn("另有 4 项", one["data"]["summary"])


class DataHealthApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="ao-data-health-api-")
        cls.root = Path(cls.tmp.name)
        cls.state = cls.root / "state"
        cls.state.mkdir(mode=0o700)
        cls.state.chmod(0o700)
        cls.home = cls.root / "home"
        cls.home.mkdir()
        cls.repo = make_git_repo(cls.root / "ao-repo")
        cls.session = secrets.token_hex(32)
        token_path = cls.state / "browser-session.token"
        token_path.write_text(cls.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        write_json(cls.state / "orchestration.json", healthy_orchestration())
        write_json(
            cls.state / "code-workspaces.json", healthy_code_workspaces())
        providers_path = cls.state / "providers.json"
        write_json(providers_path, {})
        providers_path.chmod(0o600)
        (cls.state / "leak.log").write_text("clean log\n", encoding="utf-8")

        cls.path_bin = cls.root / "bin"
        cls.path_bin.mkdir()
        git_path = shutil.which("git")
        if not git_path:
            raise AssertionError("git is required for bridge health tests")
        os.symlink(git_path, cls.path_bin / "git")

        cls.port = free_port()
        cls.base = "http://127.0.0.1:%d" % cls.port
        env = {
            key: value for key, value in os.environ.items()
            if not key.startswith(SENSITIVE_PREFIXES) and key not in {
                "BRIDGE_TOKEN", "BRIDGE_STATE_DIR", "BRIDGE_STATE",
                "BRIDGE_PROVIDERS", "AGENT_OFFICE_SESSION_TOKEN",
                "AGENT_OFFICE_BRIDGE_URL",
                "AGENT_OFFICE_SESSION_HOST_DIR",
                "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
            }
        }
        env.update({
            "HOME": str(cls.home),
            "PATH": str(cls.path_bin),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_TOKEN": "",
            "AGENT_OFFICE_SESSION_TOKEN": "",
            "BRIDGE_STATE_DIR": str(cls.state),
            "BRIDGE_STATE": str(cls.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(providers_path),
            "AGENT_OFFICE_BRIDGE_URL": cls.base,
            "AO_SESSION_HOST_IDLE_EXIT": "1",
        })
        cls.log_path = cls.root / "bridge.log"
        with cls.log_path.open("ab") as log:
            cls.proc = subprocess.Popen(
                [sys.executable, "-I", str(BRIDGE),
                 "--port", str(cls.port)],
                cwd=str(cls.root),
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
        try:
            wait_until(
                lambda: cls._request("/health", session=None)[0] == 200,
                timeout=30.0,
                message="bridge health",
            )
        except Exception:
            if cls.proc.poll() is None:
                cls.proc.kill()
                cls.proc.wait(timeout=5)
            raise

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, "proc", None) and cls.proc.poll() is None:
            cls.proc.terminate()
            try:
                cls.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.proc.kill()
                cls.proc.wait(timeout=5)
        cls.tmp.cleanup()

    @classmethod
    def _request(cls, path, session=None, timeout=30):
        headers = {
            "Content-Type": "application/json",
            "Origin": "http://127.0.0.1:5173",
        }
        if session is not None:
            headers["X-Agent-Office-Session"] = session
        request = urllib.request.Request(
            cls.base + path, method="GET", headers=headers)
        try:
            with OPENER.open(request, timeout=timeout) as response:
                raw = response.read().decode("utf-8")
                return response.status, json.loads(raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return exc.code, json.loads(raw)

    def setUp(self):
        self._reset_state()

    def _reset_state(self, providers=None, workspaces=None):
        self.state.mkdir(parents=True, exist_ok=True)
        self.state.chmod(0o700)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        write_json(
            self.state / "orchestration.json", healthy_orchestration())
        write_json(
            self.state / "code-workspaces.json",
            workspaces if workspaces is not None else healthy_code_workspaces(),
        )
        providers_path = self.state / "providers.json"
        write_json(providers_path, providers if providers is not None else {})
        providers_path.chmod(0o600)
        (self.state / "leak.log").write_text("clean log\n", encoding="utf-8")

    def test_auth_contract_and_public_health_regression(self):
        status, payload = self._request("/data/health")
        self.assertEqual(status, 401)
        self.assertEqual(payload, {
            "error": "browser session required",
            "code": "unauthorized",
        })

        status, payload = self._request(
            "/data/health", session="wrong-" + self.session)
        self.assertEqual(status, 401)
        self.assertEqual(payload.get("code"), "unauthorized")

        status, payload = self._request(
            "/data/health", session=self.session)
        self.assertEqual(status, 200)
        self.assertTrue(payload.get("ok"))
        self.assertIsInstance(payload.get("report"), dict)
        for key in ("generatedAt", "version", "overall", "data", "sources"):
            self.assertIn(key, payload["report"])

        status, public_health = self._request("/health")
        self.assertEqual(status, 200)
        self.assertTrue(public_health.get("ok"))
        self.assertEqual(public_health.get("service"),
                         "agent-office-bridge")

    def test_healthy_state_returns_ok_structure(self):
        status, payload = self._request(
            "/data/health", session=self.session)
        self.assertEqual(status, 200)
        self.assertTrue(payload.get("ok"))
        report = payload["report"]
        self.assertEqual(report["overall"], "ok")
        self.assertEqual(report["data"]["status"], "ok")
        self.assertEqual(report["sources"]["status"], "ok")
        self.assertTrue(report["data"]["checks"])
        self.assertTrue(report["sources"]["checks"])
        check = find_check(report, "data", "data.orchestration.file")
        self.assertEqual(check["status"], "ok")
        self.assertIn("JSON", check["summary"])

    def test_corrupt_orchestration_returns_200_error_without_content(self):
        marker = "AO-BROKEN-FILE-CONTENT-SENTINEL"
        (self.state / "orchestration.json").write_text(
            '{"runs": [{"note": "' + marker + '"} BROKEN]}',
            encoding="utf-8",
        )
        status, payload = self._request(
            "/data/health", session=self.session)
        self.assertEqual(status, 200)
        self.assertTrue(payload.get("ok"))
        report = payload["report"]
        self.assertEqual(report["overall"], "error")
        check = find_check(report, "data", "data.orchestration.file")
        self.assertEqual(check["status"], "error")
        self.assertIn("orchestration.json", check["summary"])
        self.assertIn("JSON", check["summary"])
        serialized = json.dumps(payload, ensure_ascii=False)
        self.assertNotIn(marker, serialized)
        self.assertNotIn("BROKEN", serialized)
        self.assertNotIn(str(self.state), serialized)
        self.assertNotIn(self.root.name, serialized)

    def test_sensitive_state_is_never_exposed(self):
        providers = {
            "alpha": {
                "name": "Example Provider",
                "apiKey": FAKE_PROVIDER_SECRET,
                "baseUrl": (
                    "http://127.0.0.1:9/v1?token=" + FAKE_QUERY_TOKEN),
            },
        }
        workspaces = {
            "version": 1,
            "workspaces": [{
                "id": "ws-1",
                "name": "Private Workspace",
                "path": str(self.repo),
                "projectMode": "git",
            }],
            "runs": [],
            "setupRuns": {},
        }
        self._reset_state(providers=providers, workspaces=workspaces)
        (self.state / "leak.log").write_text(
            "worker log content " + FAKE_PROVIDER_SECRET +
            " " + FAKE_LOG_SECRET + "\n",
            encoding="utf-8",
        )

        status, payload = self._request(
            "/data/health", session=self.session)
        self.assertEqual(status, 200)
        report = payload["report"]
        self.assertEqual(report["overall"], "error")
        leak_check = find_check(
            report, "data", "data.secrets.leak-scan")
        self.assertEqual(leak_check["status"], "error")
        self.assertIn("疑似泄露", leak_check["summary"])
        self.assertIn("scannedFiles", leak_check["details"])
        self.assertNotIn("leaks", leak_check["details"])

        structure = find_check(
            report, "sources", "sources.providers.structure")
        self.assertEqual(structure["status"], "ok")
        self.assertEqual(structure["details"]["usableKeyCount"], 1)
        self.assertEqual(structure["details"]["placeholderKeyCount"], 0)
        self.assertEqual(
            structure["details"]["providers"][0]["id"], "alpha")

        workspace_check = find_check(
            report, "sources", "sources.workspaces")
        self.assertEqual(workspace_check["status"], "ok")
        self.assertIn("workspace", workspace_check["summary"])
        projected = workspace_check["details"]["workspaces"][0]
        self.assertEqual(projected["id"], "ws-1")
        self.assertNotIn("path", projected)

        serialized = json.dumps(payload, ensure_ascii=False)
        for forbidden in (
                FAKE_PROVIDER_SECRET, FAKE_LOG_SECRET,
                FAKE_REMOTE_USER, FAKE_REMOTE_PASSWORD, FAKE_QUERY_TOKEN,
                self.session, str(self.state), str(self.home),
                self.root.name, str(self.repo), "leak.log",
                "worker log content", "apiKey", "example.invalid",
                "private-repo.git"):
            self.assertNotIn(forbidden, serialized)

    def test_network_query_only_uses_localhost_and_is_opt_in(self):
        with LocalTCPServer() as server:
            providers = {
                "local": {
                    "name": "Local Test",
                    "apiKey": FAKE_PROVIDER_SECRET,
                    "baseUrl": (
                        "http://127.0.0.1:%d/v1?token=%s" % (
                            server.port, FAKE_QUERY_TOKEN)),
                },
            }
            self._reset_state(providers=providers)

            status, default_payload = self._request(
                "/data/health", session=self.session)
            self.assertEqual(status, 200)
            default_check = find_check(
                default_payload["report"], "sources", "sources.network")
            self.assertEqual(default_check["status"], "skip")
            self.assertEqual(server.count(), 0)

            status, true_payload = self._request(
                "/data/health?network=true", session=self.session)
            self.assertEqual(status, 200)
            true_check = find_check(
                true_payload["report"], "sources", "sources.network")
            self.assertEqual(true_check["status"], "ok")
            self.assertIn("TCP", true_check["summary"])
            self.assertGreaterEqual(server.count(), 1)
            count_after_true = server.count()

            status, one_payload = self._request(
                "/data/health?network=1", session=self.session)
            self.assertEqual(status, 200)
            one_check = find_check(
                one_payload["report"], "sources", "sources.network")
            self.assertEqual(one_check["status"], "ok")
            self.assertGreaterEqual(server.count(), count_after_true + 1)
            serialized = json.dumps(one_payload, ensure_ascii=False)
            self.assertNotIn(FAKE_PROVIDER_SECRET, serialized)
            self.assertNotIn(FAKE_QUERY_TOKEN, serialized)

    def test_data_health_does_not_modify_state_files(self):
        providers = {
            "local": {
                "name": "Read Only Test",
                "apiKey": FAKE_PROVIDER_SECRET,
                "baseUrl": "http://127.0.0.1:9/v1",
            },
        }
        self._reset_state(providers=providers)
        backups = self.state / "backups"
        backups.mkdir(exist_ok=True)
        (backups / "snapshot.json").write_text("{}\n", encoding="utf-8")

        before = snapshot_tree(self.state)
        status, payload = self._request(
            "/data/health", session=self.session)
        self.assertEqual(status, 200)
        self.assertTrue(payload.get("ok"))
        after = snapshot_tree(self.state)
        self.assertEqual(before, after)


if __name__ == "__main__":
    unittest.main()
