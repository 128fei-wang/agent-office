#!/usr/bin/env python3
"""PR 看护后端的真实临时 bridge、假 gh 与并发/自动轮询测试。"""
from __future__ import annotations

import http.client
import json
import os
import secrets
import shlex
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "bridge.py"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pr_watch  # noqa: E402


DEFAULT_ORIGIN = "http://127.0.0.1:5173"
SENSITIVE_PREFIXES = (
    "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
    "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
    "ARK_", "WORKBUDDY_", "OLLAMA_",
)


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=12.0, interval=0.05, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001 - 保留最后错误用于断言
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("%s: %r" % (message, last_error))
    raise AssertionError("timed out waiting for " + message)


def healthy_payload(comments=None, reviews=None):
    return {
        "state": "OPEN",
        "mergeable": "MERGEABLE",
        "mergeStateStatus": "CLEAN",
        "reviewDecision": "APPROVED",
        "statusCheckRollup": [
            {
                "__typename": "CheckRun",
                "name": "unit-tests",
                "status": "COMPLETED",
                "conclusion": "SUCCESS",
            },
            {
                "__typename": "StatusContext",
                "context": "ci/build",
                "state": "SUCCESS",
            },
        ],
        "comments": list(comments or []),
        "reviews": list(reviews or []),
        "headRefName": "feature/pr-watch",
    }


def failing_ci_payload(comments=None, reviews=None, *, conflict=False,
                       changes_requested=False):
    return {
        "state": "OPEN",
        "mergeable": "CONFLICTING" if conflict else "MERGEABLE",
        "mergeStateStatus": "DIRTY" if conflict else "CLEAN",
        "reviewDecision": (
            "CHANGES_REQUESTED" if changes_requested else "REVIEW_REQUIRED"),
        "statusCheckRollup": [
            {
                "__typename": "CheckRun",
                "name": "unit-tests",
                "status": "COMPLETED",
                "conclusion": "FAILURE",
            },
            {
                "__typename": "StatusContext",
                "context": "build <b>ci</b>\x07",
                "state": "FAILURE",
            },
            {
                "__typename": "CheckRun",
                "name": "lint",
                "status": "IN_PROGRESS",
                "conclusion": None,
            },
        ],
        "comments": list(comments or []),
        "reviews": list(reviews or []),
        "headRefName": "feature/pr-watch",
    }


def sanitized_environment():
    env = {
        key: value for key, value in os.environ.items()
        if not key.startswith(SENSITIVE_PREFIXES) and
        key not in (
            "BRIDGE_TOKEN", "BRIDGE_STATE_DIR", "BRIDGE_STATE",
            "BRIDGE_PROVIDERS", "BRIDGE_TLS_CERT", "BRIDGE_TLS_KEY",
            "BRIDGE_ALLOW_REMOTE", "AGENT_OFFICE_BRIDGE_URL",
            "AGENT_OFFICE_SESSION_HOST_DIR",
            "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
            "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN",
            "AO_GH_BIN", "AO_PR_WATCH_AUTOPOLL", "AO_PR_WATCH_INTERVAL",
        ) and
        not key.startswith(("GIT_AUTHOR_", "GIT_COMMITTER_")) and
        key != "EMAIL"
    }
    return env


class BridgeHarness:
    """隔离 state/HOME/PATH/端口的真实 bridge 进程。"""

    def __init__(self, extra_env=None, include_fake_in_path=True):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-pr-watch-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.fixtures = self.root / "fixtures"
        self.fixtures.mkdir()
        self.fake_bin = self.fixtures / "bin"
        self.fake_bin.mkdir()
        self.empty_bin = self.root / "empty-bin"
        self.empty_bin.mkdir()
        self.fixture_path = self.fixtures / "gh-fixture.json"
        self.fixture_path.write_text("{}", encoding="utf-8")
        self._fixture_lock = threading.RLock()
        self.session = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        self.providers_path = self.state / "providers.json"
        self.providers_path.write_text("{}", encoding="utf-8")
        self.providers_path.chmod(0o600)
        self.port = free_port()
        self.base = "http://127.0.0.1:%d" % self.port
        self.log_path = self.root / "bridge.log"
        self.pr_create_url = (
            "https://github.com/acme/demo/pull/123")
        self.fake_gh = self.fake_bin / "gh"
        self.fake_gh.write_text(
            self._fake_gh_source(self.fixture_path, self.pr_create_url),
            encoding="utf-8",
        )
        self.fake_gh.chmod(0o755)

        base_env = sanitized_environment()
        original_path = base_env.get("PATH") or "/usr/bin:/bin"
        if include_fake_in_path:
            path_value = str(self.fake_bin) + os.pathsep + original_path
        else:
            path_value = str(self.empty_bin)
        self.git_env = dict(base_env)
        self.git_env.update({
            "HOME": str(self.home),
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_TERMINAL_PROMPT": "0",
            "LC_ALL": "C",
            "LANG": "C",
        })
        self.env = dict(base_env)
        self.env.update({
            "HOME": str(self.home),
            "PATH": path_value,
            "PYTHONDONTWRITEBYTECODE": "1",
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_TERMINAL_PROMPT": "0",
            "LC_ALL": "C",
            "LANG": "C",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.providers_path),
            "AGENT_OFFICE_BRIDGE_URL": self.base,
            "AGENT_OFFICE_SESSION_HOST_DIR": str(self.state / "session-host"),
            "AO_RUNNER_HEARTBEAT_SEC": "0.2",
            "AO_SESSION_HOST_IDLE_EXIT": "1",
            "AO_GH_BIN": str(self.fake_gh),
            "AO_PR_WATCH_AUTOPOLL": "0",
        })
        self.env.update(extra_env or {})
        self.proc = None

    @staticmethod
    def _fake_gh_source(fixture_path, pr_create_url):
        return (
            "#!" + sys.executable + "\n"
            "import json, os, sys, time\n"
            "FIXTURE = " + repr(str(fixture_path)) + "\n"
            "PR_CREATE_URL = " + repr(pr_create_url) + "\n"
            "args = sys.argv[1:]\n"
            "if len(args) >= 2 and args[0] == 'pr' and args[1] == 'create':\n"
            "    sys.stdout.write(PR_CREATE_URL + '\\n')\n"
            "    sys.exit(0)\n"
            "if not (len(args) >= 3 and args[0] == 'pr' and args[1] == 'view'):\n"
            "    sys.stderr.write('unexpected gh invocation\\n')\n"
            "    sys.exit(2)\n"
            "url = args[2]\n"
            "try:\n"
            "    with open(FIXTURE, encoding='utf-8') as handle:\n"
            "        data = json.load(handle)\n"
            "except Exception:\n"
            "    data = {}\n"
            "item = data.get(url) or data.get('*') or {}\n"
            "delay = float(item.get('delay') or 0)\n"
            "if delay:\n"
            "    time.sleep(delay)\n"
            "if item.get('raw_stdout') is not None:\n"
            "    sys.stdout.write(str(item.get('raw_stdout')))\n"
            "    sys.exit(int(item.get('exit') or 0))\n"
            "if item.get('exit'):\n"
            "    sys.stderr.write(str(item.get('stderr') or ''))\n"
            "    sys.exit(int(item.get('exit')))\n"
            "payload = item.get('payload')\n"
            "if payload is None:\n"
            "    payload = {\n"
            "        'state': 'OPEN', 'mergeable': 'MERGEABLE',\n"
            "        'mergeStateStatus': 'CLEAN',\n"
            "        'reviewDecision': 'APPROVED',\n"
            "        'statusCheckRollup': [], 'comments': [], 'reviews': [],\n"
            "        'headRefName': 'feature/pr-watch',\n"
            "    }\n"
            "json.dump(payload, sys.stdout)\n"
        )

    def start(self):
        with self.log_path.open("ab") as log_handle:
            self.proc = subprocess.Popen(
                [sys.executable, "-I", str(BRIDGE),
                 "--port", str(self.port)],
                cwd=str(self.root),
                env=self.env,
                stdout=log_handle,
                stderr=subprocess.STDOUT,
            )

        def healthy():
            status, _payload, _headers = self.request_full(
                "/health", session=False, origin=None, timeout=1.0)
            return status == 200

        try:
            wait_until(healthy, timeout=30.0, message="bridge health")
        except Exception:
            self.stop()
            self.cleanup()
            raise
        return self

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)

    def cleanup(self):
        # Session-host helper processes can release their temp directory a
        # few milliseconds after the bridge exits; retry briefly before
        # giving up so cleanup races do not fail the suite.
        for _ in range(30):
            try:
                self.tmp.cleanup()
                return
            except OSError:
                time.sleep(0.1)
        shutil.rmtree(self.root, ignore_errors=True)

    def close(self):
        self.stop()
        self.cleanup()

    def log_text(self):
        try:
            return self.log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""

    def state_text(self):
        try:
            return (self.state / "pr-watches.json").read_text(
                encoding="utf-8")
        except OSError:
            return ""

    def orchestration_text(self):
        try:
            return (self.state / "orchestration.json").read_text(
                encoding="utf-8")
        except OSError:
            return ""

    def request_full(self, path, method="GET", body=None, session=True,
                     origin=DEFAULT_ORIGIN, headers=None, timeout=20,
                     raw_body=None):
        data = raw_body
        if data is None and body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        request_headers = {"Content-Type": "application/json"}
        if origin is not None:
            request_headers["Origin"] = origin
        if session is True:
            request_headers["X-Agent-Office-Session"] = self.session
        elif isinstance(session, str) and session:
            request_headers["X-Agent-Office-Session"] = session
        request_headers.update(headers or {})
        conn = http.client.HTTPConnection(
            "127.0.0.1", self.port, timeout=timeout)
        try:
            conn.request(method, path, body=data, headers=request_headers)
            response = conn.getresponse()
            raw = response.read()
            response_headers = {
                key.lower(): value
                for key, value in response.getheaders()
            }
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else None
            except (ValueError, UnicodeDecodeError):
                payload = raw.decode("utf-8", errors="replace")
            return response.status, payload, response_headers
        finally:
            conn.close()

    def api(self, path, method="GET", body=None, **kwargs):
        status, payload, _headers = self.request_full(
            path, method=method, body=body, **kwargs)
        return status, payload

    def set_gh(self, pr_url, spec):
        with self._fixture_lock:
            try:
                data = json.loads(self.fixture_path.read_text("utf-8"))
                if not isinstance(data, dict):
                    data = {}
            except (OSError, ValueError):
                data = {}
            data[pr_url] = spec
            tmp = self.fixture_path.with_name(
                ".gh-fixture-%s.json" % uuid.uuid4().hex)
            tmp.write_text(json.dumps(data, ensure_ascii=False), "utf-8")
            os.replace(tmp, self.fixture_path)

    def git(self, cwd, *args, check=True, timeout=30):
        result = subprocess.run(
            ["git", "-C", str(cwd)] + list(args),
            env=self.git_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
        if check and result.returncode != 0:
            raise AssertionError(
                "git %s failed (%d): %s" % (
                    " ".join(args), result.returncode,
                    (result.stderr or result.stdout).strip()))
        return result

    def make_repo_with_remote(self, label):
        base = self.fixtures / (
            "%s-%s" % (label, secrets.token_hex(4)))
        base.mkdir(parents=True)
        remote = base / "remote.git"
        result = subprocess.run(
            ["git", "init", "-q", "--bare", str(remote)],
            env=self.git_env,
            capture_output=True,
            text=True,
            timeout=30,
        )
        if result.returncode != 0:
            raise AssertionError(result.stderr or result.stdout)
        repo = base / "repo"
        repo.mkdir()
        self.git(repo, "init", "-q")
        self.git(repo, "checkout", "-qb", "main")
        self.git(repo, "config", "user.name", "PR Watch Test")
        self.git(repo, "config", "user.email",
                 "pr-watch@example.test")
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        self.git(repo, "add", "-A")
        self.git(repo, "commit", "-qm", "base")
        self.git(repo, "remote", "add", "origin", str(remote))
        self.git(repo, "push", "-qu", "origin", "main")
        return repo.resolve(), remote.resolve()

    def make_coordinator_script(self, label):
        script = self.fixtures / ("%s-%s.py" % (
            label, secrets.token_hex(4)))
        log_path = self.fixtures / ("%s-%s.jsonl" % (
            label, secrets.token_hex(4)))
        script.write_text(
            "import json, os\n"
            "LOG = %r\n" % str(log_path) +
            "prompt = os.environ.get('AGENT_OFFICE_PROMPT', '')\n"
            "with open(LOG, 'a', encoding='utf-8') as handle:\n"
            "    handle.write(json.dumps({'prompt': prompt}, "
            "ensure_ascii=False) + '\\n')\n",
            encoding="utf-8",
        )
        command = "%s %s" % (
            shlex.quote(sys.executable), shlex.quote(str(script)))
        return command, log_path

    @staticmethod
    def read_coordinator_prompts(log_path):
        prompts = []
        try:
            lines = Path(log_path).read_text(
                encoding="utf-8", errors="replace").splitlines()
        except OSError:
            return prompts
        for line in lines:
            try:
                item = json.loads(line)
            except ValueError:
                continue
            if isinstance(item, dict):
                prompts.append(str(item.get("prompt") or ""))
        return prompts

    def create_run(self, *, coordinator_cmd=None, workspace_id="ws-pr-watch",
                   worker_cmd="true"):
        body = {
            "objective": "PR watch test " + uuid.uuid4().hex[:8],
            "workspaceId": workspace_id,
            "workerCmd": worker_cmd,
            "agentName": "shell",
            "concurrency": 1,
        }
        if coordinator_cmd:
            body["coordinatorCmd"] = coordinator_cmd
            body["coordinatorAgent"] = "pr-watch-test"
        status, payload = self.api("/orchestration/runs", "POST", body)
        if status != 201:
            raise AssertionError("create run failed: %r" % (payload,))
        return payload["run"]

    def wait_coordinator_idle(self, run_id, min_turns=1, timeout=15):
        def idle():
            status, payload = self.api(
                "/orchestration/runs/%s" % run_id, timeout=5)
            if status != 200:
                return None
            run = payload.get("run") or {}
            if (run.get("coordinatorStatus") == "idle" and
                    int(run.get("coordinatorTurns") or 0) >= min_turns):
                return run
            return None
        return wait_until(
            idle, timeout=timeout, interval=0.05,
            message="coordinator idle for " + run_id)

    def create_active_run(self, coordinator_cmd="true"):
        run = self.create_run(coordinator_cmd=coordinator_cmd)
        self.wait_coordinator_idle(run["id"])
        return run

    def create_watch(self, run_id, pr_url, code_run_id=None):
        body = {"runId": run_id, "prUrl": pr_url}
        if code_run_id:
            body["codeRunId"] = code_run_id
        status, payload = self.api("/pr-watches", "POST", body)
        if status != 201:
            raise AssertionError("create watch failed: %r" % (payload,))
        return payload["watch"]

    def watch_messages(self, run_id, watch_id):
        status, payload = self.api(
            "/orchestration/runs/%s/queue" % run_id, timeout=10)
        if status != 200:
            raise AssertionError("queue read failed: %r" % (payload,))
        prefix = "prwatch:%s:" % watch_id
        return [
            row for row in (payload.get("queue") or [])
            if str(row.get("requestId") or "").startswith(prefix)
        ]

    def wait_watch_messages(self, run_id, watch_id, count=1, timeout=12):
        def enough():
            rows = self.watch_messages(run_id, watch_id)
            return rows if len(rows) >= count else None
        return wait_until(
            enough, timeout=timeout, interval=0.1,
            message="%d pr-watch queue message(s)" % count)

    def wait_dispatch(self, run_id, dispatch_id, timeout=30):
        def settled():
            status, payload = self.api(
                "/orchestration/runs/%s?diff=0" % run_id, timeout=10)
            if status != 200:
                return None
            row = next(
                (item for item in (payload.get("dispatches") or [])
                 if item.get("id") == dispatch_id),
                None,
            )
            if row and row.get("status") in (
                    "completed", "failed", "stopped", "superseded"):
                return row
            return None
        return wait_until(
            settled, timeout=timeout, interval=0.1,
            message="dispatch " + dispatch_id)


class PrWatchBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.harness = BridgeHarness().start()
        cls.fake_secret = (
            "sk-pr-watch-secret-" + secrets.token_hex(12))
        cls.comment_body_sentinel = (
            "COMMENT-BODY-SENTINEL-" + secrets.token_hex(8))
        cls.review_body_sentinel = (
            "REVIEW-BODY-SENTINEL-" + secrets.token_hex(8))
        cls.url_counter = 900

    @classmethod
    def tearDownClass(cls):
        cls.harness.close()

    @classmethod
    def unique_pr(cls):
        cls.url_counter += 1
        return "https://github.com/acme/demo/pull/%d" % cls.url_counter

    def assert_api_error(self, result, status, code):
        actual_status, payload = result
        self.assertEqual(actual_status, status, payload)
        self.assertIsInstance(payload, dict, payload)
        self.assertEqual(payload.get("code"), code, payload)
        self.assertTrue(payload.get("error"), payload)
        return payload

    def test_01_auth_validation_crud_and_cors(self):
        h = self.harness
        expected_unauthorized = {
            "error": "browser session required",
            "code": "unauthorized",
        }
        cases = (
            ("GET", "/pr-watches", None),
            ("GET", "/pr-watches/pw-1234567890ab", None),
            ("POST", "/pr-watches", {}),
            ("POST", "/pr-watches/pw-1234567890ab/toggle",
             {"enabled": True}),
            ("POST", "/pr-watches/pw-1234567890ab/check", {}),
            ("DELETE", "/pr-watches/pw-1234567890ab", None),
        )
        for method, path, body in cases:
            status, payload = h.api(
                path, method=method, body=body, session=False)
            self.assertEqual(status, 401, (method, path, payload))
            self.assertEqual(payload, expected_unauthorized)

        status, _payload, headers = h.request_full(
            "/pr-watches",
            method="OPTIONS",
            session=False,
            origin="http://127.0.0.1:5174",
            headers={
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers":
                    "Content-Type, X-Agent-Office-Session",
            },
        )
        self.assertEqual(status, 204)
        self.assertEqual(
            headers.get("access-control-allow-origin"),
            "http://127.0.0.1:5174",
        )
        self.assertIn("POST", headers.get("access-control-allow-methods", ""))
        self.assertIn(
            "X-Agent-Office-Session",
            headers.get("access-control-allow-headers", ""),
        )

        run = h.create_run()["id"]
        pr_a = self.unique_pr()
        pr_b = self.unique_pr()
        self.assert_api_error(
            h.api("/pr-watches", "POST", {}),
            400, "bad_run_id")
        self.assert_api_error(
            h.api("/pr-watches", "POST", {
                "runId": "../bad", "prUrl": pr_a}),
            400, "bad_run_id")
        self.assert_api_error(
            h.api("/pr-watches", "POST", {
                "runId": "run-missing-xyz", "prUrl": pr_a}),
            404, "not_found")

        removed_run = h.create_run()["id"]
        status, payload = h.api(
            "/orchestration/runs/%s" % removed_run, "DELETE")
        self.assertEqual(status, 200, payload)
        self.assert_api_error(
            h.api("/pr-watches", "POST", {
                "runId": removed_run, "prUrl": pr_a}),
            409, "run_removed")

        bad_urls = [
            "http://github.com/acme/demo/pull/1",
            "https://user:pass@github.com/acme/demo/pull/2",
            "https://github.com/acme/demo/issues/3",
            "https://github.com/acme/demo/pull/4?view=1",
            "https://github.com/acme/demo/pull/4#discussion",
            "https://github.com/acme/demo/pull/4\n",
            "file:///tmp/pull/4",
            "javascript:alert(1)",
            "https://github.com/" + ("a" * 500) + "/demo/pull/5",
        ]
        for bad_url in bad_urls:
            self.assert_api_error(
                h.api("/pr-watches", "POST", {
                    "runId": run, "prUrl": bad_url}),
                400, "bad_pr_url")

        status, created = h.api(
            "/pr-watches", "POST", {"runId": run, "prUrl": pr_a})
        self.assertEqual(status, 201, created)
        first = created["watch"]
        self.assertRegex(first["id"], r"^pw-[0-9a-f]{12}$")
        self.assertEqual(first["runId"], run)
        self.assertEqual(first["codeRunId"], "")
        self.assertEqual(first["prUrl"], pr_a)
        self.assertEqual(first["branch"], "")
        self.assertTrue(first["enabled"])
        self.assertEqual(first["polls"], 0)
        self.assertEqual(first["commentsSeen"], -1)
        self.assertEqual(first["lastStatus"]["checks"]["total"], 0)

        status, duplicate = h.api(
            "/pr-watches", "POST", {"runId": run, "prUrl": pr_a})
        self.assertEqual(status, 200, duplicate)
        self.assertTrue(duplicate.get("existing"))
        self.assertEqual(duplicate["watch"]["id"], first["id"])

        status, created_b = h.api(
            "/pr-watches", "POST", {"runId": run, "prUrl": pr_b})
        self.assertEqual(status, 201, created_b)
        second = created_b["watch"]

        status, listing = h.api(
            "/pr-watches?runId=" + run)
        self.assertEqual(status, 200, listing)
        ids = {row["id"] for row in listing["watches"]}
        self.assertEqual(ids, {first["id"], second["id"]})
        sort_keys = [
            (row["createdAt"], row["id"]) for row in listing["watches"]
        ]
        self.assertEqual(sort_keys, sorted(sort_keys, reverse=True))
        status, other_list = h.api(
            "/pr-watches?runId=run-other")
        self.assertEqual(status, 200, other_list)
        self.assertEqual(other_list["watches"], [])

        status, fetched = h.api("/pr-watches/" + first["id"])
        self.assertEqual(status, 200, fetched)
        self.assertEqual(fetched["watch"]["id"], first["id"])
        self.assert_api_error(
            h.api("/pr-watches/pw-ffffffffffff"),
            404, "not_found")
        self.assert_api_error(
            h.api("/pr-watches/" + first["id"] + "/extra"),
            404, "not_found")

        self.assert_api_error(
            h.api("/pr-watches/%s/toggle" % first["id"], "POST",
                  {"enabled": "false"}),
            400, "bad_enabled")
        self.assert_api_error(
            h.api("/pr-watches/%s/toggle" % first["id"], "POST", {}),
            400, "bad_enabled")
        status, paused = h.api(
            "/pr-watches/%s/toggle" % first["id"], "POST",
            {"enabled": False})
        self.assertEqual(status, 200, paused)
        self.assertFalse(paused["watch"]["enabled"])
        status, resumed = h.api(
            "/pr-watches/%s/toggle" % first["id"], "POST",
            {"enabled": True})
        self.assertEqual(status, 200, resumed)
        self.assertTrue(resumed["watch"]["enabled"])

        status, deleted = h.api(
            "/pr-watches/" + first["id"], "DELETE")
        self.assertEqual(status, 200, deleted)
        self.assertEqual(deleted, {"ok": True, "removed": True})
        self.assert_api_error(
            h.api("/pr-watches/" + first["id"], "DELETE"),
            404, "not_found")
        self.assert_api_error(
            h.api("/pr-watches/" + first["id"]),
            404, "not_found")
        self.assert_api_error(
            h.api("/pr-watches", "DELETE"), 404, "not_found")

    def test_02_healthy_status_persistence_and_history_limit(self):
        h = self.harness
        run = h.create_active_run()
        pr_url = self.unique_pr()
        h.set_gh(pr_url, {"payload": healthy_payload()})
        watch = h.create_watch(run["id"], pr_url)

        status, payload = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["check"]["ok"])
        action = payload["check"]["action"]
        self.assertFalse(action["triggered"])
        self.assertEqual(action["reason"], "no_action")
        observed = payload["check"]["observed"]
        self.assertEqual(observed["state"], "OPEN")
        self.assertEqual(observed["mergeable"], "MERGEABLE")
        self.assertEqual(observed["mergeStateStatus"], "CLEAN")
        self.assertEqual(observed["reviewDecision"], "APPROVED")
        self.assertEqual(observed["checks"], {
            "total": 2, "passing": 2, "failing": 0,
            "pending": 0, "skipped": 0,
        })
        self.assertEqual(observed["commentsCount"], 0)
        self.assertEqual(observed["reviewsCount"], 0)
        updated = payload["watch"]
        self.assertEqual(updated["polls"], 1)
        self.assertEqual(updated["commentsSeen"], 0)
        self.assertEqual(updated["lastActionFingerprint"], "")
        self.assertEqual(updated["lastError"], "")
        self.assertEqual(updated["lastErrorCode"], "")
        self.assertEqual(len(updated["history"]), 1)
        self.assertTrue(updated["history"][0]["ok"])
        self.assertFalse(updated["history"][0]["actionTriggered"])
        self.assertTrue(updated["lastPollAt"])

        state_path = h.state / "pr-watches.json"
        self.assertTrue(state_path.is_file())
        self.assertEqual(stat.S_IMODE(state_path.stat().st_mode), 0o600)
        state_data = json.loads(state_path.read_text("utf-8"))
        self.assertEqual(state_data["version"], 1)
        saved = next(
            row for row in state_data["watches"]
            if row["id"] == watch["id"])
        self.assertEqual(saved["polls"], 1)
        self.assertEqual(saved["lastStatus"]["checks"]["passing"], 2)
        self.assertNotIn("body", json.dumps(saved, ensure_ascii=False))

        for _index in range(21):
            status, _payload = h.api(
                "/pr-watches/%s/check" % watch["id"], "POST", {},
                timeout=10)
            self.assertEqual(status, 200)
        status, fetched = h.api("/pr-watches/" + watch["id"])
        self.assertEqual(status, 200, fetched)
        self.assertEqual(fetched["watch"]["polls"], 22)
        self.assertEqual(len(fetched["watch"]["history"]), 20)
        self.assertEqual(stat.S_IMODE(state_path.stat().st_mode), 0o600)

    def test_03_code_run_binding_and_pr_url_validation(self):
        h = self.harness
        repo, _remote = h.make_repo_with_remote("pr-watch-code")
        status, workspace = h.api("/code/workspaces", "POST", {
            "path": str(repo), "name": "PR Watch Code",
        })
        self.assertEqual(status, 201, workspace)
        workspace_id = workspace["workspace"]["id"]
        run = h.create_run(workspace_id=workspace_id)
        status, task = h.api(
            "/orchestration/runs/%s/tasks" % run["id"], "POST", {
                "title": "Create PR watchable change",
                "spec": "Write watched.txt",
            })
        self.assertEqual(status, 201, task)
        agent_cmd = "printf 'watched change\\n' > watched.txt"
        status, dispatched = h.api(
            "/orchestration/tasks/%s/dispatch" % task["task"]["id"],
            "POST", {"agentCmd": agent_cmd, "agentName": "shell"})
        self.assertEqual(status, 201, dispatched)
        dispatch_id = dispatched["dispatch"]["id"]
        settled = h.wait_dispatch(run["id"], dispatch_id)
        self.assertEqual(settled["status"], "completed", settled)
        code_run_id = settled.get("codeRunId")
        self.assertTrue(code_run_id)

        self.assert_api_error(
            h.api("/pr-watches", "POST", {
                "runId": run["id"], "codeRunId": code_run_id}),
            409, "pr_not_created")
        self.assert_api_error(
            h.api("/pr-watches", "POST", {
                "runId": run["id"], "codeRunId": "cr-missing000"}),
            404, "not_found")

        status, committed = h.api(
            "/code/runs/%s/commit" % code_run_id, "POST", {})
        self.assertEqual(status, 200, committed)
        status, pushed = h.api(
            "/code/runs/%s/push" % code_run_id, "POST", {
                "remote": "origin", "confirm": True,
            })
        self.assertEqual(status, 200, pushed)
        status, opened = h.api(
            "/code/runs/%s/pr" % code_run_id, "POST", {
                "title": "PR Watch integration",
                "body": "test PR only",
            })
        self.assertEqual(status, 200, opened)
        pr_url = opened["url"]
        self.assertEqual(pr_url, h.pr_create_url)
        status, code_run = h.api("/code/runs/" + code_run_id)
        self.assertEqual(status, 200, code_run)
        branch = code_run["run"]["branch"]
        self.assertTrue(branch)

        other_url = "https://github.com/acme/demo/pull/777"
        self.assert_api_error(
            h.api("/pr-watches", "POST", {
                "runId": run["id"],
                "codeRunId": code_run_id,
                "prUrl": other_url,
            }),
            400, "pr_url_mismatch")

        other_run = h.create_run()["id"]
        self.assert_api_error(
            h.api("/pr-watches", "POST", {
                "runId": other_run,
                "codeRunId": code_run_id,
            }),
            409, "code_run_mismatch")

        status, created = h.api("/pr-watches", "POST", {
            "runId": run["id"], "codeRunId": code_run_id,
        })
        self.assertEqual(status, 201, created)
        watch = created["watch"]
        self.assertEqual(watch["prUrl"], pr_url)
        self.assertEqual(watch["branch"], branch)
        self.assertEqual(watch["codeRunId"], code_run_id)

        status, duplicate = h.api("/pr-watches", "POST", {
            "runId": run["id"], "prUrl": pr_url,
        })
        self.assertEqual(status, 200, duplicate)
        self.assertTrue(duplicate.get("existing"))
        self.assertEqual(duplicate["watch"]["id"], watch["id"])

        status, fetched = h.api("/pr-watches/" + watch["id"])
        self.assertEqual(status, 200, fetched)
        self.assertEqual(fetched["watch"]["branch"], branch)

    def test_04_ci_failure_wake_dedupe_recovery_and_privacy(self):
        h = self.harness
        coordinator_cmd, coordinator_log = h.make_coordinator_script(
            "coord-ci")
        run = h.create_active_run(coordinator_cmd)
        pr_url = self.unique_pr()
        comments = [{
            "body": self.comment_body_sentinel + " " + self.fake_secret,
        }]
        reviews = [{
            "body": self.review_body_sentinel + " " + self.fake_secret,
        }]
        h.set_gh(pr_url, {
            "payload": failing_ci_payload(
                comments=comments, reviews=reviews),
        })
        watch = h.create_watch(run["id"], pr_url)

        status, first = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, first)
        self.assertTrue(first["check"]["ok"])
        action = first["check"]["action"]
        self.assertTrue(action["triggered"])
        self.assertEqual(action["reason"], "notified")
        message_id = action["messageId"]
        self.assertTrue(message_id)
        first_fingerprint = action["fingerprint"]
        self.assertRegex(first_fingerprint, r"^[0-9a-f]{16}$")
        observed = first["check"]["observed"]
        self.assertEqual(observed["checks"], {
            "total": 3, "passing": 0, "failing": 2,
            "pending": 1, "skipped": 0,
        })
        failing_names = [row["name"] for row in observed["failingChecks"]]
        self.assertIn("unit-tests", failing_names)
        for name in failing_names:
            self.assertLessEqual(len(name), 120)
            self.assertNotIn("<", name)
            self.assertNotIn("\x07", name)
        self.assertEqual(first["watch"]["commentsSeen"], 1)
        self.assertEqual(first["watch"]["lastActionAt"] != "", True)
        self.assertEqual(
            first["watch"]["lastActionInfo"]["reason"], "notified")
        self.assertEqual(
            first["watch"]["lastActionFingerprint"],
            first_fingerprint,
        )

        rows = h.wait_watch_messages(run["id"], watch["id"], 1)
        self.assertEqual(len(rows), 1)
        queued = rows[0]
        self.assertEqual(queued["target"], "coordinator")
        self.assertEqual(queued["mode"], "queue")
        self.assertEqual(queued["priority"], "high")
        self.assertEqual(queued["createdBy"], "pr-watch")
        self.assertEqual(queued["source"], "pr-watch")
        self.assertRegex(
            queued["requestId"],
            r"^prwatch:%s:[0-9a-f]{16}$" % watch["id"],
        )
        text = queued["text"]
        self.assertIn(pr_url, text)
        self.assertIn("unit-tests", text)
        self.assertIn("build ci", text)
        self.assertIn("不要自动合并 PR", text)
        self.assertIn("Worker", text)
        self.assertIn("push", text)
        self.assertLessEqual(len(text), 4000)
        for forbidden in (
                self.comment_body_sentinel, self.review_body_sentinel,
                self.fake_secret):
            self.assertNotIn(forbidden, text)
            self.assertNotIn(forbidden, json.dumps(first, ensure_ascii=False))

        def coordinator_saw_url():
            prompts = h.read_coordinator_prompts(coordinator_log)
            matches = [prompt for prompt in prompts if pr_url in prompt]
            return matches if matches else None
        prompts = wait_until(
            coordinator_saw_url, timeout=12, interval=0.1,
            message="coordinator prompt with PR URL")
        self.assertTrue(any("PR 看护提醒" in prompt for prompt in prompts))

        status, duplicate = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, duplicate)
        self.assertTrue(duplicate["check"]["ok"])
        self.assertFalse(duplicate["check"]["action"]["triggered"])
        self.assertEqual(
            duplicate["check"]["action"]["reason"], "duplicate")
        self.assertEqual(
            duplicate["watch"]["lastActionFingerprint"],
            first_fingerprint,
        )
        self.assertEqual(
            len(h.watch_messages(run["id"], watch["id"])), 1)

        h.set_gh(pr_url, {"payload": healthy_payload(
            comments=comments, reviews=reviews)})
        status, healthy = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, healthy)
        self.assertEqual(healthy["check"]["action"]["reason"], "no_action")
        self.assertEqual(
            healthy["watch"]["lastActionFingerprint"], "")
        self.assertEqual(healthy["watch"]["commentsSeen"], 1)
        self.assertEqual(healthy["watch"]["lastStatus"]["checks"]["failing"], 0)

        h.set_gh(pr_url, {
            "payload": failing_ci_payload(
                comments=comments, reviews=reviews),
        })
        status, again = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, again)
        self.assertTrue(again["check"]["action"]["triggered"])
        self.assertEqual(again["check"]["action"]["fingerprint"],
                         first_fingerprint)
        rows = h.wait_watch_messages(run["id"], watch["id"], 2)
        self.assertEqual(len(rows), 2)
        self.assertNotEqual(rows[0]["requestId"], rows[1]["requestId"])

        combined = "\n".join((
            h.state_text(),
            h.orchestration_text(),
            h.log_text(),
            json.dumps(first, ensure_ascii=False),
            json.dumps(duplicate, ensure_ascii=False),
            json.dumps(rows, ensure_ascii=False),
        ))
        for forbidden in (
                self.comment_body_sentinel, self.review_body_sentinel,
                self.fake_secret):
            self.assertNotIn(forbidden, combined)

    def test_05_conflicts_changes_requested_and_new_comments(self):
        h = self.harness
        run = h.create_active_run()

        conflict_url = "https://github.com/acme/demo/pull/801"
        h.set_gh(conflict_url, {
            "payload": {
                **healthy_payload(),
                "mergeable": "CONFLICTING",
                "mergeStateStatus": "CLEAN",
                "reviewDecision": "CHANGES_REQUESTED",
            },
        })
        conflict_watch = h.create_watch(run["id"], conflict_url)
        status, payload = h.api(
            "/pr-watches/%s/check" % conflict_watch["id"], "POST", {})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["check"]["action"]["triggered"])
        text = h.watch_messages(
            run["id"], conflict_watch["id"])[0]["text"]
        self.assertIn("合并冲突", text)
        self.assertIn("审阅要求修改", text)

        dirty_url = "https://github.com/acme/demo/pull/802"
        h.set_gh(dirty_url, {
            "payload": {
                **healthy_payload(),
                "mergeable": "MERGEABLE",
                "mergeStateStatus": "DIRTY",
            },
        })
        dirty_watch = h.create_watch(run["id"], dirty_url)
        status, payload = h.api(
            "/pr-watches/%s/check" % dirty_watch["id"], "POST", {})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["check"]["action"]["triggered"])
        self.assertIn(
            "合并冲突",
            h.watch_messages(run["id"], dirty_watch["id"])[0]["text"],
        )

        comments_url = "https://github.com/acme/demo/pull/803"
        initial_comments = [{
            "body": self.comment_body_sentinel + " " + self.fake_secret,
        }]
        initial_reviews = [{
            "body": self.review_body_sentinel + " " + self.fake_secret,
        }]
        h.set_gh(comments_url, {
            "payload": healthy_payload(
                comments=initial_comments, reviews=initial_reviews),
        })
        comment_watch = h.create_watch(run["id"], comments_url)
        status, first = h.api(
            "/pr-watches/%s/check" % comment_watch["id"], "POST", {})
        self.assertEqual(status, 200, first)
        self.assertFalse(first["check"]["action"]["triggered"])
        self.assertEqual(first["check"]["action"]["reason"], "no_action")
        self.assertEqual(first["watch"]["commentsSeen"], 1)
        self.assertEqual(first["watch"]["lastStatus"]["commentsCount"], 1)
        self.assertEqual(first["watch"]["lastStatus"]["reviewsCount"], 1)
        self.assertEqual(
            h.watch_messages(run["id"], comment_watch["id"]), [])

        status, same = h.api(
            "/pr-watches/%s/check" % comment_watch["id"], "POST", {})
        self.assertEqual(status, 200, same)
        self.assertEqual(same["check"]["action"]["reason"], "no_action")
        self.assertEqual(
            h.watch_messages(run["id"], comment_watch["id"]), [])

        more_comments = initial_comments + [
            {"body": "second " + self.comment_body_sentinel +
             " " + self.fake_secret},
            {"body": "third " + self.comment_body_sentinel},
        ]
        more_reviews = initial_reviews + [{"body": self.review_body_sentinel}]
        h.set_gh(comments_url, {
            "payload": healthy_payload(
                comments=more_comments, reviews=more_reviews),
        })
        status, increased = h.api(
            "/pr-watches/%s/check" % comment_watch["id"], "POST", {})
        self.assertEqual(status, 200, increased)
        self.assertTrue(increased["check"]["action"]["triggered"])
        self.assertEqual(increased["watch"]["commentsSeen"], 3)
        self.assertEqual(
            increased["watch"]["lastStatus"]["commentsCount"], 3)
        self.assertEqual(
            increased["watch"]["lastStatus"]["reviewsCount"], 2)
        rows = h.wait_watch_messages(
            run["id"], comment_watch["id"], 1)
        text = rows[0]["text"]
        self.assertIn("新增评论 2 条", text)
        combined = "\n".join((
            text,
            h.state_text(),
            h.orchestration_text(),
            h.log_text(),
            json.dumps(increased, ensure_ascii=False),
        ))
        for forbidden in (
                self.comment_body_sentinel, self.review_body_sentinel,
                self.fake_secret, "second "):
            self.assertNotIn(forbidden, combined)

        status, same_comments = h.api(
            "/pr-watches/%s/check" % comment_watch["id"], "POST", {})
        self.assertEqual(status, 200, same_comments)
        self.assertEqual(
            same_comments["check"]["action"]["reason"], "no_action")
        self.assertEqual(
            len(h.watch_messages(
                run["id"], comment_watch["id"])), 1)

        failing_with_comments = failing_ci_payload(
            comments=more_comments, reviews=more_reviews)
        h.set_gh(comments_url, {"payload": failing_with_comments})
        status, fail_again = h.api(
            "/pr-watches/%s/check" % comment_watch["id"], "POST", {})
        self.assertEqual(status, 200, fail_again)
        self.assertTrue(fail_again["check"]["action"]["triggered"])
        rows = h.wait_watch_messages(
            run["id"], comment_watch["id"], 2)
        self.assertEqual(len(rows), 2)
        status, duplicate_failure = h.api(
            "/pr-watches/%s/check" % comment_watch["id"], "POST", {})
        self.assertEqual(status, 200, duplicate_failure)
        self.assertEqual(
            duplicate_failure["check"]["action"]["reason"], "duplicate")
        self.assertEqual(
            len(h.watch_messages(
                run["id"], comment_watch["id"])), 2)

    def test_06_watch_pause_run_pause_not_coordinator_and_removed(self):
        h = self.harness
        run = h.create_active_run()
        pr_url = "https://github.com/acme/demo/pull/811"
        h.set_gh(pr_url, {"payload": failing_ci_payload()})
        watch = h.create_watch(run["id"], pr_url)

        status, paused = h.api(
            "/pr-watches/%s/toggle" % watch["id"], "POST",
            {"enabled": False})
        self.assertEqual(status, 200, paused)
        status, payload = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["check"]["ok"])
        self.assertFalse(payload["check"]["action"]["triggered"])
        self.assertEqual(
            payload["check"]["action"]["reason"], "watch_paused")
        self.assertEqual(
            payload["watch"]["lastActionFingerprint"], "")
        self.assertEqual(h.watch_messages(run["id"], watch["id"]), [])

        status, resumed = h.api(
            "/pr-watches/%s/toggle" % watch["id"], "POST",
            {"enabled": True})
        self.assertEqual(status, 200, resumed)
        status, notified = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, notified)
        self.assertTrue(notified["check"]["action"]["triggered"])
        self.assertEqual(
            len(h.watch_messages(run["id"], watch["id"])), 1)

        paused_run = h.create_active_run()
        paused_run_url = "https://github.com/acme/demo/pull/812"
        h.set_gh(paused_run_url, {"payload": failing_ci_payload()})
        paused_run_watch = h.create_watch(
            paused_run["id"], paused_run_url)
        status, run_paused = h.api(
            "/orchestration/runs/%s/pause" % paused_run["id"],
            "POST", {})
        self.assertEqual(status, 200, run_paused)
        status, blocked = h.api(
            "/pr-watches/%s/check" % paused_run_watch["id"],
            "POST", {})
        self.assertEqual(status, 200, blocked)
        self.assertFalse(blocked["check"]["action"]["triggered"])
        self.assertEqual(
            blocked["check"]["action"]["reason"], "run_paused")
        self.assertEqual(
            blocked["watch"]["lastActionFingerprint"], "")
        self.assertEqual(
            h.watch_messages(paused_run["id"], paused_run_watch["id"]), [])

        status, run_started = h.api(
            "/orchestration/runs/%s/start" % paused_run["id"],
            "POST", {})
        self.assertEqual(status, 200, run_started)
        status, resumed_run = h.api(
            "/pr-watches/%s/check" % paused_run_watch["id"],
            "POST", {})
        self.assertEqual(status, 200, resumed_run)
        self.assertTrue(resumed_run["check"]["action"]["triggered"])
        self.assertEqual(
            len(h.watch_messages(
                paused_run["id"], paused_run_watch["id"])), 1)

        board_run = h.create_run()["id"]
        board_url = "https://github.com/acme/demo/pull/813"
        h.set_gh(board_url, {"payload": failing_ci_payload()})
        board_watch = h.create_watch(board_run, board_url)
        status, not_coordinator = h.api(
            "/pr-watches/%s/check" % board_watch["id"],
            "POST", {})
        self.assertEqual(status, 200, not_coordinator)
        self.assertFalse(
            not_coordinator["check"]["action"]["triggered"])
        self.assertEqual(
            not_coordinator["check"]["action"]["reason"],
            "run_not_coordinator",
        )
        self.assertEqual(
            h.watch_messages(board_run, board_watch["id"]), [])

        removed_run = h.create_active_run()
        removed_url = "https://github.com/acme/demo/pull/814"
        h.set_gh(removed_url, {"payload": failing_ci_payload()})
        removed_watch = h.create_watch(
            removed_run["id"], removed_url)
        status, removed = h.api(
            "/orchestration/runs/%s" % removed_run["id"],
            "DELETE")
        self.assertEqual(status, 200, removed)
        status, after_removed = h.api(
            "/pr-watches/%s/check" % removed_watch["id"],
            "POST", {})
        self.assertEqual(status, 200, after_removed)
        self.assertTrue(after_removed["check"]["ok"])
        self.assertFalse(
            after_removed["check"]["action"]["triggered"])
        self.assertEqual(
            after_removed["check"]["action"]["reason"], "run_removed")
        self.assertNotIn(
            "prwatch:%s:" % removed_watch["id"],
            h.orchestration_text(),
        )
        status, still_listed = h.api(
            "/pr-watches/" + removed_watch["id"])
        self.assertEqual(status, 200, still_listed)

    def test_07_gh_failures_redaction_and_success_cleanup(self):
        h = self.harness
        run = h.create_active_run()
        pr_url = "https://github.com/acme/demo/pull/821"
        long_stderr = (
            "fatal " + self.fake_secret +
            " https://user:pass@example.test/private " +
            ("x" * 700))
        h.set_gh(pr_url, {"exit": 1, "stderr": long_stderr})
        watch = h.create_watch(run["id"], pr_url)

        status, failed = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, failed)
        self.assertFalse(failed["check"]["ok"])
        self.assertEqual(failed["check"]["code"], "gh_failed")
        self.assertEqual(
            failed["watch"]["lastErrorCode"], "gh_failed")
        self.assertLessEqual(
            len(failed["watch"]["lastError"]), 300)
        self.assertIn("gh_failed", failed["watch"]["lastError"])
        self.assertEqual(failed["watch"]["polls"], 1)
        self.assertEqual(failed["watch"]["commentsSeen"], -1)
        self.assertFalse(failed["check"]["action"]["triggered"])
        self.assertEqual(
            failed["watch"]["lastActionInfo"]["reason"], "gh_failed")
        self.assertEqual(
            h.watch_messages(run["id"], watch["id"]), [])
        self.assertNotIn(
            self.fake_secret, json.dumps(failed, ensure_ascii=False))
        self.assertNotIn("user:pass", failed["watch"]["lastError"])
        self.assertNotIn(
            self.fake_secret, h.state_text())
        self.assertNotIn(
            self.fake_secret, h.log_text())

        h.set_gh(pr_url, {"raw_stdout": "this is not JSON"})
        status, invalid = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, invalid)
        self.assertFalse(invalid["check"]["ok"])
        self.assertEqual(invalid["check"]["code"], "gh_invalid_json")
        self.assertEqual(
            invalid["watch"]["lastErrorCode"], "gh_invalid_json")
        self.assertEqual(invalid["watch"]["polls"], 2)
        self.assertFalse(invalid["check"]["action"]["triggered"])

        h.set_gh(pr_url, {"payload": healthy_payload()})
        status, recovered = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, recovered)
        self.assertTrue(recovered["check"]["ok"])
        self.assertEqual(recovered["watch"]["lastError"], "")
        self.assertEqual(recovered["watch"]["lastErrorCode"], "")
        self.assertEqual(recovered["watch"]["polls"], 3)
        self.assertEqual(recovered["watch"]["commentsSeen"], 0)

        h.set_gh(pr_url, {"payload": failing_ci_payload()})
        status, notified = h.api(
            "/pr-watches/%s/check" % watch["id"], "POST", {})
        self.assertEqual(status, 200, notified)
        self.assertTrue(notified["check"]["action"]["triggered"])
        self.assertEqual(
            len(h.watch_messages(run["id"], watch["id"])), 1)

    def test_08_concurrent_http_checks_single_action(self):
        h = self.harness
        run = h.create_active_run()
        pr_url = "https://github.com/acme/demo/pull/831"
        h.set_gh(pr_url, {
            "delay": 0.3,
            "payload": failing_ci_payload(),
        })
        watch = h.create_watch(run["id"], pr_url)
        barrier = threading.Barrier(3)
        results = [None, None]

        def worker(index):
            barrier.wait(timeout=5)
            results[index] = h.api(
                "/pr-watches/%s/check" % watch["id"],
                "POST", {}, timeout=15)

        threads = [
            threading.Thread(
                target=worker, args=(index,), daemon=True)
            for index in range(2)
        ]
        for thread in threads:
            thread.start()
        barrier.wait(timeout=5)
        for thread in threads:
            thread.join(timeout=15)
            self.assertFalse(thread.is_alive())
        self.assertTrue(all(result is not None for result in results))
        for status, payload in results:
            self.assertEqual(status, 200, payload)
        actions = [payload["check"]["action"] for _s, payload in results]
        self.assertEqual(
            sum(1 for action in actions if action["triggered"]), 1,
            actions,
        )
        self.assertEqual(
            [action["reason"] for action in actions if
             not action["triggered"]],
            ["duplicate"],
        )
        rows = h.wait_watch_messages(run["id"], watch["id"], 1)
        self.assertEqual(len(rows), 1)
        status, fetched = h.api("/pr-watches/" + watch["id"])
        self.assertEqual(status, 200, fetched)
        self.assertEqual(fetched["watch"]["polls"], 2)
        self.assertEqual(len(fetched["watch"]["history"]), 2)
        self.assertEqual(
            sum(
                1 for row in fetched["watch"]["history"]
                if row.get("actionTriggered")
            ),
            1,
        )

    def test_09_gh_missing_returns_honest_error(self):
        missing = self.harness.root / "missing-gh"
        harness = BridgeHarness(
            extra_env={
                "AO_GH_BIN": str(missing),
                "AO_PR_WATCH_AUTOPOLL": "0",
            },
            include_fake_in_path=False,
        ).start()
        try:
            run = harness.create_run()["id"]
            pr_url = "https://github.com/acme/demo/pull/841"
            watch = harness.create_watch(run, pr_url)
            status, payload = harness.api(
                "/pr-watches/%s/check" % watch["id"], "POST", {})
            self.assertEqual(status, 200, payload)
            self.assertFalse(payload["check"]["ok"])
            self.assertEqual(payload["check"]["code"], "gh_missing")
            self.assertEqual(
                payload["watch"]["lastErrorCode"], "gh_missing")
            self.assertIn("gh_missing", payload["watch"]["lastError"])
            self.assertEqual(payload["watch"]["polls"], 1)
            self.assertFalse(payload["check"]["action"]["triggered"])
            self.assertEqual(
                harness.watch_messages(run, watch["id"]), [])
            self.assertNotIn(self.fake_secret, harness.state_text())
        finally:
            harness.close()


class PrWatchAutopollTest(unittest.TestCase):
    def test_autopoll_triggers_without_manual_check_and_stops_cleanly(self):
        # 第一次自动轮询在到期后 ~1s 内发生；之后下一轮间隔 60s，避免门禁加压时
        # 取状态前已跑出第二的 "duplicate" 轮询把 lastActionInfo.reason 覆盖。
        harness = BridgeHarness(extra_env={
            "AO_PR_WATCH_AUTOPOLL": "1",
            "AO_PR_WATCH_INTERVAL": "60",
        }).start()
        try:
            run = harness.create_run(coordinator_cmd="true")["id"]
            pr_url = "https://github.com/acme/demo/pull/851"
            harness.set_gh(pr_url, {"payload": failing_ci_payload()})
            watch = harness.create_watch(run, pr_url)
            rows = harness.wait_watch_messages(
                run, watch["id"], 1, timeout=10)
            self.assertEqual(len(rows), 1)
            self.assertIn(pr_url, rows[0]["text"])
            status, fetched = harness.api("/pr-watches/" + watch["id"])
            self.assertEqual(status, 200, fetched)
            self.assertGreaterEqual(fetched["watch"]["polls"], 1)
            self.assertEqual(
                fetched["watch"]["lastActionInfo"]["reason"], "notified")
        finally:
            harness.stop()
            log_text = harness.log_text()
            self.assertNotIn("ResourceWarning", log_text)
            self.assertNotIn("Exception ignored in", log_text)
            harness.cleanup()

    def test_autopoll_disabled_by_env(self):
        harness = BridgeHarness(extra_env={
            "AO_PR_WATCH_AUTOPOLL": "0",
            "AO_PR_WATCH_INTERVAL": "1",
        }).start()
        try:
            run = harness.create_run()["id"]
            pr_url = "https://github.com/acme/demo/pull/852"
            harness.set_gh(pr_url, {"payload": failing_ci_payload()})
            watch = harness.create_watch(run, pr_url)
            time.sleep(2.1)
            status, fetched = harness.api("/pr-watches/" + watch["id"])
            self.assertEqual(status, 200, fetched)
            self.assertEqual(fetched["watch"]["polls"], 0)
            self.assertEqual(
                harness.watch_messages(run, watch["id"]), [])
        finally:
            harness.close()


class PrWatchHelperTest(unittest.TestCase):
    def test_parse_check_shapes_and_conservative_unknown_pending(self):
        status = pr_watch._parse_payload({
            "state": "OPEN",
            "mergeable": "MERGEABLE",
            "mergeStateStatus": "CLEAN",
            "reviewDecision": "APPROVED",
            "statusCheckRollup": [
                {"__typename": "CheckRun", "name": "pass",
                 "status": "COMPLETED", "conclusion": "SUCCESS"},
                {"__typename": "CheckRun", "name": "skip",
                 "status": "COMPLETED", "conclusion": "SKIPPED"},
                {"__typename": "StatusContext", "context": "neutral",
                 "state": "NEUTRAL"},
                {"__typename": "CheckRun", "name": "running",
                 "status": "IN_PROGRESS", "conclusion": None},
                {"__typename": "CheckRun", "name": "fail",
                 "status": "COMPLETED", "conclusion": "FAILURE"},
                {"__typename": "StatusContext", "context": "error",
                 "state": "ERROR"},
                {"__typename": "CheckRun", "name": "unknown",
                 "status": "MYSTERY", "conclusion": "MYSTERY"},
                {"__typename": "StatusContext", "context": "expected",
                 "state": "EXPECTED"},
            ],
            "comments": [{"body": "never store this"}],
            "reviews": [{"body": "never store this"}],
        })
        self.assertEqual(status["checks"], {
            "total": 8,
            "passing": 1,
            "failing": 2,
            "pending": 3,
            "skipped": 2,
        })
        self.assertEqual(
            [row["name"] for row in status["failingChecks"]],
            ["fail", "error"],
        )
        self.assertEqual(status["commentsCount"], 1)
        self.assertEqual(status["reviewsCount"], 1)
        self.assertNotIn("never store this", json.dumps(status))

    def test_gh_timeout_is_bounded_and_sanitized(self):
        self.assertEqual(pr_watch.GH_TIMEOUT_SECONDS, 30)
        with tempfile.TemporaryDirectory(prefix="ao-pr-watch-timeout-") as tmp:
            root = Path(tmp)
            script = root / "gh"
            script.write_text(
                "#!" + sys.executable + "\nimport time\ntime.sleep(5)\n",
                encoding="utf-8",
            )
            script.chmod(0o755)
            started = time.monotonic()
            ok, payload, code, error = pr_watch._run_gh_command(
                str(script),
                "https://github.com/acme/demo/pull/1",
                root,
                timeout=0.2,
            )
            elapsed = time.monotonic() - started
        self.assertFalse(ok)
        self.assertIsNone(payload)
        self.assertEqual(code, "gh_timeout")
        self.assertIn("gh_timeout", error)
        self.assertLessEqual(len(error), 300)
        self.assertLess(elapsed, 2.5)

    def test_pr_url_and_message_rules(self):
        valid = pr_watch.validate_pr_url(
            "https://github.example.com/acme/demo/pull/42")
        self.assertEqual(
            valid, "https://github.example.com/acme/demo/pull/42")
        for bad in (
                "http://github.com/acme/demo/pull/1",
                "https://user:pass@github.com/acme/demo/pull/1",
                "https://github.com/acme/demo/pull/1?x=1",
                "https://github.com/acme/demo/pull/1#x",
                "javascript:alert(1)",
                "https://github.com/" + ("x" * 500) + "/demo/pull/1"):
            with self.assertRaises(pr_watch.PrWatchError) as ctx:
                pr_watch.validate_pr_url(bad)
            self.assertEqual(ctx.exception.code, "bad_pr_url")

        with tempfile.TemporaryDirectory(prefix="ao-pr-watch-msg-") as tmp:
            store = pr_watch.PrWatchStore(tmp)
            watch = {
                "prUrl": "https://github.com/acme/demo/pull/9",
                "branch": "feature/fix-ci",
            }
            message = store._build_message(
                watch,
                {
                    "checks": {"failing": 2},
                },
                ["unit-tests", "build"],
                True,
                False,
                3,
            )
        self.assertIn("分支：feature/fix-ci", message)
        self.assertIn("失败检查（2）", message)
        self.assertIn("合并冲突", message)
        self.assertIn("新增评论 3 条", message)
        self.assertIn("不要自动合并 PR", message)
        self.assertLessEqual(len(message), 4000)

    def test_redaction_removes_tokens_and_url_credentials(self):
        text = pr_watch.redact_text(
            "token=abc123 Bearer xyz789 "
            "https://user:pass@example.test/a ghp_abcdefgh123456",
            300,
        )
        self.assertNotIn("abc123", text)
        self.assertNotIn("xyz789", text)
        self.assertNotIn("user:pass", text)
        self.assertNotIn("ghp_abcdefgh123456", text)
        self.assertIn("[redacted]", text)


if __name__ == "__main__":
    unittest.main()
