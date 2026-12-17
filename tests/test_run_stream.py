#!/usr/bin/env python3
"""Run SSE 事件流的纯函数测试与真实临时 bridge 集成测试。"""
from __future__ import annotations

import http.client
import json
import os
import queue
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import run_stream  # noqa: E402


BRIDGE = ROOT / "bridge.py"
SENSITIVE_PREFIXES = (
    "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
    "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
    "ARK_", "WORKBUDDY_", "OLLAMA_",
)


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=10.0, interval=0.05, message="condition"):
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


def _build_frame(line_items, blank_raw=b""):
    raw = b"".join(item[0] for item in line_items) + blank_raw
    comments = []
    event = None
    event_id = None
    data_lines = []
    for _raw_line, line in line_items:
        if line.startswith(":"):
            comment = line[1:]
            if comment.startswith(" "):
                comment = comment[1:]
            comments.append(comment)
            continue
        key, sep, value = line.partition(":")
        if not sep:
            continue
        if value.startswith(" "):
            value = value[1:]
        if key == "event":
            event = value
        elif key == "id":
            event_id = value
        elif key == "data":
            data_lines.append(value)
    data_text = "\n".join(data_lines) if data_lines else None
    data = json.loads(data_text) if data_text is not None else None
    return {
        "raw": raw.decode("utf-8", errors="replace"),
        "comments": comments,
        "event": event,
        "id": event_id,
        "dataText": data_text,
        "data": data,
    }


class SSEStream:
    """在后台线程持续读取 HTTP 响应流，同时保留原始响应文本。"""

    def __init__(self, port, path, headers, timeout=8.0):
        self._conn = http.client.HTTPConnection(
            "127.0.0.1", port, timeout=timeout)
        self._conn.request("GET", path, headers=headers)
        self.resp = self._conn.getresponse()
        fp_raw = getattr(getattr(self.resp, "fp", None), "raw", None)
        self._response_socket = (
            getattr(fp_raw, "_sock", None) or getattr(self._conn, "sock", None))
        self.status = self.resp.status
        self.headers = {
            key.lower(): value for key, value in self.resp.getheaders()
        }
        self.raw_chunks = []
        self.frames = []
        self.body = b""
        self._queue = queue.Queue()
        self._closed = threading.Event()
        self._thread = None
        if self.status == 200:
            self._thread = threading.Thread(
                target=self._pump,
                name="ao-sse-test-reader",
                daemon=True,
            )
            self._thread.start()
        else:
            self.body = self.resp.read()
            self._closed.set()

    def _pump(self):
        buffered = []
        try:
            while True:
                raw_line = self.resp.readline()
                if not raw_line:
                    if buffered:
                        self._queue.put((
                            "frame", _build_frame(buffered)))
                    self._queue.put(("eof", None))
                    break
                self.raw_chunks.append(raw_line)
                line = raw_line.decode("utf-8").rstrip("\n").rstrip("\r")
                if line == "":
                    if buffered:
                        frame = _build_frame(buffered, blank_raw=raw_line)
                        self._queue.put(("frame", frame))
                        buffered = []
                    continue
                buffered.append((raw_line, line))
        except Exception as exc:  # noqa: BLE001 - 传给调用方断言
            self._queue.put(("error", exc))
        finally:
            self._closed.set()

    def _next_item(self, timeout):
        try:
            kind, value = self._queue.get(timeout=timeout)
        except queue.Empty as exc:
            raise AssertionError("timed out waiting for SSE frame") from exc
        if kind == "error":
            raise value
        return kind, value

    def next_frame(self, timeout=5.0):
        kind, value = self._next_item(timeout)
        if kind == "eof":
            return None
        self.frames.append(value)
        return value

    def next_event(self, name, timeout=5.0):
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AssertionError(
                    "timed out waiting for SSE event " + name)
            frame = self.next_frame(timeout=remaining)
            if frame is None:
                raise AssertionError(
                    "stream closed before SSE event " + name)
            if frame.get("event") == name:
                return frame

    def next_comment(self, text, timeout=5.0):
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AssertionError(
                    "timed out waiting for SSE comment " + text)
            frame = self.next_frame(timeout=remaining)
            if frame is None:
                raise AssertionError(
                    "stream closed before SSE comment " + text)
            if text in frame.get("comments", []):
                return frame

    def wait_closed(self, timeout=3.0):
        return self._closed.wait(timeout)

    def raw_text(self):
        return b"".join(self.raw_chunks).decode("utf-8", errors="replace")

    def close(self):
        if self._response_socket is not None:
            try:
                self._response_socket.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        if (self._thread is not None and
                self._thread.is_alive() and
                self._thread is not threading.current_thread()):
            self._thread.join(timeout=1.0)
        try:
            self.resp.close()
        except (OSError, ValueError):
            pass
        try:
            self._conn.close()
        except OSError:
            pass
        if (self._thread is not None and
                self._thread.is_alive() and
                self._thread is not threading.current_thread()):
            self._thread.join(timeout=1.0)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        self.close()


class RunStreamHelperTest(unittest.TestCase):
    def test_format_sse_ready_update_and_end(self):
        ready = run_stream.format_sse(
            "ready", {"runId": "run-abc123", "seq": 1}, event_id=1)
        self.assertEqual(
            ready,
            'id: 1\nevent: ready\n'
            'data: {"runId":"run-abc123","seq":1}\n\n',
        )
        update = run_stream.format_sse(
            "update",
            {
                "runId": "run-abc123",
                "seq": 2,
                "updatedAt": "2026-12-16T00:00:00Z",
            },
            event_id=2,
        )
        self.assertEqual(
            update,
            'id: 2\nevent: update\n'
            'data: {"runId":"run-abc123","seq":2,'
            '"updatedAt":"2026-12-16T00:00:00Z"}\n\n',
        )
        end = run_stream.format_sse(
            "end", {"runId": "run-abc123", "reason": "timeout"})
        self.assertEqual(
            end,
            'event: end\ndata: {"runId":"run-abc123",'
            '"reason":"timeout"}\n\n',
        )
        self.assertNotIn("\r", ready + update + end)

    def test_format_sse_escapes_data_newlines_and_rejects_field_injection(self):
        frame = run_stream.format_sse(
            "update", {"text": "第一行\n第二行"}, event_id=7)
        data_lines = [
            line[len("data: "):]
            for line in frame.split("\n")
            if line.startswith("data: ")
        ]
        self.assertEqual(len(data_lines), 1)
        self.assertEqual(
            json.loads(data_lines[0]), {"text": "第一行\n第二行"})
        self.assertEqual(frame.count("\n"), 4)
        with self.assertRaises(ValueError):
            run_stream.format_sse("bad\nevent", {})
        with self.assertRaises(ValueError):
            run_stream.format_sse("update", {}, event_id="1\nid: 2")

    def test_format_comment(self):
        self.assertEqual(run_stream.format_comment("ping"), ": ping\n\n")
        self.assertEqual(
            run_stream.format_comment("first\r\nsecond"),
            ": first\n: second\n\n",
        )
        self.assertNotIn("\r", run_stream.format_comment("first\rsecond"))

    def test_state_signature_is_stable_and_change_sensitive(self):
        state = {
            "run": {"id": "run-abc123", "status": "ready"},
            "tasks": [{"id": "otask-1", "title": "One"}],
            "dispatches": [],
            "messages": [{"id": "omsg-1", "body": "hello"}],
            "gates": [],
            "queue": [],
            "coordinatorEvents": [],
            "codeWorkspace": [{"id": "code-1", "status": "running"}],
            "logs": {"agent": [1, 20, 3, 4]},
        }
        baseline = run_stream.state_signature(state)
        self.assertRegex(baseline, r"^[0-9a-f]{64}$")
        reordered = {
            key: state[key]
            for key in reversed(list(state.keys()))
        }
        self.assertEqual(baseline, run_stream.state_signature(reordered))

        mutations = (
            lambda value: value["run"].update(status="running"),
            lambda value: value["tasks"][0].update(title="Changed"),
            lambda value: value["messages"][0].update(body="changed"),
            lambda value: value["gates"].append({"id": "gate-1"}),
            lambda value: value["queue"].append({"id": "q-1"}),
            lambda value: value["coordinatorEvents"].append(
                {"id": "cev-1"}),
            lambda value: value["codeWorkspace"][0].update(
                status="done"),
            lambda value: value["logs"]["agent"].__setitem__(1, 21),
        )
        for mutate in mutations:
            candidate = json.loads(json.dumps(state))
            mutate(candidate)
            self.assertNotEqual(
                baseline, run_stream.state_signature(candidate))

    def test_run_id_validation(self):
        self.assertTrue(run_stream.valid_run_id("run-abc123"))
        self.assertTrue(run_stream.valid_run_id("run_1"))
        for invalid in (
                "", ".", "..", "../run", "run/child", "run?x",
                "run%2Fchild", "run.child", "a" * 81):
            self.assertFalse(run_stream.valid_run_id(invalid), invalid)

    def test_stream_settings_defaults_and_bounds(self):
        defaults = run_stream.stream_settings({})
        self.assertEqual(defaults, {
            "heartbeat_seconds": 10.0,
            "timeout_seconds": 25.0,
            "poll_seconds": 0.4,
        })
        configured = run_stream.stream_settings({
            "AO_RUN_STREAM_HEARTBEAT_SEC": "1",
            "AO_RUN_STREAM_SECONDS": "4",
            "AO_RUN_STREAM_POLL_SEC": "0.15",
        })
        self.assertEqual(configured, {
            "heartbeat_seconds": 1.0,
            "timeout_seconds": 4.0,
            "poll_seconds": 0.15,
        })
        clamped = run_stream.stream_settings({
            "AO_RUN_STREAM_HEARTBEAT_SEC": "0",
            "AO_RUN_STREAM_SECONDS": "999",
            "AO_RUN_STREAM_POLL": "0",
        })
        self.assertEqual(clamped, {
            "heartbeat_seconds": 1.0,
            "timeout_seconds": 60.0,
            "poll_seconds": 0.1,
        })
        invalid = run_stream.stream_settings({
            "AO_RUN_STREAM_HEARTBEAT_SEC": "not-a-number",
            "AO_RUN_STREAM_SECONDS": "nan",
            "AO_RUN_STREAM_POLL_SEC": "inf",
        })
        self.assertEqual(invalid, defaults)


class RunStreamBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="ao-run-stream-")
        cls.root = Path(cls.tmp.name)
        cls.state = cls.root / "state"
        cls.state.mkdir(mode=0o700)
        cls.home = cls.root / "home"
        cls.home.mkdir()
        cls.session = secrets.token_hex(32)
        cls.fake_provider_secret = (
            "ao-run-stream-provider-sentinel-4e7b2a9c")
        token_path = cls.state / "browser-session.token"
        token_path.write_text(cls.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        providers_path = cls.state / "providers.json"
        providers_path.write_text(json.dumps({
            "stream-fixture": {
                "apiKey": cls.fake_provider_secret,
                "baseUrl": "http://127.0.0.1:9/v1",
                "model": "fixture-model",
            },
        }), encoding="utf-8")
        providers_path.chmod(0o600)
        cls.port = free_port()
        cls.base = "http://127.0.0.1:%d" % cls.port
        env = {
            key: value for key, value in os.environ.items()
            if not key.startswith(SENSITIVE_PREFIXES) and key not in (
                "BRIDGE_TOKEN", "BRIDGE_STATE_DIR", "BRIDGE_STATE",
                "BRIDGE_PROVIDERS", "BRIDGE_VERBOSE",
                "AGENT_OFFICE_BRIDGE_URL",
                "AGENT_OFFICE_SESSION_HOST_DIR",
                "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
            )
        }
        env.update({
            "HOME": str(cls.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONUNBUFFERED": "1",
            "BRIDGE_STATE_DIR": str(cls.state),
            "BRIDGE_STATE": str(cls.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(providers_path),
            "BRIDGE_VERBOSE": "1",
            "AGENT_OFFICE_BRIDGE_URL": cls.base,
            "AGENT_OFFICE_SESSION_HOST_DIR": str(cls.state / "session-host"),
            "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART": "1",
            "AO_RUNNER_HEARTBEAT_SEC": "0.2",
            "AO_RUN_STREAM_SECONDS": "4",
            "AO_RUN_STREAM_HEARTBEAT_SEC": "1",
            "AO_RUN_STREAM_POLL_SEC": "0.15",
            "OPENAI_API_KEY": cls.fake_provider_secret,
            "ANTHROPIC_AUTH_TOKEN": cls.fake_provider_secret,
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

        def healthy():
            try:
                status, _headers, _raw = cls._http(
                    "/health", session=None, origin=None, timeout=1.0)
                return status == 200
            except Exception:
                return False

        try:
            wait_until(
                healthy, timeout=30.0, interval=0.1,
                message="bridge health")
        except Exception:
            if cls.proc.poll() is None:
                cls.proc.kill()
                cls.proc.wait(timeout=5)
            try:
                tail = cls.log_path.read_text(
                    encoding="utf-8", errors="replace")[-2000:]
            except OSError:
                tail = ""
            raise AssertionError("bridge did not become healthy: " + tail)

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
    def _http(cls, path, method="GET", body=None, session=True,
              origin="http://127.0.0.1:5173", headers=None, timeout=6.0):
        supplied = dict(headers or {})
        request_headers = {"Content-Type": "application/json"}
        if origin is not None:
            request_headers["Origin"] = origin
        if session is True:
            session_value = cls.session
        else:
            session_value = session
        if session_value is not None:
            request_headers["X-Agent-Office-Session"] = session_value
        request_headers.update(supplied)
        payload = None
        if body is not None:
            payload = json.dumps(body).encode("utf-8")
        conn = http.client.HTTPConnection(
            "127.0.0.1", cls.port, timeout=timeout)
        try:
            conn.request(
                method, path, body=payload, headers=request_headers)
            response = conn.getresponse()
            raw = response.read()
            response_headers = {
                key.lower(): value for key, value in response.getheaders()
            }
            return response.status, response_headers, raw
        finally:
            conn.close()

    @classmethod
    def _log_text(cls):
        try:
            return cls.log_path.read_text(
                encoding="utf-8", errors="replace")
        except OSError:
            return ""

    def _create_run(self):
        status, _headers, raw = self._http(
            "/orchestration/runs",
            method="POST",
            body={
                "objective": "SSE stream fixture",
                "workspaceId": "ws-run-stream",
                "concurrency": 1,
            },
        )
        self.assertEqual(status, 201, raw.decode("utf-8", errors="replace"))
        return json.loads(raw.decode("utf-8"))["run"]["id"]

    def _open_stream(self, run_id, via_query=False, origin=None):
        origin = origin or "http://127.0.0.1:5173"
        path = "/orchestration/runs/%s/stream" % quote(
            run_id, safe="")
        headers = {"Origin": origin}
        if via_query:
            path += "?session=" + quote(self.session, safe="")
        else:
            headers["X-Agent-Office-Session"] = self.session
        return SSEStream(self.port, path, headers, timeout=8.0)

    def test_unauthorized_unknown_malformed_and_cors_preflight(self):
        origin = "http://127.0.0.1:5173"

        status, headers, raw = self._http(
            "/orchestration/runs/run-missing/stream",
            session=None,
            origin=origin,
        )
        self.assertEqual(status, 401)
        self.assertEqual(headers.get("access-control-allow-origin"), origin)
        self.assertEqual(json.loads(raw.decode("utf-8")), {
            "error": "browser session required",
            "code": "unauthorized",
        })

        status, _headers, raw = self._http(
            "/orchestration/runs/run-missing/stream",
            session=secrets.token_hex(32),
            origin=origin,
        )
        self.assertEqual(status, 401)
        self.assertEqual(json.loads(raw.decode("utf-8")), {
            "error": "browser session required",
            "code": "unauthorized",
        })

        status, headers, raw = self._http(
            "/orchestration/runs/run-missing/stream",
            origin=origin,
        )
        self.assertEqual(status, 404)
        self.assertEqual(headers.get("access-control-allow-origin"), origin)
        self.assertEqual(json.loads(raw.decode("utf-8")), {
            "error": "run not found",
            "code": "not_found",
        })

        for path in (
                "/orchestration/runs/../stream",
                "/orchestration/runs/..%2F..%2Fsecret/stream",
                "/orchestration/runs/run-bad%3Fid/stream",
                "/orchestration/runs/bad?/stream",
                "/orchestration/runs/" + ("a" * 120) + "/stream"):
            status, _headers, raw = self._http(path, origin=origin)
            self.assertEqual(status, 404, path)
            payload = json.loads(raw.decode("utf-8"))
            self.assertIn("error", payload)

        preflight_origin = "http://127.0.0.1:5174"
        status, headers, raw = self._http(
            "/orchestration/runs/run-rich/stream",
            method="OPTIONS",
            session=None,
            origin=preflight_origin,
            headers={
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers":
                    "X-Agent-Office-Session",
            },
        )
        self.assertEqual(status, 204, raw)
        self.assertEqual(
            headers.get("access-control-allow-origin"), preflight_origin)
        self.assertIn(
            "X-Agent-Office-Session",
            headers.get("access-control-allow-headers", ""),
        )

    def test_headers_ready_and_verbose_log_redaction(self):
        run_id = self._create_run()
        origin = "http://127.0.0.1:5173"
        with self._open_stream(run_id, via_query=True) as stream:
            self.assertEqual(stream.status, 200)
            self.assertEqual(
                stream.headers.get("content-type"),
                "text/event-stream; charset=utf-8",
            )
            self.assertEqual(
                stream.headers.get("cache-control"),
                "no-cache, no-transform",
            )
            self.assertEqual(stream.headers.get("connection"), "close")
            self.assertEqual(stream.headers.get("x-accel-buffering"), "no")
            self.assertEqual(
                stream.headers.get("access-control-allow-origin"), origin)
            ready = stream.next_event("ready", timeout=3.0)
            self.assertEqual(ready["id"], "1")
            self.assertEqual(ready["data"], {
                "runId": run_id,
                "seq": 1,
                "schemaVersion": 1,
                "contractVersion": 1,
            })
            self.assertEqual(
                ready["raw"],
                'id: 1\nevent: ready\n'
                'data: {"runId":"%s","seq":1,'
                '"schemaVersion":1,"contractVersion":1}\n\n' % run_id,
            )
            self.assertNotIn(self.session, stream.raw_text())
            self.assertNotIn(
                self.fake_provider_secret, stream.raw_text())

        def log_is_sanitized():
            text = self._log_text()
            return "[redacted]" in text and self.session not in text

        wait_until(
            log_is_sanitized,
            timeout=3.0,
            interval=0.05,
            message="redacted session token in verbose bridge log",
        )
        self.assertNotIn(self.session, self._log_text())

    def test_real_state_changes_emit_incrementing_updates_without_content(self):
        run_id = self._create_run()
        message_body = (
            "AO-STREAM-MESSAGE-BODY-SENTINEL-" + secrets.token_hex(6))
        message_subject = (
            "AO-STREAM-MESSAGE-TITLE-SENTINEL-" + secrets.token_hex(6))
        task_title = "AO-STREAM-TASK-TITLE-SENTINEL-" + secrets.token_hex(6)
        task_spec = "AO-STREAM-TASK-SPEC-SENTINEL-" + secrets.token_hex(6)
        with self._open_stream(run_id) as stream:
            self.assertEqual(stream.status, 200)
            ready = stream.next_event("ready", timeout=3.0)
            self.assertEqual(ready["data"], {
                "runId": run_id,
                "seq": 1,
                "schemaVersion": 1,
                "contractVersion": 1,
            })

            status, _headers, raw = self._http(
                "/orchestration/runs/%s/messages" % run_id,
                method="POST",
                body={
                    "type": "user",
                    "subject": message_subject,
                    "body": message_body,
                },
            )
            self.assertEqual(
                status, 201, raw.decode("utf-8", errors="replace"))
            first = stream.next_event("update", timeout=3.0)
            self.assertEqual(first["id"], "2")
            self.assertEqual(set(first["data"]), {
                "runId", "seq", "updatedAt",
                "schemaVersion", "contractVersion"})
            self.assertEqual(first["data"]["runId"], run_id)
            self.assertEqual(first["data"]["seq"], 2)
            self.assertRegex(
                first["data"]["updatedAt"],
                r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$",
            )

            status, _headers, raw = self._http(
                "/orchestration/runs/%s/tasks" % run_id,
                method="POST",
                body={"title": task_title, "spec": task_spec},
            )
            self.assertEqual(
                status, 201, raw.decode("utf-8", errors="replace"))
            second = stream.next_event("update", timeout=3.0)
            self.assertEqual(second["id"], "3")
            self.assertEqual(set(second["data"]), {
                "runId", "seq", "updatedAt",
                "schemaVersion", "contractVersion"})
            self.assertEqual(second["data"]["seq"], 3)

            response_text = stream.raw_text()
            for forbidden in (
                    self.session, self.fake_provider_secret,
                    message_body, message_subject,
                    task_title, task_spec):
                self.assertNotIn(forbidden, response_text)
            for frame in stream.frames:
                if frame["event"] in ("ready", "update"):
                    expected = {
                        "runId", "seq",
                        "schemaVersion", "contractVersion"}
                    if frame["event"] == "update":
                        expected.add("updatedAt")
                    self.assertEqual(set(frame["data"]), expected)

    def test_heartbeat_timeout_end_and_connection_close(self):
        run_id = self._create_run()
        started = time.monotonic()
        with self._open_stream(run_id) as stream:
            self.assertEqual(stream.status, 200)
            ready = stream.next_event("ready", timeout=3.0)
            self.assertEqual(ready["id"], "1")
            ping = stream.next_comment("ping", timeout=3.0)
            self.assertEqual(ping["raw"], ": ping\n\n")
            end = stream.next_event("end", timeout=6.0)
            elapsed = time.monotonic() - started
            self.assertIsNone(end["id"])
            self.assertEqual(end["data"], {
                "runId": run_id,
                "reason": "timeout",
                "schemaVersion": 1,
                "contractVersion": 1,
            })
            self.assertEqual(
                end["raw"],
                'event: end\ndata: {"runId":"%s",'
                '"reason":"timeout","schemaVersion":1,'
                '"contractVersion":1}\n\n' % run_id,
            )
            self.assertTrue(
                stream.wait_closed(timeout=2.0),
                "SSE connection did not close after end event",
            )
            self.assertGreaterEqual(elapsed, 3.5)
            self.assertLess(elapsed, 6.5)
            self.assertFalse(any(
                frame["event"] == "update" for frame in stream.frames))

    def test_open_stream_does_not_block_health_or_run_api(self):
        run_id = self._create_run()
        with self._open_stream(run_id) as stream:
            stream.next_event("ready", timeout=3.0)
            started = time.monotonic()
            status, _headers, raw = self._http(
                "/health", session=None, origin=None, timeout=2.0)
            health_elapsed = time.monotonic() - started
            self.assertEqual(status, 200, raw)
            self.assertLess(health_elapsed, 2.0)

            started = time.monotonic()
            status, _headers, raw = self._http(
                "/orchestration/runs/%s" % run_id, timeout=2.0)
            run_elapsed = time.monotonic() - started
            self.assertEqual(status, 200, raw)
            self.assertLess(run_elapsed, 2.0)

    def test_repeated_client_disconnects_keep_bridge_healthy(self):
        run_id = self._create_run()
        for _index in range(6):
            stream = self._open_stream(run_id)
            try:
                self.assertEqual(stream.status, 200)
                stream.next_event("ready", timeout=3.0)
            finally:
                stream.close()

        with self._open_stream(run_id) as probe:
            self.assertEqual(probe.status, 200)
            probe.next_event("ready", timeout=3.0)
            probe.next_comment("ping", timeout=3.0)

        status, _headers, raw = self._http(
            "/health", session=None, origin=None, timeout=2.0)
        self.assertEqual(status, 200, raw)
        self.assertIsNone(self.proc.poll())
        self.assertNotIn("Traceback (most recent call last)", self._log_text())


if __name__ == "__main__":
    unittest.main()
