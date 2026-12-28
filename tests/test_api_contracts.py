#!/usr/bin/env python3
"""API contract, request replay, and versioned event regression tests."""
from __future__ import annotations

import http.client
import json
import os
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import api_contracts  # noqa: E402
import orchestration  # noqa: E402
import run_stream  # noqa: E402


BRIDGE = ROOT / "bridge.py"


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=20.0, interval=0.05, message="condition"):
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


def clean_environment():
    env = {
        key: value for key, value in os.environ.items()
        if not key.startswith((
            "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
            "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
            "ARK_", "WORKBUDDY_", "OLLAMA_", "NVIDIA_",
        ))
    }
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def make_git_repo(path):
    path.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "-C", str(path), "init", "-q"], check=True)
    subprocess.run(
        ["git", "-C", str(path), "config", "user.name", "Contract Test"],
        check=True,
    )
    subprocess.run(
        ["git", "-C", str(path), "config", "user.email",
         "contract@example.test"],
        check=True,
    )
    (path / "README.md").write_text("base\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(path), "add", "-A"], check=True)
    subprocess.run(
        ["git", "-C", str(path), "commit", "-qm", "base"], check=True)
    return path


class ApiContractsModuleTest(unittest.TestCase):
    def test_contract_document_and_error_shape(self):
        document = api_contracts.contract_document()
        self.assertTrue(document["ok"])
        self.assertEqual(document["contractVersion"], 1)
        self.assertEqual(document["schemaVersion"], 1)
        self.assertEqual(document["errorShape"]["required"], ["error", "code"])
        self.assertIn(
            "X-Agent-Office-Request-Id",
            document["idempotency"]["headers"],
        )
        self.assertIn("Idempotency-Key", document["idempotency"]["headers"])
        self.assertEqual(document["idempotency"]["maxEntries"], 200)
        self.assertTrue(document["idempotency"]["persisted"])
        codes = {row["code"] for row in document["errorCodes"]}
        self.assertIn("idempotency_conflict", codes)
        self.assertIn("invalid_request_id", codes)

        payload = api_contracts.error_payload(
            "bad input",
            "bad_request",
            {"field": "title"},
            "req-1",
        )
        self.assertEqual(payload, {
            "error": "bad input",
            "code": "bad_request",
            "details": {"field": "title"},
            "requestId": "req-1",
        })
        self.assertEqual(
            api_contracts.error_payload("plain"),
            {"error": "plain", "code": "bad_request"},
        )

    def test_request_id_headers_body_precedence_and_validation(self):
        self.assertEqual(
            api_contracts.extract_request_id(
                {"Idempotency-Key": "  header-id  "},
                {"requestId": "body-id"},
            ),
            "header-id",
        )
        self.assertEqual(
            api_contracts.extract_request_id(
                {},
                {"idempotencyKey": "body-key"},
            ),
            "body-key",
        )
        self.assertEqual(
            api_contracts.extract_request_id(
                {"x-orchestration-request-id": "lower-case"},
                {},
            ),
            "lower-case",
        )
        self.assertEqual(
            api_contracts.extract_request_id({}, {"requestId": "   "}),
            "",
        )
        for invalid in ("x" * 161, "line\nbreak", 17):
            with self.assertRaises(api_contracts.ContractError) as ctx:
                api_contracts.normalize_request_id(invalid)
            self.assertEqual(ctx.exception.code, "invalid_request_id")
            self.assertEqual(ctx.exception.status, 400)

        first = api_contracts.payload_fingerprint(
            {"title": "Task", "requestId": "req-1"})
        second = api_contracts.payload_fingerprint(
            {"title": "Task", "idempotencyKey": "ignored"})
        third = api_contracts.payload_fingerprint({"title": "Other"})
        self.assertEqual(first, second)
        self.assertNotEqual(first, third)

    def test_route_validation_normalizes_and_rejects_invalid_inputs(self):
        run = api_contracts.validate_route_request(
            "POST",
            "/orchestration/runs",
            {"objective": "  Ship contract  ", "workspaceId": " ws-1 "},
        )
        self.assertEqual(run["objective"], "Ship contract")
        self.assertEqual(run["workspaceId"], "ws-1")

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_route_request(
                "POST", "/orchestration/runs", {"workspaceId": "ws-1"})
        self.assertEqual(ctx.exception.code, "objective_required")

        task = api_contracts.validate_route_request(
            "POST",
            "/orchestration/runs/run-1/tasks",
            {"title": "  Build  ", "deps": [" task-1 ", "task-2"]},
        )
        self.assertEqual(task["title"], "Build")
        self.assertEqual(task["deps"], ["task-1", "task-2"])

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_route_request(
                "POST",
                "/orchestration/runs/run-1/tasks",
                {"title": "Build", "deps": "task-1"},
            )
        self.assertEqual(ctx.exception.code, "bad_dependencies")

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_route_request(
                "POST",
                "/orchestration/gates/gate-1/resolve",
                {},
            )
        self.assertEqual(ctx.exception.code, "answer_required")

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_route_request(
                "POST",
                "/orchestration/runs/run-1/send",
                {"target": "coordinator", "text": " "},
            )
        self.assertEqual(ctx.exception.code, "text_required")

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_route_request(
                "POST",
                "/orchestration/runs/run-1/send",
                {"text": "hello", "mode": "later"},
            )
        self.assertEqual(ctx.exception.code, "bad_mode")

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_route_request(
                "POST", "/workflows", {})
        self.assertEqual(ctx.exception.code, "bad_name")

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_route_request(
                "POST", "/pr-watches", {"prUrl": "https://example.test/pull/1"})
        self.assertEqual(ctx.exception.code, "bad_run_id")

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_route_request(
                "POST",
                "/pr-watches/pw-123456/toggle",
                {"enabled": "yes"},
            )
        self.assertEqual(ctx.exception.code, "bad_enabled")

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_route_request(
                "POST",
                "/multi-repo/task-folders/tf-123456/release",
                {"confirm": True, "force": "yes"},
            )
        self.assertEqual(ctx.exception.code, "bad_force")

        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_coordinator_request("dispatch", {})
        self.assertEqual(ctx.exception.code, "task_required")
        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_coordinator_request("retry", {})
        self.assertEqual(ctx.exception.code, "task_required")
        with self.assertRaises(api_contracts.ContractError) as ctx:
            api_contracts.validate_coordinator_request("stop", {})
        self.assertEqual(ctx.exception.code, "dispatch_required")

        retried = api_contracts.validate_coordinator_request(
            "retry", {"taskId": "otask-123"})
        self.assertEqual(retried["taskId"], "otask-123")
        resolved = api_contracts.validate_coordinator_request(
            "gate-resolve", {"gate": "gate-123", "answer": "approved"})
        self.assertEqual(resolved["gateId"], "gate-123")
        self.assertEqual(resolved["resolution"], "approved")
        used = api_contracts.validate_coordinator_request(
            "run-use", {"targetRunId": "run-123"})
        self.assertEqual(used["runId"], "run-123")

    def test_replay_cache_replay_conflict_failure_and_persistence(self):
        with tempfile.TemporaryDirectory(prefix="ao-api-cache-") as tmp:
            path = Path(tmp) / "api-idempotency.json"
            cache = api_contracts.RequestReplayCache(path, max_entries=200)
            caller = api_contracts.caller_digest("secret-caller", "browser")
            first = cache.begin(
                caller, "POST", "/orchestration/runs", "req-1",
                {"objective": "one", "workspaceId": "ws-1"})
            self.assertIsNone(first.cached)
            cache.complete(first, 201, {"run": {"id": "run-one"}})
            replay = cache.begin(
                caller, "POST", "/orchestration/runs", "req-1",
                {"objective": "one", "workspaceId": "ws-1"})
            self.assertEqual(replay.cached, {
                "status": 201,
                "body": {"run": {"id": "run-one"}},
            })
            with self.assertRaises(api_contracts.ReplayConflict) as ctx:
                cache.begin(
                    caller, "POST", "/orchestration/runs", "req-1",
                    {"objective": "different", "workspaceId": "ws-1"})
            self.assertEqual(ctx.exception.status, 409)
            self.assertEqual(ctx.exception.code, "idempotency_conflict")

            failed = cache.begin(
                caller, "POST", "/orchestration/runs", "req-fail",
                {"objective": "bad"})
            cache.complete(failed, 400, {"error": "bad", "code": "bad_request"})
            retried = cache.begin(
                caller, "POST", "/orchestration/runs", "req-fail",
                {"objective": "fixed", "workspaceId": "ws-1"})
            self.assertIsNone(retried.cached)
            cache.abort(retried)

            raw = path.read_text(encoding="utf-8")
            self.assertNotIn("secret-caller", raw)
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)

            reloaded = api_contracts.RequestReplayCache(path, max_entries=200)
            restored = reloaded.begin(
                caller, "POST", "/orchestration/runs", "req-1",
                {"objective": "one", "workspaceId": "ws-1"})
            self.assertEqual(restored.cached, {
                "status": 201,
                "body": {"run": {"id": "run-one"}},
            })
            other_caller = api_contracts.caller_digest(
                "different-caller", "browser")
            scoped = reloaded.begin(
                other_caller, "POST", "/orchestration/runs", "req-1",
                {"objective": "one", "workspaceId": "ws-1"})
            self.assertIsNone(scoped.cached)
            reloaded.abort(scoped)

    def test_replay_cache_lru_limit_and_concurrent_deduplication(self):
        with tempfile.TemporaryDirectory(prefix="ao-api-lru-") as tmp:
            path = Path(tmp) / "api-idempotency.json"
            cache = api_contracts.RequestReplayCache(path, max_entries=3)
            for number in range(3):
                claim = cache.begin(
                    "browser:test", "POST", "/route",
                    "req-%d" % number, {"number": number})
                cache.complete(claim, 201, {"number": number})
            self.assertEqual(cache.size(), 3)

            touched = cache.begin(
                "browser:test", "POST", "/route", "req-0", {"number": 0})
            self.assertIsNotNone(touched.cached)
            extra = cache.begin(
                "browser:test", "POST", "/route", "req-3", {"number": 3})
            cache.complete(extra, 201, {"number": 3})
            self.assertEqual(cache.size(), 3)
            reloaded = api_contracts.RequestReplayCache(path, max_entries=3)
            evicted = reloaded.begin(
                "browser:test", "POST", "/route", "req-1", {"number": 1})
            self.assertIsNone(evicted.cached)
            reloaded.abort(evicted)
            for request_id in ("req-0", "req-2", "req-3"):
                hit = reloaded.begin(
                    "browser:test", "POST", "/route", request_id,
                    {"number": int(request_id.split("-")[1])})
                self.assertIsNotNone(hit.cached, request_id)

            claimed = threading.Event()
            release = threading.Event()
            results = {}

            def first_writer():
                claim = cache.begin(
                    "browser:test", "POST", "/concurrent", "same",
                    {"value": "one"})
                results["first"] = claim.cached
                claimed.set()
                release.wait(timeout=2.0)
                cache.complete(claim, 202, {"ok": True, "value": "one"})

            def second_writer():
                claimed.wait(timeout=2.0)
                replay = cache.begin(
                    "browser:test", "POST", "/concurrent", "same",
                    {"value": "one"}, wait_seconds=2.0)
                results["second"] = replay.cached

            one = threading.Thread(target=first_writer, daemon=True)
            two = threading.Thread(target=second_writer, daemon=True)
            one.start()
            two.start()
            time.sleep(0.05)
            release.set()
            one.join(timeout=3.0)
            two.join(timeout=3.0)
            self.assertIsNone(results.get("first"))
            self.assertEqual(results.get("second"), {
                "status": 202,
                "body": {"ok": True, "value": "one"},
            })

    def test_coordinator_cache_is_scoped_persistent_and_conflict_aware(self):
        with tempfile.TemporaryDirectory(prefix="ao-coord-cache-") as tmp:
            store = orchestration.OrchestrationStore(
                Path(tmp) / "orchestration.json")
            run = store.create_run({
                "objective": "Scoped coordinator cache",
                "workspaceId": "ws-1",
            })
            caller = api_contracts.caller_digest("coord-token", "coordinator")
            route = "coordinator:task-add"
            fingerprint = api_contracts.payload_fingerprint(
                {"title": "One", "spec": "two"})
            scope = api_contracts.scope_key(
                caller, "POST", route, "req-1")
            entry = {
                "requestId": "req-1",
                "action": "task-add",
                "method": "POST",
                "route": route,
                "caller": caller,
                "fingerprint": fingerprint,
                "status": 201,
                "payload": {"ok": True, "task": {"id": "otask-1"}},
            }
            store.remember_coordinator_request(
                run["id"], "req-1", entry, scope_key=scope)
            cached = store.get_coordinator_request(
                run["id"], "req-1", scope_key=scope)
            expected = dict(entry)
            expected["scopeKey"] = scope
            self.assertEqual(cached, expected)
            self.assertEqual(
                store.get_coordinator_request(run["id"], "req-1"),
                expected,
            )
            self.assertFalse(api_contracts.replay_conflict(
                cached,
                caller=caller,
                method="POST",
                route=route,
                fingerprint=fingerprint,
            ))
            self.assertTrue(api_contracts.replay_conflict(
                cached,
                caller=caller,
                method="POST",
                route=route,
                fingerprint=api_contracts.payload_fingerprint(
                    {"title": "Changed", "spec": "two"}),
            ))
            other_scope = api_contracts.scope_key(
                caller, "POST", "coordinator:send", "req-1")
            self.assertIsNone(store.get_coordinator_request(
                run["id"], "req-1", scope_key=other_scope))

            for number in range(205):
                req_id = "bulk-%d" % number
                request_scope = api_contracts.scope_key(
                    caller, "POST", route, req_id)
                store.remember_coordinator_request(
                    run["id"],
                    req_id,
                    {
                        "requestId": req_id,
                        "route": route,
                        "caller": caller,
                        "fingerprint": api_contracts.payload_fingerprint(
                            {"number": number}),
                        "status": 201,
                        "payload": {"number": number},
                    },
                    scope_key=request_scope,
                )
            raw = json.loads(
                (Path(tmp) / "orchestration.json").read_text("utf-8"))
            requests = next(
                row for row in raw["runs"] if row["id"] == run["id"]
            )["coordinatorRequests"]
            self.assertLessEqual(len(requests), 200)


class ApiContractsBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="ao-api-bridge-")
        cls.root = Path(cls.tmp.name)
        cls.state = cls.root / "state"
        cls.state.mkdir()
        cls.home = cls.root / "home"
        cls.home.mkdir()
        cls.session = secrets.token_hex(32)
        token_file = cls.state / "browser-session.token"
        token_file.write_text(cls.session + "\n", encoding="utf-8")
        token_file.chmod(0o600)
        cls.repo = make_git_repo(cls.root / "repo")

        cls.env = clean_environment()
        cls.env.update({
            "BRIDGE_STATE_DIR": str(cls.state),
            "BRIDGE_STATE": str(cls.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(cls.root / "empty-providers.json"),
            "HOME": str(cls.home),
            "AO_RUN_STREAM_SECONDS": "2",
            "AO_RUN_STREAM_POLL_SEC": "0.1",
            "AO_RUN_STREAM_HEARTBEAT_SEC": "1",
            "AO_PR_WATCH_AUTOPOLL": "0",
        })
        cls.port = free_port()
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.proc = subprocess.Popen(
            [sys.executable, "-I", str(BRIDGE), "--port", str(cls.port)],
            cwd=str(cls.root),
            env=cls.env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            wait_until(
                lambda: cls.raw_request("/health")[0] == 200,
                timeout=30.0,
                message="bridge becomes healthy",
            )
            status, workspace = cls.request(
                "/code/workspaces", "POST",
                {"path": str(cls.repo), "name": "Contract Repo"},
            )
            if status != 201:
                raise AssertionError("workspace setup failed: %r" % workspace)
            cls.workspace_id = workspace["workspace"]["id"]
        except Exception:
            cls.proc.terminate()
            try:
                cls.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.proc.kill()
            raise

    @classmethod
    def tearDownClass(cls):
        if cls.proc.poll() is None:
            cls.proc.terminate()
            try:
                cls.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.proc.kill()
                cls.proc.wait(timeout=5)
        cls.tmp.cleanup()

    @classmethod
    def raw_request(cls, path, method="GET", body=None, headers=None,
                    session=True, timeout=12.0, base=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request_headers = {
            "Content-Type": "application/json",
            "Origin": "http://127.0.0.1:5173",
        }
        if session:
            request_headers["X-Agent-Office-Session"] = cls.session
        request_headers.update(headers or {})
        request = urllib.request.Request(
            (base or cls.base) + path,
            data=data,
            method=method,
            headers=request_headers,
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read()
                status = int(response.getcode())
        except urllib.error.HTTPError as exc:
            status = int(exc.code)
            raw = exc.read()
            exc.close()
        try:
            payload = json.loads(raw.decode("utf-8")) if raw else {}
        except ValueError:
            payload = raw.decode("utf-8", errors="replace")
        return status, payload

    @classmethod
    def request(cls, path, method="GET", body=None, headers=None, timeout=12.0):
        return cls.raw_request(
            path, method=method, body=body, headers=headers, timeout=timeout)

    def create_run(self, objective="Contract test run", request_id=""):
        headers = {}
        if request_id:
            headers["X-Agent-Office-Request-Id"] = request_id
        status, payload = self.request(
            "/orchestration/runs",
            "POST",
            {
                "objective": objective,
                "workspaceId": self.workspace_id,
                "workerCmd": "true",
            },
            headers=headers,
        )
        self.assertEqual(status, 201, payload)
        return payload["run"]["id"]

    def test_contract_endpoint_is_versioned_and_browser_authenticated(self):
        for path in ("/api/contract", "/orchestration/contract"):
            status, payload = self.raw_request(path, session=False)
            self.assertEqual(status, 401, payload)
            self.assertEqual(payload.get("code"), "unauthorized")

            status, payload = self.request(path)
            self.assertEqual(status, 200, payload)
            self.assertEqual(payload.get("contractVersion"), 1)
            self.assertEqual(payload.get("schemaVersion"), 1)
            self.assertEqual(payload.get("errorShape"), {
                "required": ["error", "code"],
                "optional": ["details", "requestId"],
            })
            self.assertEqual(
                payload["idempotency"]["maxEntries"], 200)
            self.assertIn(
                "X-Orchestration-Request-Id",
                payload["idempotency"]["headers"],
            )
            self.assertNotIn(self.session, json.dumps(payload))

    def test_unified_errors_and_invalid_inputs_are_4xx(self):
        request_id = "invalid-" + uuid.uuid4().hex[:8]
        headers = {"X-Agent-Office-Request-Id": request_id}
        status, payload = self.request(
            "/orchestration/runs", "POST", {}, headers=headers)
        self.assertEqual(status, 400, payload)
        self.assertEqual(payload.get("code"), "objective_required")
        self.assertTrue(payload.get("error"))
        self.assertEqual(payload.get("requestId"), request_id)
        self.assertNotIn(self.session, json.dumps(payload))

        run_id = self.create_run("Invalid input base " + uuid.uuid4().hex[:6])
        status, payload = self.request(
            "/orchestration/runs/%s/tasks" % run_id,
            "POST",
            {},
            headers=headers,
        )
        self.assertEqual(status, 400, payload)
        self.assertEqual(payload.get("code"), "title_required")
        self.assertEqual(payload.get("requestId"), request_id)

        status, payload = self.request(
            "/orchestration/runs/%s/send" % run_id,
            "POST",
            {"target": "coordinator"},
            headers={"X-Agent-Office-Request-Id": request_id + "-send"},
        )
        self.assertEqual(status, 400, payload)
        self.assertEqual(payload.get("code"), "text_required")

        status, payload = self.request(
            "/workflows", "POST", {},
            headers={"X-Agent-Office-Request-Id": request_id + "-wf"})
        self.assertEqual(status, 400, payload)
        self.assertEqual(payload.get("code"), "bad_name")

        status, payload = self.request(
            "/pr-watches", "POST", {},
            headers={"X-Agent-Office-Request-Id": request_id + "-pw"})
        self.assertEqual(status, 400, payload)
        self.assertEqual(payload.get("code"), "bad_run_id")

        status, payload = self.request(
            "/multi-repo/task-folders/-bad/commit",
            "POST",
            {"confirm": True},
            headers={"X-Agent-Office-Request-Id": request_id + "-mr"},
        )
        self.assertEqual(status, 400, payload)
        self.assertEqual(payload.get("code"), "bad_id")

    def test_orchestration_idempotency_replay_header_alias_and_conflict(self):
        request_id = "run-idem-" + uuid.uuid4().hex[:8]
        marker = "Idempotent run " + uuid.uuid4().hex[:8]
        body = {
            "objective": marker,
            "workspaceId": self.workspace_id,
            "workerCmd": "true",
        }
        status, first = self.request(
            "/orchestration/runs",
            "POST",
            body,
            headers={"Idempotency-Key": request_id},
        )
        self.assertEqual(status, 201, first)
        run_id = first["run"]["id"]

        status, replay = self.request(
            "/orchestration/runs",
            "POST",
            body,
            headers={"X-Agent-Office-Request-Id": request_id},
        )
        self.assertEqual(status, 201, replay)
        self.assertEqual(replay, first)
        self.assertEqual(replay["run"]["id"], run_id)

        status, conflict = self.request(
            "/orchestration/runs",
            "POST",
            {"objective": marker + " changed",
             "workspaceId": self.workspace_id},
            headers={"X-Orchestration-Request-Id": request_id},
        )
        self.assertEqual(status, 409, conflict)
        self.assertEqual(conflict.get("code"), "idempotency_conflict")
        self.assertEqual(conflict.get("requestId"), request_id)
        self.assertTrue(conflict.get("error"))

        _, listing = self.request("/orchestration/runs")
        matching = [
            row for row in listing.get("runs", [])
            if row.get("objective") == marker
        ]
        self.assertEqual(len(matching), 1, listing)

        task_request_id = "task-idem-" + uuid.uuid4().hex[:8]
        task_body = {
            "title": "Replay task",
            "spec": "one durable task",
            "requestId": task_request_id,
        }
        status, task = self.request(
            "/orchestration/runs/%s/tasks" % run_id,
            "POST",
            task_body,
        )
        self.assertEqual(status, 201, task)
        status, task_replay = self.request(
            "/orchestration/runs/%s/tasks" % run_id,
            "POST",
            {"title": "Replay task", "spec": "one durable task"},
            headers={"X-Agent-Office-Request-Id": task_request_id},
        )
        self.assertEqual(status, 201, task_replay)
        self.assertEqual(task_replay, task)
        status, task_conflict = self.request(
            "/orchestration/runs/%s/tasks" % run_id,
            "POST",
            {"title": "Replay task changed", "spec": "one durable task"},
            headers={"X-Agent-Office-Request-Id": task_request_id},
        )
        self.assertEqual(status, 409, task_conflict)
        self.assertEqual(task_conflict.get("code"), "idempotency_conflict")

        _, snapshot = self.request("/orchestration/runs/%s" % run_id)
        self.assertEqual(len(snapshot.get("tasks") or []), 1, snapshot)

        status, other_route = self.request(
            "/orchestration/runs/%s/tasks" % run_id,
            "POST",
            {"title": "Same id on a different route"},
            headers={"Idempotency-Key": request_id},
        )
        self.assertEqual(status, 201, other_route)
        self.assertNotEqual(
            other_route["task"]["id"], task["task"]["id"])

    def test_failed_request_is_not_cached_and_can_be_retried(self):
        run_id = self.create_run(
            "Retry-after-failure " + uuid.uuid4().hex[:6])
        request_id = "retry-fail-" + uuid.uuid4().hex[:8]
        status, failed = self.request(
            "/orchestration/runs/%s/tasks" % run_id,
            "POST",
            {"title": "   "},
            headers={"X-Agent-Office-Request-Id": request_id},
        )
        self.assertEqual(status, 400, failed)
        self.assertEqual(failed.get("code"), "title_required")
        status, created = self.request(
            "/orchestration/runs/%s/tasks" % run_id,
            "POST",
            {"title": "Now valid"},
            headers={"X-Agent-Office-Request-Id": request_id},
        )
        self.assertEqual(status, 201, created)
        self.assertEqual(created["task"]["title"], "Now valid")

    def test_workflow_and_pr_watch_replay(self):
        suffix = uuid.uuid4().hex[:8]
        workflow_body = {
            "name": "Contract workflow " + suffix,
            "workspace": str(self.repo),
            "steps": [
                {
                    "id": "approve",
                    "type": "ask",
                    "question": "Approve contract test?",
                    "options": ["yes", "no"],
                },
            ],
        }
        workflow_key = "workflow-idem-" + suffix
        status, created = self.request(
            "/workflows",
            "POST",
            workflow_body,
            headers={"Idempotency-Key": workflow_key},
        )
        self.assertEqual(status, 201, created)
        status, replay = self.request(
            "/workflows",
            "POST",
            workflow_body,
            headers={"X-Agent-Office-Request-Id": workflow_key},
        )
        self.assertEqual(status, 201, replay)
        self.assertEqual(replay, created)
        status, conflict = self.request(
            "/workflows",
            "POST",
            {"name": "Changed " + suffix, "workspace": str(self.repo),
             "steps": workflow_body["steps"]},
            headers={"Idempotency-Key": workflow_key},
        )
        self.assertEqual(status, 409, conflict)
        self.assertEqual(conflict.get("code"), "idempotency_conflict")

        workflow_id = created["workflow"]["id"]
        start_key = "workflow-start-" + suffix
        start_body = {"payload": {"message": "hello"}}
        status, started = self.request(
            "/workflows/%s/start" % workflow_id,
            "POST",
            start_body,
            headers={"Idempotency-Key": start_key},
        )
        self.assertEqual(status, 201, started)
        status, started_replay = self.request(
            "/workflows/%s/start" % workflow_id,
            "POST",
            start_body,
            headers={"X-Agent-Office-Request-Id": start_key},
        )
        self.assertEqual(status, 201, started_replay)
        self.assertEqual(started_replay, started)
        status, started_conflict = self.request(
            "/workflows/%s/start" % workflow_id,
            "POST",
            {"payload": {"message": "different"}},
            headers={"Idempotency-Key": start_key},
        )
        self.assertEqual(status, 409, started_conflict)
        self.assertEqual(started_conflict.get("code"), "idempotency_conflict")

        run_id = self.create_run("PR watch contract " + suffix)
        watch_key = "watch-idem-" + suffix
        watch_body = {
            "runId": run_id,
            "prUrl": "https://github.com/org/repo/pull/1",
        }
        status, watch = self.request(
            "/pr-watches",
            "POST",
            watch_body,
            headers={"Idempotency-Key": watch_key},
        )
        self.assertEqual(status, 201, watch)
        status, watch_replay = self.request(
            "/pr-watches",
            "POST",
            watch_body,
            headers={"X-Agent-Office-Request-Id": watch_key},
        )
        self.assertEqual(status, 201, watch_replay)
        self.assertEqual(watch_replay, watch)
        status, watch_conflict = self.request(
            "/pr-watches",
            "POST",
            {"runId": run_id,
             "prUrl": "https://github.com/org/repo/pull/2"},
            headers={"Idempotency-Key": watch_key},
        )
        self.assertEqual(status, 409, watch_conflict)
        self.assertEqual(watch_conflict.get("code"), "idempotency_conflict")

        watch_id = watch["watch"]["id"]
        delete_key = "watch-delete-" + suffix
        status, removed = self.request(
            "/pr-watches/" + watch_id,
            "DELETE",
            headers={"Idempotency-Key": delete_key},
        )
        self.assertEqual(status, 200, removed)
        status, removed_replay = self.request(
            "/pr-watches/" + watch_id,
            "DELETE",
            headers={"X-Agent-Office-Request-Id": delete_key},
        )
        self.assertEqual(status, 200, removed_replay)
        self.assertEqual(removed_replay, removed)

    def _read_sse_event(self, response, wanted=None, timeout=6.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            lines = []
            while True:
                raw = response.readline()
                if not raw:
                    return None
                text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                if text == "":
                    if lines:
                        break
                    continue
                lines.append(text)
            if all(line.startswith(":") for line in lines):
                continue
            event_name = ""
            event_id = None
            data_lines = []
            for line in lines:
                if line.startswith("event:"):
                    event_name = line[len("event:"):].strip()
                elif line.startswith("id:"):
                    event_id = line[len("id:"):].strip()
                elif line.startswith("data:"):
                    data_lines.append(line[len("data:"):].strip())
            data = json.loads("\n".join(data_lines)) if data_lines else None
            frame = {
                "event": event_name,
                "id": event_id,
                "data": data,
            }
            if wanted is None or event_name == wanted:
                return frame
        raise AssertionError("timed out waiting for SSE event " + str(wanted))

    def test_versioned_sse_transcript_core_events_and_cache_redaction(self):
        run_id = self.create_run(
            "Versioned event stream " + uuid.uuid4().hex[:6])
        connection = http.client.HTTPConnection(
            "127.0.0.1", self.port, timeout=8.0)
        connection.request(
            "GET",
            "/orchestration/runs/%s/stream?session=%s" % (
                run_id, quote(self.session)),
            headers={"Origin": "http://127.0.0.1:5173"},
        )
        response = connection.getresponse()
        try:
            self.assertEqual(response.status, 200)
            ready = self._read_sse_event(response, wanted="ready")
            self.assertIsNotNone(ready)
            self.assertEqual(ready["data"]["runId"], run_id)
            self.assertIn("seq", ready["data"])
            self.assertEqual(ready["data"]["schemaVersion"], 1)
            self.assertEqual(ready["data"]["contractVersion"], 1)

            status, task = self.request(
                "/orchestration/runs/%s/tasks" % run_id,
                "POST",
                {"title": "Trigger update"},
            )
            self.assertEqual(status, 201, task)
            update = self._read_sse_event(response, wanted="update")
            self.assertIsNotNone(update)
            self.assertEqual(update["data"]["runId"], run_id)
            self.assertIn("seq", update["data"])
            self.assertIn("updatedAt", update["data"])
            self.assertEqual(update["data"]["schemaVersion"], 1)
            self.assertEqual(update["data"]["contractVersion"], 1)

            end = self._read_sse_event(response, wanted="end", timeout=5.0)
            self.assertIsNotNone(end)
            self.assertEqual(end["data"]["runId"], run_id)
            self.assertEqual(end["data"]["reason"], "timeout")
            self.assertEqual(end["data"]["schemaVersion"], 1)
            self.assertEqual(end["data"]["contractVersion"], 1)
        finally:
            try:
                response.close()
            except OSError:
                pass
            connection.close()

        status, transcript = self.request(
            "/orchestration/runs/%s/transcript?light=1" % run_id)
        self.assertEqual(status, 200, transcript)
        self.assertEqual(transcript.get("schemaVersion"), 1)
        self.assertEqual(transcript.get("contractVersion"), 1)
        for key in (
                "run", "tasks", "dispatches", "messages", "gates",
                "coordinatorLog", "coordinatorThread", "coordinatorEvents",
                "coordinatorText", "workers", "queue", "messageQueue",
                "handoffs"):
            self.assertIn(key, transcript)

        status, demo = self.request("/demo/start", "POST", {})
        self.assertEqual(status, 200, demo)
        agent_id = demo["agent"]["id"]
        status, posted = self.request(
            "/events",
            "POST",
            {
                "agentId": agent_id,
                "kind": "skill",
                "action": "contract event",
            },
        )
        self.assertEqual(status, 200, posted)
        event = posted["event"]
        self.assertEqual(event.get("schemaVersion"), 1)
        self.assertEqual(event.get("contractVersion"), 1)
        self.assertEqual(event.get("agentId"), agent_id)

        status, events = self.request("/events?since=0")
        self.assertEqual(status, 200, events)
        self.assertEqual(events.get("schemaVersion"), 1)
        self.assertEqual(events.get("contractVersion"), 1)
        self.assertIn("lastEventId", events)
        self.assertTrue(any(
            row.get("id") == event.get("id") and
            row.get("schemaVersion") == 1
            and row.get("contractVersion") == 1
            for row in events.get("events") or []))


class ApiContractsRestartTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-api-restart-")
        self.root = Path(self.tmp.name)
        self.state = self.root / "state"
        self.state.mkdir()
        self.home = self.root / "home"
        self.home.mkdir()
        self.session = secrets.token_hex(32)
        token_file = self.state / "browser-session.token"
        token_file.write_text(self.session + "\n", encoding="utf-8")
        token_file.chmod(0o600)
        self.repo = make_git_repo(self.root / "repo")
        self.env = clean_environment()
        self.env.update({
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.root / "empty-providers.json"),
            "HOME": str(self.home),
            "AO_RUN_STREAM_SECONDS": "2",
            "AO_PR_WATCH_AUTOPOLL": "0",
        })
        self.procs = []

    def tearDown(self):
        for proc in reversed(self.procs):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)
        self.tmp.cleanup()

    def start_bridge(self):
        port = free_port()
        base = "http://127.0.0.1:%d" % port
        proc = subprocess.Popen(
            [sys.executable, "-I", str(BRIDGE), "--port", str(port)],
            cwd=str(self.root),
            env=self.env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.procs.append(proc)
        wait_until(
            lambda: self.request(base, "/health")[0] == 200,
            timeout=30.0,
            message="restart bridge becomes healthy",
        )
        return proc, base

    def request(self, base, path, method="GET", body=None, headers=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request_headers = {
            "Content-Type": "application/json",
            "Origin": "http://127.0.0.1:5173",
            "X-Agent-Office-Session": self.session,
        }
        request_headers.update(headers or {})
        request = urllib.request.Request(
            base + path,
            data=data,
            method=method,
            headers=request_headers,
        )
        try:
            with urllib.request.urlopen(request, timeout=12.0) as response:
                raw = response.read()
                status = int(response.getcode())
        except urllib.error.HTTPError as exc:
            status = int(exc.code)
            raw = exc.read()
            exc.close()
        return status, json.loads(raw.decode("utf-8")) if raw else {}

    def test_idempotency_replay_survives_restart_with_private_state(self):
        proc, base = self.start_bridge()
        status, workspace = self.request(
            base,
            "/code/workspaces",
            "POST",
            {"path": str(self.repo), "name": "Restart Repo"},
        )
        self.assertEqual(status, 201, workspace)
        workspace_id = workspace["workspace"]["id"]
        body = {
            "objective": "Survive restart " + uuid.uuid4().hex[:8],
            "workspaceId": workspace_id,
            "workerCmd": "true",
        }
        request_id = "restart-" + uuid.uuid4().hex[:8]
        status, first = self.request(
            base,
            "/orchestration/runs",
            "POST",
            body,
            headers={"Idempotency-Key": request_id},
        )
        self.assertEqual(status, 201, first)
        run_id = first["run"]["id"]

        cache_path = self.state / "api-idempotency.json"
        self.assertTrue(cache_path.is_file())
        self.assertEqual(stat.S_IMODE(cache_path.stat().st_mode), 0o600)
        raw_cache = cache_path.read_text(encoding="utf-8")
        self.assertNotIn(self.session, raw_cache)
        self.assertNotIn("coordinatorToken", json.dumps(first))

        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            # A loaded host can need longer than 5s to unwind; never leave the
            # child behind and never turn host load into a product failure.
            proc.kill()
            proc.wait(timeout=10)
        _proc2, base2 = self.start_bridge()
        status, replay = self.request(
            base2,
            "/orchestration/runs",
            "POST",
            body,
            headers={"X-Orchestration-Request-Id": request_id},
        )
        self.assertEqual(status, 201, replay)
        self.assertEqual(replay, first)
        self.assertEqual(replay["run"]["id"], run_id)

        status, conflict = self.request(
            base2,
            "/orchestration/runs",
            "POST",
            {"objective": body["objective"] + " changed",
             "workspaceId": workspace_id},
            headers={"Idempotency-Key": request_id},
        )
        self.assertEqual(status, 409, conflict)
        self.assertEqual(conflict.get("code"), "idempotency_conflict")

        status, listing = self.request(base2, "/orchestration/runs")
        self.assertEqual(status, 200, listing)
        self.assertEqual(len([
            row for row in listing.get("runs", [])
            if row.get("objective") == body["objective"]
        ]), 1)


if __name__ == "__main__":
    unittest.main()
