#!/usr/bin/env python3
"""PrWatch action_observer + ExtensionRuntime review/rework routes."""
from __future__ import annotations

import copy
import http.client
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import extension_runtime  # noqa: E402
import extensions  # noqa: E402
import mcp_runtime  # noqa: E402
import pr_watch  # noqa: E402

BRIDGE = ROOT / "bridge.py"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class FakeWorkspaceError(Exception):
    def __init__(self, message, code="not_found", status=404):
        super().__init__(message)
        self.code = code
        self.status = status


class FakeWorkspaces:
    def __init__(self, runs=None, diff="diff --git a/a.py b/a.py\n"):
        self.runs = copy.deepcopy(runs or {})
        self.diff = diff
        self.continue_calls = []
        self.seq = 0

    def get_run(self, run_id):
        if run_id not in self.runs:
            raise FakeWorkspaceError("run not found", "not_found", 404)
        return copy.deepcopy(self.runs[run_id])

    def get_diff(self, run_id, scope="turn"):
        return {"ok": True, "diff": self.diff, "stats": {}, "truncated": False}

    def continue_run(self, run_id, body=None):
        body = dict(body or {})
        self.continue_calls.append((run_id, body))
        if run_id not in self.runs:
            raise FakeWorkspaceError("run not found", "not_found", 404)
        self.seq += 1
        new_id = "run-new-%d" % self.seq
        parent = self.runs[run_id]
        new_run = {
            "id": new_id,
            "prompt": parent.get("prompt", ""),
            "parentRunId": run_id,
            "continuedBy": "",
            "worktree": parent.get("worktree", ""),
            "branch": parent.get("branch", ""),
            "feedback": body.get("feedback", ""),
        }
        self.runs[new_id] = new_run
        parent["continuedBy"] = new_id
        return {"run": copy.deepcopy(new_run), "parentId": run_id}


def base_runs():
    return {
        "run-root": {
            "id": "run-root",
            "prompt": "实现功能 A",
            "parentRunId": "",
            "continuedBy": "",
            "worktree": "/tmp/wt-a",
            "branch": "ao/a",
            "testOutput": "Ran 1 test\nOK",
            "reviewComments": [],
        },
    }


class FakeProvider:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, provider_id, prompt, **kwargs):
        self.calls.append(dict(kwargs, providerId=provider_id, prompt=prompt))
        if not self.responses:
            raise AssertionError("no fake provider response queued")
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def review_response(verdict="approve", summary="看起来不错"):
    return {
        "text": json.dumps({
            "verdict": verdict,
            "summary": summary,
            "findings": [],
        }, ensure_ascii=False),
        "provider": "p1",
        "model": "fake-model",
        "tokensIn": 11,
        "tokensOut": 7,
    }


class FakeOrchestration:
    def __init__(self):
        self.runs = {
            "run-1": {
                "id": "run-1",
                "mode": "coordinator",
                "coordinatorCmd": "echo coordinator",
                "status": "running",
                "auto": True,
            },
        }
        self.messages = []

    def _run(self, run_id, include_removed=True):
        return self.runs.get(run_id)

    def enqueue_message(self, run_id, body):
        self.messages.append((run_id, dict(body)))
        return {"id": "msg-%d" % len(self.messages), "replayed": False}


def failing_payload():
    return {
        "state": "OPEN",
        "mergeable": "MERGEABLE",
        "mergeStateStatus": "CLEAN",
        "reviewDecision": "REVIEW_REQUIRED",
        "statusCheckRollup": [
            {
                "__typename": "CheckRun",
                "name": "unit-tests",
                "status": "COMPLETED",
                "conclusion": "FAILURE",
            },
        ],
        "comments": [],
        "reviews": [],
        "headRefName": "feature/fix",
    }


def healthy_payload():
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
        ],
        "comments": [],
        "reviews": [],
        "headRefName": "feature/fix",
    }


def fake_runner(payload):
    def runner(command, env, timeout):
        return types.SimpleNamespace(
            returncode=0,
            stdout=json.dumps(payload),
            stderr="",
        )
    return runner


class PrWatchActionObserverTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-pr-watch-observer-")
        self.state = Path(self.tmp.name).resolve()

    def tearDown(self):
        self.tmp.cleanup()

    def make_store(self, observer):
        self.orchestration = FakeOrchestration()
        self.store = pr_watch.PrWatchStore(
            self.state,
            orchestration=self.orchestration,
            action_observer=observer,
        )
        watch, _existing = self.store.create_watch({
            "runId": "run-1",
            "prUrl": "https://github.com/acme/demo/pull/1",
        })
        return watch

    def run_once(self, watch_id, payload):
        return self.store.run_check(
            watch_id,
            gh_bin="/bin/sh",
            runner=fake_runner(payload),
            timeout=2,
        )

    def test_observer_called_once_on_triggered_action_only(self):
        calls = []

        def observer(*args):
            calls.append(args)

        watch = self.make_store(observer)
        result = self.run_once(watch["id"], failing_payload())
        self.assertTrue(result["check"]["ok"])
        action = result["check"]["action"]
        self.assertTrue(action["triggered"])
        self.assertEqual(action["reason"], "notified")
        self.assertEqual(len(calls), 1)
        observed_watch, observed, observed_action = calls[0]
        self.assertEqual(observed_watch["id"], watch["id"])
        self.assertEqual(observed["checks"]["failing"], 1)
        self.assertEqual(
            [row["name"] for row in observed["failingChecks"]],
            ["unit-tests"],
        )
        self.assertIs(observed_action["triggered"], True)
        self.assertEqual(observed_action["reason"], "notified")
        self.assertEqual(
            observed_action["fingerprint"], action["fingerprint"])
        self.assertEqual(observed_action["messageId"], action["messageId"])

        duplicate = self.run_once(watch["id"], failing_payload())
        self.assertFalse(duplicate["check"]["action"]["triggered"])
        self.assertEqual(duplicate["check"]["action"]["reason"], "duplicate")
        self.assertEqual(len(calls), 1)

        healthy = self.run_once(watch["id"], healthy_payload())
        self.assertFalse(healthy["check"]["action"]["triggered"])
        self.assertEqual(healthy["check"]["action"]["reason"], "no_action")
        self.assertEqual(len(calls), 1)

    def test_observer_exception_does_not_affect_run_check(self):
        def observer(*_args):
            raise RuntimeError("observer boom")

        watch = self.make_store(observer)
        result = self.run_once(watch["id"], failing_payload())
        self.assertTrue(result["check"]["ok"])
        self.assertTrue(result["check"]["action"]["triggered"])
        self.assertEqual(result["check"]["action"]["reason"], "notified")
        self.assertEqual(result["watch"]["lastActionInfo"]["reason"], "notified")

    def test_non_callable_observer_is_ignored(self):
        watch = self.make_store("not-callable")
        self.assertIsNone(self.store.action_observer)
        result = self.run_once(watch["id"], failing_payload())
        self.assertTrue(result["check"]["action"]["triggered"])


class FakeHandler:
    def __init__(self):
        self.browser = True
        self.response = None

    def send_json(self, payload, status=200):
        self.response = (payload, status)


class ExtensionRuntimeReworkRoutesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-rework-routes-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.store = extensions.ExtensionStore(self.state, home_dir=self.home)
        self.runtime = mcp_runtime.McpRuntime(self.state)

    def tearDown(self):
        self.tmp.cleanup()

    def make_runtime(self, workspaces, chat_fn=None, ids_fn=None):
        return extension_runtime.ExtensionRuntime(
            self.state,
            self.store,
            runtime=self.runtime,
            workspaces=workspaces,
            provider_chat_fn=chat_fn,
            provider_ids_fn=ids_fn,
        )

    def call(self, ext_runtime, method, path, qs=None, body=None):
        handler = FakeHandler()
        ext_runtime.handle(
            handler, method, path, qs or {}, body,
            redact=lambda value, _secrets: value)
        return handler.response

    def test_review_route_success_and_contracts(self):
        workspaces = FakeWorkspaces(base_runs())
        provider = FakeProvider(review_response())
        ext = self.make_runtime(
            workspaces, provider, lambda: ["p1"])

        self.assertTrue(ext.handles("POST", "/extensions/workbench/review"))
        self.assertTrue(ext.handles("POST", "/extensions/workbench/rework"))
        self.assertIs(ext.delivery_card.rework, ext.rework)
        self.assertIs(ext.needs_you.rework, ext.rework)

        payload, status = self.call(
            ext, "POST", "/extensions/workbench/review",
            body={"codeRunId": "run-root"})
        self.assertEqual(status, 200, payload)
        self.assertIs(payload["ok"], True)
        self.assertEqual(payload["verdict"]["verdict"], "approve")
        self.assertEqual(payload["verdict"]["summary"], "看起来不错")
        self.assertEqual(payload["rework"]["attempts"], 0)
        self.assertEqual(len(provider.calls), 1)
        self.assertEqual(provider.calls[0]["providerId"], "p1")

        payload, status = self.call(
            ext, "GET", "/extensions/workbench/review")
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")

        payload, status = self.call(
            ext, "POST", "/extensions/workbench/review",
            body={"codeRunId": "run-missing"})
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "not_found")

    def test_review_route_provider_errors(self):
        workspaces = FakeWorkspaces(base_runs())

        ext = self.make_runtime(
            workspaces, FakeProvider(review_response()), lambda: [])
        payload, status = self.call(
            ext, "POST", "/extensions/workbench/review",
            body={"codeRunId": "run-root"})
        self.assertEqual(status, 409)
        self.assertEqual(payload["code"], "provider_not_configured")

        ext = self.make_runtime(
            workspaces, FakeProvider(RuntimeError("upstream boom")),
            lambda: ["p1"])
        payload, status = self.call(
            ext, "POST", "/extensions/workbench/review",
            body={"codeRunId": "run-root"})
        self.assertEqual(status, 502)
        self.assertEqual(payload["code"], "review_failed")

    def test_rework_route_success_and_limit(self):
        workspaces = FakeWorkspaces(base_runs())
        ext = self.make_runtime(workspaces, None, lambda: [])

        payload, status = self.call(
            ext, "POST", "/extensions/workbench/rework",
            body={"codeRunId": "run-root", "feedback": "请修复测试"})
        self.assertEqual(status, 200, payload)
        self.assertIs(payload["ok"], True)
        self.assertEqual(payload["attempt"], 1)
        self.assertEqual(payload["codeRunId"], "run-new-1")
        self.assertEqual(payload["rework"]["attempts"], 1)
        self.assertEqual(
            workspaces.continue_calls,
            [("run-root", {"feedback": "请修复测试"})])

        payload, status = self.call(
            ext, "GET", "/extensions/workbench/rework")
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")

        # Pre-seed a chain already at its attempt limit.
        (self.state / "rework.json").write_text(json.dumps({
            "version": 1,
            "chains": {
                "run-root": {
                    "attempts": 1,
                    "maxAttempts": 1,
                    "history": [],
                    "verdicts": [],
                },
            },
            "fingerprints": {},
        }, ensure_ascii=False), encoding="utf-8")
        limited = self.make_runtime(
            FakeWorkspaces(base_runs()), None, lambda: [])
        payload, status = self.call(
            limited, "POST", "/extensions/workbench/rework",
            body={"codeRunId": "run-root"})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "rework_limit_reached")

    def test_pr_watch_action_drives_rework_and_dedupes_fingerprint(self):
        workspaces = FakeWorkspaces(base_runs())
        ext = self.make_runtime(workspaces, None, lambda: [])
        watch = {"id": "pw-1", "codeRunId": "run-root"}
        observed = {
            "failingChecks": [{"name": "unit-tests"}],
            "checks": {"failing": 1},
        }
        action = {
            "triggered": True,
            "reason": "notified",
            "fingerprint": "fp-abc123",
            "messageId": "msg-1",
        }

        ext.on_pr_watch_action(watch, observed, action)
        self.assertEqual(len(workspaces.continue_calls), 1)
        run_id, body = workspaces.continue_calls[0]
        self.assertEqual(run_id, "run-root")
        self.assertIn("PR 看护触发返工", body["feedback"])
        self.assertIn("unit-tests", body["feedback"])

        ext.on_pr_watch_action(watch, observed, action)
        self.assertEqual(len(workspaces.continue_calls), 1)

        ext.on_pr_watch_action(
            watch, observed, dict(action, triggered=False))
        self.assertEqual(len(workspaces.continue_calls), 1)

    def test_rework_unavailable_returns_503(self):
        ext = self.make_runtime(FakeWorkspaces(base_runs()))
        ext.rework = None
        payload, status = self.call(
            ext, "POST", "/extensions/workbench/review",
            body={"codeRunId": "run-root"})
        self.assertEqual(status, 503)
        self.assertEqual(payload["code"], "rework_unavailable")
        self.assertEqual(payload["error"], "返工服务不可用")
        ext.on_pr_watch_action({}, {}, {"triggered": True})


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


class ReworkBridgeHttpTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-rework-bridge-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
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
            self.fail("bridge did not start: " + self.log.read_text(
                encoding="utf-8", errors="replace")[-800:])

    def tearDown(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self.tmp.cleanup()

    def request(self, path, method="GET", body=None, session=True,
                origin=DEFAULT_ORIGIN):
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if session:
            headers["X-Agent-Office-Session"] = self.session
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

    def test_real_bridge_review_session_and_methods(self):
        status, payload, _ = self.request(
            "/extensions/workbench/review", "POST", {"codeRunId": "run-x"},
            session=False)
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], "unauthorized")

        status, payload, _ = self.request(
            "/extensions/workbench/review", "POST")
        self.assertIn(status, (400, 404))
        if status == 404:
            self.assertEqual(payload["code"], "not_found")

        status, payload, _ = self.request(
            "/extensions/workbench/review", "GET")
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")

        status, payload, _ = self.request(
            "/extensions/workbench/rework", "GET")
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")


if __name__ == "__main__":
    unittest.main()
