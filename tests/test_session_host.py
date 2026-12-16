#!/usr/bin/env python3
"""Deterministic tests for the standalone session/process host."""
from __future__ import annotations

import concurrent.futures
import json
import os
import secrets
import shlex
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import session_host as host  # noqa: E402


SCRIPT = ROOT / "session_host.py"
OPENER = build_opener(ProxyHandler({}))
_VALID_TOKEN = object()


def wait_until(predicate, timeout=5.0, interval=0.04, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001 - preserve useful failure cause
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("%s: %r" % (message, last_error))
    raise AssertionError("timed out waiting for %s" % message)


def python_command(code, exec_shell=False):
    command = shlex.join([sys.executable, "-u", "-c", code])
    return ("exec " + command) if exec_shell else command


def read_worker_until_contains(state_dir, session_id, needle, timeout=5.0,
                               cursor=0, max_bytes=host.MAX_READ_BYTES):
    deadline = time.monotonic() + timeout
    chunks = []
    current = cursor
    while time.monotonic() < deadline:
        result = host.read_session_log(
            session_id,
            cursor=current,
            max_bytes=max_bytes,
            state_dir=state_dir,
        )
        if result.get("chunk"):
            chunks.append(result["chunk"])
            current = result["nextCursor"]
        text = "".join(chunks)
        if needle in text:
            return text, current
        if result.get("eof"):
            time.sleep(0.03)
    raise AssertionError(
        "timed out waiting for %r in session %s log" % (needle, session_id))


def read_until_terminal(state_dir, session_id, timeout=5.0, cursor=0,
                        max_bytes=host.MAX_READ_BYTES):
    deadline = time.monotonic() + timeout
    chunks = []
    current = cursor
    while time.monotonic() < deadline:
        result = host.read_session_log(
            session_id,
            cursor=current,
            max_bytes=max_bytes,
            state_dir=state_dir,
        )
        if result.get("chunk"):
            chunks.append(result["chunk"])
            current = result["nextCursor"]
        status = result["session"].get("status")
        if status in host.TERMINAL_STATUSES and result.get("eof"):
            return "".join(chunks), current, result
        time.sleep(0.03)
    raise AssertionError("session %s did not reach a drained terminal state" % session_id)


def http_json(state_dir, method, path, body=None, token=_VALID_TOKEN,
              raw_body=None, headers=None):
    info = json.loads((Path(state_dir) / "daemon.json").read_text(encoding="utf-8"))
    request_headers = {"Accept": "application/json"}
    if token is _VALID_TOKEN:
        request_headers["Authorization"] = "Bearer " + info["token"]
    elif token is not None:
        request_headers["Authorization"] = "Bearer " + str(token)
    if headers:
        request_headers.update(headers)
    data = None
    if raw_body is not None:
        data = raw_body
        request_headers["Content-Type"] = "application/json"
    elif body is not None:
        data = json.dumps(body).encode("utf-8")
        request_headers["Content-Type"] = "application/json"
    url = "http://127.0.0.1:%d%s" % (int(info["port"]), path)
    request = Request(url, data=data, headers=request_headers, method=method)
    try:
        response = OPENER.open(request, timeout=10.0)
        try:
            status = response.getcode()
            raw = response.read()
        finally:
            response.close()
    except HTTPError as exc:
        status = int(exc.code)
        try:
            raw = exc.read()
        finally:
            exc.close()
    payload = json.loads(raw.decode("utf-8"))
    return status, payload


def run_cli(arguments, timeout=15.0, env_extra=None):
    env = dict(os.environ)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env.pop("AGENT_OFFICE_SESSION_HOST_DIR", None)
    env.pop("BRIDGE_STATE_DIR", None)
    env.pop("AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART", None)
    if env_extra:
        env.update(env_extra)
    return subprocess.run(
        [sys.executable, str(SCRIPT)] + list(arguments),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=timeout,
        env=env,
    )


class SessionHostTestCase(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory(prefix="ao-session-host-test-")
        self.root = Path(self._temp.name)
        self._tracked_states = []

    def tearDown(self):
        cleanup_errors = []
        for state_dir in reversed(self._tracked_states):
            try:
                self._cleanup_state(state_dir)
            except Exception as exc:  # noqa: BLE001
                cleanup_errors.append(exc)
        self._temp.cleanup()
        if cleanup_errors:
            raise cleanup_errors[0]

    def state_dir(self, name="state"):
        path = self.root / name
        if path not in self._tracked_states:
            self._tracked_states.append(path)
        return path

    def _stop_active_sessions(self, state_dir, grace=0.25):
        listing = host.list_sessions(
            state_dir=state_dir, include_released=True, autostart=False)
        for item in listing.get("sessions", []):
            liveness = item.get("liveness") or {}
            active = item.get("status") in host.ACTIVE_STATUSES
            lingering = bool(liveness.get("groupAlive"))
            if active or lingering:
                try:
                    host.stop_session(
                        item["id"],
                        reason="test_cleanup",
                        grace_seconds=grace,
                        state_dir=state_dir,
                        autostart=False,
                    )
                except host.SessionHostError:
                    pass

    def _cleanup_state(self, state_dir):
        state_dir = Path(state_dir)
        if not state_dir.exists():
            return
        info = host._load_daemon_info(state_dir)
        healthy = bool(info is not None and host._health_check(info, timeout=0.3))
        metadata_files = list((state_dir / "sessions").glob("*.json")) \
            if (state_dir / "sessions").is_dir() else []

        if healthy:
            try:
                self._stop_active_sessions(state_dir)
            except Exception:
                pass
            try:
                host.shutdown_daemon(state_dir)
            except Exception:
                pass
        elif metadata_files:
            # A crash test may have left the daemon dead while a wrapper or
            # command is still alive. Let a new daemon adopt and stop it.
            try:
                host.ensure_daemon(state_dir, timeout=3.0)
                self._stop_active_sessions(state_dir)
                host.shutdown_daemon(state_dir)
            except Exception:
                pass

        # Final safety net for a failed test: only signal a process group when
        # the recorded procStart still matches, avoiding PID-reuse mistakes.
        for metadata_path in list((state_dir / "sessions").glob("*.json")) \
                if (state_dir / "sessions").is_dir() else []:
            meta = host._read_json_file(metadata_path)
            if not isinstance(meta, dict):
                continue
            pid = host._positive_int(meta.get("pid"))
            pgid = host._positive_int(meta.get("pgid"))
            stored_start = meta.get("procStart")
            if pid is None:
                continue
            alive, _, _, matches = host._pid_identity_state(pid, stored_start)
            if alive and matches and pgid:
                try:
                    os.killpg(pgid, signal.SIGKILL)
                except OSError:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except OSError:
                        pass
                wait_until(
                    lambda p=pid: not host._pid_alive(p),
                    timeout=1.0,
                    interval=0.02,
                    message="cleanup process exit",
                )

        info = host._load_daemon_info(state_dir)
        if info is not None:
            host._reap_child_nonblocking(info["pid"])
            if host._pid_alive(info["pid"]):
                try:
                    os.kill(info["pid"], signal.SIGTERM)
                except OSError:
                    pass
                deadline = time.monotonic() + 1.0
                while time.monotonic() < deadline and host._pid_alive(info["pid"]):
                    host._reap_child_nonblocking(info["pid"])
                    time.sleep(0.03)

    def _kill_daemon_hard(self, state_dir):
        info = host._load_daemon_info(state_dir)
        self.assertIsNotNone(info)
        pid = info["pid"]
        os.kill(pid, signal.SIGKILL)
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            try:
                waited, _ = os.waitpid(pid, os.WNOHANG)
                if waited == pid:
                    return pid
            except ChildProcessError:
                if not host._pid_alive(pid):
                    return pid
            except OSError:
                if not host._pid_alive(pid):
                    return pid
            if not host._pid_alive(pid):
                return pid
            time.sleep(0.02)
        self.fail("daemon pid %s did not die" % pid)


class DaemonAndProtocolTests(SessionHostTestCase):
    def test_daemon_lifecycle_auth_permissions_and_single_instance(self):
        state = self.state_dir()
        with self.assertRaises(host.SessionHostError) as ctx:
            host.ensure_daemon(state, autostart=False)
        self.assertEqual(ctx.exception.code, "daemon_unavailable")
        self.assertFalse((state / "daemon.json").exists())

        info = host.ensure_daemon(state)
        self.assertEqual(state.stat().st_mode & 0o777, 0o700)
        daemon_path = state / "daemon.json"
        self.assertEqual(daemon_path.stat().st_mode & 0o777, 0o600)
        daemon_payload = json.loads(daemon_path.read_text(encoding="utf-8"))
        self.assertEqual(daemon_payload["pid"], info["pid"])
        self.assertEqual(daemon_payload["port"], info["port"])
        self.assertEqual(len(daemon_payload["token"]), 64)
        self.assertIn("startedAt", daemon_payload)
        self.assertIn("version", daemon_payload)
        self.assertNotIn("token", info)
        self.assertEqual((state / "daemon.lock").stat().st_mode & 0o777, 0o600)
        self.assertEqual((state / "daemon.log").stat().st_mode & 0o777, 0o600)

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: host.ensure_daemon(state), range(8)))
        self.assertEqual({item["pid"] for item in results}, {info["pid"]})
        self.assertEqual({item["port"] for item in results}, {info["port"]})
        ready_lines = [
            line for line in (state / "daemon.log").read_text(
                encoding="utf-8").splitlines()
            if "daemon ready" in line
        ]
        self.assertEqual(len(ready_lines), 1)
        duplicate = run_cli(["serve", "--state-dir", str(state)], timeout=3.0)
        self.assertNotEqual(duplicate.returncode, 0)
        self.assertEqual(
            json.loads(duplicate.stderr)["code"], "daemon_already_running")

        status_code, body = http_json(state, "GET", "/sessions", token=None)
        self.assertEqual(status_code, 401)
        self.assertEqual(body["code"], "unauthorized")
        status_code, body = http_json(state, "PUT", "/sessions", token=None)
        self.assertEqual(status_code, 401)
        self.assertEqual(body["code"], "unauthorized")
        status_code, body = http_json(
            state, "GET", "/sessions", token="wrong-token")
        self.assertEqual(status_code, 401)
        self.assertEqual(body["code"], "unauthorized")
        status_code, body = http_json(state, "GET", "/sessions", token=None, headers={
            "X-Agent-Office-Session-Host": daemon_payload["token"]})
        self.assertEqual(status_code, 200)
        self.assertIn("sessions", body)

        status_code, _ = http_json(state, "GET", "/health", token=None)
        self.assertEqual(status_code, 401)
        status_code, health = http_json(state, "GET", "/health")
        self.assertEqual(status_code, 200)
        self.assertTrue(health["ok"])
        self.assertNotIn("token", json.dumps(health))

        status_code, body = http_json(
            state, "POST", "/sessions", raw_body=b"{")
        self.assertEqual(status_code, 400)
        self.assertEqual(body["code"], "invalid_json")
        status_code, body = http_json(
            state, "GET", "/sessions/sess-doesnotexist")
        self.assertEqual(status_code, 404)
        self.assertEqual(body["code"], "not_found")

        second_state = self.state_dir("no-autostart-state")
        result = run_cli(
            ["status", "sess-doesnotexist", "--state-dir", str(second_state)],
            env_extra={"AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART": "1"},
        )
        self.assertNotEqual(result.returncode, 0)
        error = json.loads(result.stderr)
        self.assertEqual(error["code"], "daemon_unavailable")
        self.assertFalse((second_state / "daemon.json").exists())
        third_state = self.state_dir("no-autostart-flag-state")
        result = run_cli([
            "status", "sess-doesnotexist",
            "--state-dir", str(third_state),
            "--no-autostart",
        ])
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stderr)["code"], "daemon_unavailable")
        self.assertFalse((third_state / "daemon.json").exists())

    def test_state_directory_precedence(self):
        home = Path(os.path.abspath(str(self.root / "home")))
        env_host = Path(os.path.abspath(str(self.root / "env-host")))
        bridge = Path(os.path.abspath(str(self.root / "bridge")))
        explicit = Path(os.path.abspath(str(self.root / "explicit")))
        with mock.patch.dict(os.environ, {
            "HOME": str(home),
            "AGENT_OFFICE_SESSION_HOST_DIR": str(env_host),
            "BRIDGE_STATE_DIR": str(bridge),
        }, clear=True):
            self.assertEqual(host.resolve_state_dir(explicit), explicit)
            self.assertEqual(host.resolve_state_dir(), env_host)
        with mock.patch.dict(os.environ, {
            "HOME": str(home),
            "BRIDGE_STATE_DIR": str(bridge),
        }, clear=True):
            self.assertEqual(
                host.resolve_state_dir(), bridge / "session-host")
        with mock.patch.dict(os.environ, {"HOME": str(home)}, clear=True):
            self.assertEqual(
                host.resolve_state_dir(),
                home / ".agent-office" / "session-host",
            )

    def test_graceful_daemon_shutdown_preserves_child(self):
        state = self.state_dir()
        first_info = host.ensure_daemon(state)
        session = host.start_session(
            python_command(
                "import time; print('ready', flush=True); time.sleep(30)"),
            cwd=self.root,
            state_dir=state,
        )
        sid = session["id"]
        child_pid = session["pid"]
        read_worker_until_contains(state, sid, "ready")

        os.kill(first_info["pid"], signal.SIGTERM)
        wait_until(
            lambda: not host._pid_alive(first_info["pid"]),
            timeout=3.0,
            message="daemon SIGTERM exit",
        )
        self.assertFalse((state / "daemon.json").exists())
        self.assertFalse((state / "daemon.lock").exists())
        self.assertTrue(host._pid_alive(child_pid))

        second_info = host.ensure_daemon(state)
        self.assertNotEqual(second_info["pid"], first_info["pid"])
        adopted = host.get_session(sid, state_dir=state)
        self.assertEqual(adopted["status"], "running")
        self.assertTrue(adopted["adopted"])
        self.assertEqual(adopted["pid"], child_pid)
        stopped = host.stop_session(sid, grace_seconds=1.0, state_dir=state)
        self.assertEqual(stopped["status"], "stopped")
        self.assertTrue(stopped["stopProof"]["confirmed"])


class SessionExecutionTests(SessionHostTestCase):
    def test_start_status_incremental_read_and_wait(self):
        state = self.state_dir()
        cwd = self.root / "working-dir"
        cwd.mkdir()
        host.ensure_daemon(state)
        code = (
            "import os,sys,time\n"
            "print('alpha-start-你好', flush=True)\n"
            "print('stderr-beta-世界', file=sys.stderr, flush=True)\n"
            "time.sleep(0.45)\n"
            "print('cwd=' + os.getcwd(), flush=True)\n"
            "print('omega-end-终', flush=True)\n"
        )
        session = host.start_session(
            python_command(code),
            cwd=str(cwd),
            label="two-stage",
            state_dir=state,
        )
        sid = session["id"]
        self.assertFalse(session["replayed"])
        self.assertIn(session["status"], ("running", "running_unverified"))
        self.assertGreater(session["pid"], 0)
        self.assertEqual(session["pgid"], session["pid"])
        self.assertEqual(session["label"], "two-stage")
        self.assertEqual(session["cwd"], str(cwd.resolve()))
        self.assertTrue(session["commandPreview"].startswith("sha256:"))
        self.assertNotIn("env", session)
        self.assertNotIn("token", session)

        status = host.get_session(sid, state_dir=state)
        self.assertEqual(status["status"], "running")
        self.assertTrue(status["verified"])
        self.assertEqual(status["liveness"]["identityState"], "match")

        cursor = 0
        pieces = []
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            result = host.read_session_log(
                sid, cursor=cursor, max_bytes=4, state_dir=state)
            self.assertIn(result["session"]["id"], (sid,))
            chunk = result["chunk"]
            if chunk:
                advance = result["nextCursor"] - cursor
                self.assertGreater(advance, 0)
                self.assertEqual(len(chunk.encode("utf-8")), advance)
                pieces.append(chunk)
                cursor = result["nextCursor"]
            if "alpha-start-你好" in "".join(pieces):
                break
            if result["eof"]:
                time.sleep(0.03)
        self.assertIn("alpha-start-你好", "".join(pieces))
        self.assertNotIn("\ufffd", "".join(pieces))

        final_wait = host.wait_session(sid, timeout_seconds=5.0, state_dir=state)
        self.assertEqual(final_wait["status"], "exited")
        self.assertEqual(final_wait["exitCode"], 0)
        self.assertFalse(final_wait["timedOut"])
        self.assertTrue(final_wait["verified"])
        self.assertTrue(final_wait["endedAt"])
        self.assertFalse(final_wait["waitTimedOut"])

        while True:
            result = host.read_session_log(
                sid, cursor=cursor, max_bytes=4, state_dir=state)
            if result["chunk"]:
                advance = result["nextCursor"] - cursor
                self.assertEqual(len(result["chunk"].encode("utf-8")), advance)
                pieces.append(result["chunk"])
                cursor = result["nextCursor"]
            if result["eof"]:
                self.assertGreaterEqual(cursor, result["totalBytes"])
                self.assertEqual(cursor, result["totalBytes"])
                break
        full_log = "".join(pieces)
        self.assertNotIn("\ufffd", full_log)
        self.assertIn("stderr-beta-世界", full_log)
        self.assertIn("cwd=" + str(cwd.resolve()), full_log)
        self.assertIn("omega-end-终", full_log)
        self.assertLess(full_log.index("alpha-start-你好"), full_log.index("omega-end-终"))

        nonzero = host.start_session(
            python_command("import sys; sys.exit(7)"),
            cwd=self.root,
            state_dir=state,
        )
        result = host.wait_session(
            nonzero["id"], timeout_seconds=5.0, state_dir=state)
        self.assertEqual(result["status"], "exited")
        self.assertEqual(result["exitCode"], 7)
        self.assertTrue(result["endedAt"])

        with self.assertRaises(host.SessionHostError) as ctx:
            host.start_session(
                python_command("print('nope')"),
                cwd=str(self.root / "missing-directory"),
                state_dir=state,
            )
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(ctx.exception.code, "invalid_cwd")
        with self.assertRaises(host.SessionHostError) as ctx:
            host.start_session("", cwd=self.root, state_dir=state)
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(ctx.exception.code, "bad_request")

    def test_request_id_is_idempotent_under_concurrency(self):
        state = self.state_dir()
        host.ensure_daemon(state)
        counter = self.root / "counter.txt"
        code = (
            "import os,time\n"
            "with open(%r, 'a', encoding='utf-8') as f:\n"
            "    f.write(str(os.getpid()) + '\\n')\n"
            "time.sleep(0.45)\n"
        ) % str(counter)
        command = python_command(code)

        barrier = threading.Barrier(5)

        def invoke(_index):
            barrier.wait(timeout=3.0)
            return host.start_session(
                command,
                cwd=self.root,
                request_id="req-concurrent-1",
                state_dir=state,
            )

        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(invoke, range(5)))
        self.assertEqual(len({item["id"] for item in results}), 1)
        self.assertEqual(len({item["pid"] for item in results}), 1)
        self.assertEqual(sum(1 for item in results if not item["replayed"]), 1)
        self.assertEqual(sum(1 for item in results if item["replayed"]), 4)
        wait_until(
            lambda: counter.exists() and counter.read_text(encoding="utf-8").strip(),
            timeout=2.0,
            message="first idempotent command start",
        )
        self.assertEqual(len(counter.read_text(encoding="utf-8").splitlines()), 1)

        sid = results[0]["id"]
        host.wait_session(sid, timeout_seconds=5.0, state_dir=state)
        self.assertEqual(len(counter.read_text(encoding="utf-8").splitlines()), 1)

        other = host.start_session(
            python_command("import time; time.sleep(0.05)"),
            cwd=self.root,
            request_id="req-other-2",
            state_dir=state,
        )
        self.assertFalse(other["replayed"])
        self.assertNotEqual(other["id"], sid)
        host.wait_session(other["id"], timeout_seconds=5.0, state_dir=state)

    def test_stop_graceful_and_already_exited_are_idempotent(self):
        state = self.state_dir()
        host.ensure_daemon(state)
        session = host.start_session(
            python_command(
                "import time; print('ready', flush=True); time.sleep(30)",
                exec_shell=True,
            ),
            cwd=self.root,
            state_dir=state,
        )
        sid = session["id"]
        pid = session["pid"]
        pgid = session["pgid"]
        read_worker_until_contains(state, sid, "ready")

        stopped = host.stop_session(
            sid, reason="graceful-test", grace_seconds=2.0, state_dir=state)
        self.assertEqual(stopped["status"], "stopped")
        self.assertFalse(stopped["alreadySettled"])
        proof = stopped["stopProof"]
        self.assertTrue(proof["confirmed"])
        self.assertTrue(proof["signaled"])
        self.assertIn("SIGTERM", proof["signalSequence"])
        self.assertFalse(proof["forced"])
        self.assertFalse(proof["pidAlive"])
        self.assertFalse(proof["groupAlive"])
        self.assertEqual(proof["reason"], "graceful-test")
        self.assertFalse(host._pid_alive(pid))
        self.assertFalse(host._group_alive(pgid))

        again = host.stop_session(sid, grace_seconds=2.0, state_dir=state)
        self.assertTrue(again["alreadySettled"])
        self.assertEqual(again["status"], "stopped")
        self.assertEqual(again["stopProof"], proof)

        exited = host.start_session(
            python_command("import sys; print('bye', flush=True); sys.exit(4)"),
            cwd=self.root,
            state_dir=state,
        )
        exited = host.wait_session(
            exited["id"], timeout_seconds=5.0, state_dir=state)
        self.assertEqual(exited["status"], "exited")
        self.assertEqual(exited["exitCode"], 4)
        idempotent = host.stop_session(exited["id"], state_dir=state)
        self.assertTrue(idempotent["alreadySettled"])
        self.assertEqual(idempotent["status"], "exited")
        self.assertEqual(idempotent["exitCode"], 4)
        self.assertIsNone(idempotent["stopProof"])

    def test_stop_escalates_to_sigkill_when_process_ignores_sigterm(self):
        state = self.state_dir()
        host.ensure_daemon(state)
        code = (
            "import signal,time\n"
            "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
            "print('ready', flush=True)\n"
            "time.sleep(30)\n"
        )
        session = host.start_session(
            python_command(code, exec_shell=True),
            cwd=self.root,
            state_dir=state,
        )
        sid = session["id"]
        read_worker_until_contains(state, sid, "ready")
        started = time.monotonic()
        stopped = host.stop_session(
            sid, reason="forced-test", grace_seconds=0.25, state_dir=state)
        elapsed = time.monotonic() - started
        self.assertLess(elapsed, 3.0)
        self.assertEqual(stopped["status"], "stopped")
        proof = stopped["stopProof"]
        self.assertTrue(proof["confirmed"])
        self.assertTrue(proof["forced"])
        self.assertEqual(proof["signalSequence"], ["SIGTERM", "SIGKILL"])
        self.assertFalse(proof["pidAlive"])
        self.assertFalse(proof["groupAlive"])
        self.assertEqual(stopped["signal"], "SIGKILL")
        exit_file = json.loads(Path(stopped["exitPath"]).read_text(encoding="utf-8"))
        self.assertEqual(exit_file["signal"], "SIGKILL")
        self.assertEqual(proof["exitCode"], exit_file["exitCode"])
        self.assertFalse(host._group_alive(session["pgid"]))

    def test_release_requires_terminal_retains_evidence_and_filters_list(self):
        state = self.state_dir()
        host.ensure_daemon(state)
        session = host.start_session(
            python_command(
                "import time; print('ready', flush=True); time.sleep(30)",
                exec_shell=True,
            ),
            cwd=self.root,
            state_dir=state,
        )
        sid = session["id"]
        read_worker_until_contains(state, sid, "ready")
        with self.assertRaises(host.SessionHostError) as ctx:
            host.release_session(sid, state_dir=state)
        self.assertEqual(ctx.exception.code, "session_active")
        self.assertEqual(ctx.exception.status, 409)
        still_running = host.get_session(sid, state_dir=state)
        self.assertEqual(still_running["status"], "running")
        self.assertTrue(host._pid_alive(still_running["pid"]))

        stopped = host.stop_session(sid, grace_seconds=1.0, state_dir=state)
        log_path = Path(stopped["logPath"])
        exit_path = Path(stopped["exitPath"])
        self.assertTrue(log_path.exists())
        self.assertTrue(exit_path.exists())

        released = host.release_session(sid, state_dir=state)
        self.assertEqual(released["status"], "released")
        self.assertFalse(released["alreadyReleased"])
        proof = released["releaseProof"]
        self.assertTrue(proof["confirmed"])
        self.assertEqual(proof["statusAtRelease"], "stopped")
        self.assertTrue(proof["logRetained"])
        self.assertTrue(log_path.exists())
        self.assertTrue(exit_path.exists())

        repeated = host.release_session(sid, state_dir=state)
        self.assertTrue(repeated["alreadyReleased"])
        self.assertEqual(repeated["releaseProof"], proof)
        read_back = host.read_session_log(sid, state_dir=state)
        self.assertEqual(read_back["session"]["status"], "released")

        default_list = host.list_sessions(state_dir=state)
        self.assertNotIn(sid, [item["id"] for item in default_list["sessions"]])
        all_list = host.list_sessions(
            state_dir=state, include_released=True)
        self.assertIn(sid, [item["id"] for item in all_list["sessions"]])

    def test_log_cap_truncates_and_marks_session(self):
        state = self.state_dir()
        host.ensure_daemon(state)
        size = host.MAX_LOG_BYTES + 4096
        session = host.start_session(
            python_command(
                "import sys; sys.stdout.write('x' * %d); sys.stdout.flush()" % size),
            cwd=self.root,
            state_dir=state,
        )
        sid = session["id"]
        final_wait = host.wait_session(
            sid, timeout_seconds=10.0, state_dir=state)
        self.assertEqual(final_wait["status"], "exited")
        status = wait_until(
            lambda: host.get_session(sid, state_dir=state)
            if host.get_session(sid, state_dir=state)["logTruncated"] else None,
            timeout=3.0,
            message="logTruncated metadata",
        )
        self.assertTrue(status["verified"])
        self.assertEqual(Path(status["logPath"]).stat().st_size, host.MAX_LOG_BYTES)

        first = host.read_session_log(
            sid, cursor=0, max_bytes=host.MAX_READ_BYTES, state_dir=state)
        self.assertEqual(len(first["chunk"].encode("utf-8")), host.MAX_READ_BYTES)
        self.assertEqual(first["totalBytes"], host.MAX_LOG_BYTES)
        self.assertFalse(first["eof"])
        last_cursor = host.MAX_LOG_BYTES - 16
        tail = host.read_session_log(
            sid, cursor=last_cursor, max_bytes=host.MAX_READ_BYTES, state_dir=state)
        self.assertEqual(tail["nextCursor"], host.MAX_LOG_BYTES)
        self.assertTrue(tail["eof"])
        self.assertEqual(len(tail["chunk"]), 16)


class RecoveryAndSecurityTests(SessionHostTestCase):
    def test_daemon_crash_child_continues_and_new_daemon_adopts(self):
        state = self.state_dir()
        first = host.ensure_daemon(state)
        code = (
            "import time\n"
            "print('before-crash', flush=True)\n"
            "for index in range(16):\n"
            "    time.sleep(0.1)\n"
            "    print('tick-%02d' % index, flush=True)\n"
            "print('after-crash', flush=True)\n"
        )
        session = host.start_session(
            python_command(code), cwd=self.root, state_dir=state)
        sid = session["id"]
        child_pid = session["pid"]
        read_worker_until_contains(state, sid, "before-crash")
        log_path = Path(session["logPath"])
        size_before = log_path.stat().st_size

        killed_pid = self._kill_daemon_hard(state)
        self.assertEqual(killed_pid, first["pid"])
        self.assertTrue(host._pid_alive(child_pid))
        wait_until(
            lambda: log_path.stat().st_size > size_before,
            timeout=2.5,
            message="log growth while daemon is dead",
        )

        second = host.ensure_daemon(state, timeout=5.0)
        self.assertNotEqual(second["pid"], first["pid"])
        status = host.get_session(sid, state_dir=state, autostart=False)
        self.assertEqual(status["status"], "running")
        self.assertTrue(status["adopted"])
        self.assertEqual(status["pid"], child_pid)

        final = host.wait_session(
            sid, timeout_seconds=8.0, state_dir=state, autostart=False)
        self.assertEqual(final["status"], "exited")
        self.assertEqual(final["exitCode"], 0)
        text, _cursor, latest = read_until_terminal(
            state, sid, timeout=5.0, max_bytes=7)
        self.assertNotIn("\ufffd", text)
        self.assertIn("before-crash", text)
        self.assertIn("tick-00", text)
        self.assertIn("after-crash", text)
        self.assertTrue(latest["eof"])
        exit_file = json.loads(Path(final["exitPath"]).read_text(encoding="utf-8"))
        self.assertEqual(exit_file["exitCode"], 0)
        self.assertEqual(final["exitCode"], exit_file["exitCode"])

    def test_daemon_crash_child_finishes_while_down_then_is_reconciled(self):
        state = self.state_dir()
        first = host.ensure_daemon(state)
        session = host.start_session(
            python_command(
                "import sys,time\n"
                "print('started', flush=True)\n"
                "time.sleep(0.35)\n"
                "print('finished', flush=True)\n"
                "sys.exit(6)\n"),
            cwd=self.root,
            state_dir=state,
        )
        sid = session["id"]
        read_worker_until_contains(state, sid, "started")
        self._kill_daemon_hard(state)
        wait_until(
            lambda: Path(session["exitPath"]).exists(),
            timeout=3.0,
            message="exit evidence while daemon is dead",
        )
        self.assertFalse(host._pid_alive(session["pid"]))

        second = host.ensure_daemon(state, timeout=5.0)
        self.assertNotEqual(second["pid"], first["pid"])
        status = host.get_session(sid, state_dir=state, autostart=False)
        self.assertEqual(status["status"], "exited")
        self.assertEqual(status["exitCode"], 6)
        self.assertTrue(status["verified"])
        self.assertTrue(status["endedAt"])
        self.assertTrue(status["adopted"])
        text, _, _ = read_until_terminal(state, sid, timeout=5.0)
        self.assertIn("started", text)
        self.assertIn("finished", text)

    def test_daemon_crash_then_new_daemon_can_stop_running_child(self):
        state = self.state_dir()
        first = host.ensure_daemon(state)
        session = host.start_session(
            python_command(
                "import time; print('ready', flush=True); time.sleep(30)",
                exec_shell=True,
            ),
            cwd=self.root,
            state_dir=state,
        )
        sid = session["id"]
        read_worker_until_contains(state, sid, "ready")
        self._kill_daemon_hard(state)
        self.assertTrue(host._pid_alive(session["pid"]))

        second = host.ensure_daemon(state, timeout=5.0)
        self.assertNotEqual(second["pid"], first["pid"])
        adopted = host.get_session(sid, state_dir=state, autostart=False)
        self.assertEqual(adopted["status"], "running")
        self.assertTrue(adopted["adopted"])
        stopped = host.stop_session(
            sid, reason="post-crash-stop", grace_seconds=1.0,
            state_dir=state, autostart=False)
        self.assertEqual(stopped["status"], "stopped")
        self.assertTrue(stopped["stopProof"]["confirmed"])
        self.assertFalse(stopped["stopProof"]["pidAlive"])
        self.assertFalse(stopped["stopProof"]["groupAlive"])
        self.assertFalse(host._pid_alive(session["pid"]))

    def test_timeout_when_daemon_alive_and_when_daemon_crashes(self):
        state = self.state_dir()
        host.ensure_daemon(state)
        session = host.start_session(
            python_command(
                "import time; print('ready', flush=True); time.sleep(30)",
                exec_shell=True,
            ),
            cwd=self.root,
            timeout=0.45,
            state_dir=state,
        )
        sid = session["id"]
        final = host.wait_session(
            sid, timeout_seconds=5.0, state_dir=state)
        self.assertEqual(final["status"], "stopped")
        self.assertTrue(final["timedOut"])
        proof = final["stopProof"]
        self.assertTrue(proof["confirmed"])
        self.assertTrue(proof["timedOut"])
        self.assertEqual(proof["reason"], "timeout")
        self.assertIn("SIGTERM", proof["signalSequence"])
        exit_file = json.loads(Path(final["exitPath"]).read_text(encoding="utf-8"))
        self.assertTrue(exit_file["timedOut"])
        self.assertEqual(exit_file["reason"], "timeout")

        crash_state = self.state_dir("crash-timeout-state")
        first = host.ensure_daemon(crash_state)
        session = host.start_session(
            python_command(
                "import time; print('ready', flush=True); time.sleep(30)",
                exec_shell=True,
            ),
            cwd=self.root,
            timeout=0.5,
            state_dir=crash_state,
        )
        sid = session["id"]
        read_worker_until_contains(crash_state, sid, "ready")
        self._kill_daemon_hard(crash_state)
        wait_until(
            lambda: Path(session["exitPath"]).exists(),
            timeout=3.0,
            message="wrapper timeout after daemon crash",
        )
        exit_file = json.loads(
            Path(session["exitPath"]).read_text(encoding="utf-8"))
        self.assertTrue(exit_file["timedOut"])
        self.assertEqual(exit_file["reason"], "timeout")

        second = host.ensure_daemon(crash_state, timeout=5.0)
        self.assertNotEqual(second["pid"], first["pid"])
        status = host.get_session(
            sid, state_dir=crash_state, autostart=False)
        self.assertEqual(status["status"], "stopped")
        self.assertTrue(status["timedOut"])
        self.assertTrue(status["stopProof"]["confirmed"])
        self.assertTrue(status["stopProof"]["timedOut"])

    def test_secrets_are_not_persisted_and_spec_is_removed(self):
        state = self.state_dir()
        host.ensure_daemon(state)
        secret = secrets.token_hex(16)
        command_marker = secrets.token_hex(12)
        code = (
            "import os,time\n"
            "value = os.environ.get('AO_TEST_SECRET', '')\n"
            "print('secret-present' if value else 'secret-missing', len(value), flush=True)\n"
            "time.sleep(30)\n"
        )
        command = python_command(code, exec_shell=True) + " # " + command_marker
        session = host.start_session(
            command,
            cwd=self.root,
            env={"AO_TEST_SECRET": secret},
            state_dir=state,
        )
        sid = session["id"]
        log_text, _ = read_worker_until_contains(
            state, sid, "secret-present 32")
        self.assertNotIn(secret, log_text)
        self.assertNotIn(command_marker, log_text)
        wait_until(
            lambda: not list((state / "specs").iterdir()),
            timeout=2.0,
            message="temporary spec cleanup",
        )

        token = json.loads(
            (state / "daemon.json").read_text(encoding="utf-8"))["token"]
        self.assertEqual(
            (state / "sessions" / (sid + ".json")).stat().st_mode & 0o777,
            0o600,
        )
        self.assertEqual(Path(session["logPath"]).stat().st_mode & 0o777, 0o600)
        self.assertNotIn(
            token, (state / "daemon.log").read_text(encoding="utf-8"))
        files_to_scan = [
            state / "daemon.log",
            state / "daemon.json",
            state / "sessions" / (sid + ".json"),
            state / "sessions" / sid / "exit.json",
        ]
        files_to_scan.extend(
            (state / "sessions" / sid).glob("*.json"))
        for path in files_to_scan:
            if not path.exists():
                continue
            content = path.read_text(encoding="utf-8")
            self.assertNotIn(secret, content, str(path.name))
            self.assertNotIn(command_marker, content, str(path.name))

        metadata = json.loads(
            (state / "sessions" / (sid + ".json")).read_text(encoding="utf-8"))
        self.assertNotIn("env", metadata)
        self.assertNotIn("token", metadata)
        self.assertNotIn("command", metadata)
        self.assertTrue(metadata["commandPreview"].startswith("sha256:"))

        status = host.get_session(sid, state_dir=state)
        listing = host.list_sessions(state_dir=state)
        read = host.read_session_log(sid, state_dir=state)
        serialized = json.dumps(
            {"status": status, "list": listing, "read": read})
        self.assertNotIn(secret, serialized)
        self.assertNotIn(command_marker, serialized)
        self.assertNotIn(token, serialized)
        self.assertNotIn('"env"', serialized)

        host.stop_session(sid, grace_seconds=1.0, state_dir=state)
        final_files = list((state / "sessions" / sid).glob("*.json")) + [
            state / "sessions" / (sid + ".json"),
            state / "daemon.log",
            state / "daemon.json",
        ]
        for path in final_files:
            content = path.read_text(encoding="utf-8")
            self.assertNotIn(secret, content, str(path.name))
            self.assertNotIn(command_marker, content, str(path.name))
            if path.name != "daemon.json":
                self.assertNotIn(token, content, str(path.name))

    def test_pid_reuse_identity_mismatch_never_kills_unrelated_process(self):
        state = self.state_dir()
        host.ensure_daemon(state)
        decoy = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        self.addCleanup(self._terminate_decoy, decoy)

        sid = "sess-forgedidentity"
        session_dir = state / "sessions" / sid
        session_dir.mkdir(mode=0o700)
        metadata = {
            "id": sid,
            "pid": decoy.pid,
            "pgid": decoy.pid,
            "procStart": "deliberately-wrong-start-identity",
            "label": "forged",
            "cwd": str(self.root),
            "status": "running",
            "createdAt": host._now_iso(),
            "startedAt": host._now_iso(),
            "endedAt": None,
            "exitCode": None,
            "signal": None,
            "timedOut": False,
            "requestId": "forged",
            "commandPreview": "sha256:" + ("0" * 64),
            "logPath": str(state / "logs" / (sid + ".log")),
            "exitPath": str(session_dir / "exit.json"),
            "stopProof": None,
            "releaseProof": None,
            "adopted": False,
        }
        host._atomic_write_json(state / "sessions" / (sid + ".json"), metadata)

        status = host.get_session(sid, state_dir=state)
        self.assertEqual(status["status"], "exited_unknown")
        self.assertFalse(status["verified"])
        self.assertIsNone(status["exitCode"])
        self.assertEqual(status["liveness"]["identityState"], "mismatch")
        self.assertEqual(status["proof"]["reason"], "proc_start_mismatch")

        with self.assertRaises(host.SessionHostError) as ctx:
            host.stop_session(sid, grace_seconds=0.2, state_dir=state)
        self.assertEqual(ctx.exception.code, "stop_unverified")
        self.assertEqual(ctx.exception.status, 502)
        self.assertFalse(ctx.exception.payload["stopProof"]["confirmed"])
        self.assertEqual(ctx.exception.payload["stopProof"]["signalSequence"], [])
        self.assertIsNone(decoy.poll(), "unrelated process was signaled")
        after_unverified = host.get_session(sid, state_dir=state)
        self.assertEqual(after_unverified["status"], "exited_unknown")
        self.assertFalse(after_unverified["stopProof"]["confirmed"])

        missing_sid = "sess-missingpid"
        missing_dir = state / "sessions" / missing_sid
        missing_dir.mkdir(mode=0o700)
        missing_meta = dict(metadata)
        missing_meta.update({
            "id": missing_sid,
            "pid": 99999999,
            "pgid": 99999999,
            "procStart": "missing",
            "logPath": str(state / "logs" / (missing_sid + ".log")),
            "exitPath": str(missing_dir / "exit.json"),
        })
        host._atomic_write_json(
            state / "sessions" / (missing_sid + ".json"), missing_meta)
        status = host.get_session(missing_sid, state_dir=state)
        self.assertEqual(status["status"], "exited_unknown")
        self.assertFalse(status["verified"])
        self.assertIsNone(status["exitCode"])
        concluded = host.stop_session(missing_sid, state_dir=state)
        self.assertEqual(concluded["status"], "stopped")
        self.assertIsNone(concluded["exitCode"])
        self.assertTrue(concluded["stopProof"]["confirmed"])
        self.assertTrue(concluded["stopProof"]["alreadyGone"])
        self.assertFalse(concluded["stopProof"]["signaled"])
        self.assertEqual(concluded["stopProof"]["signalSequence"], [])

    def _terminate_decoy(self, proc):
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2.0)


class CliTests(SessionHostTestCase):
    def test_cli_start_status_read_stop_list_and_json_errors(self):
        state = self.state_dir()
        code = (
            "import time\n"
            "print('cli-output', flush=True)\n"
            "time.sleep(30)\n"
        )
        start_proc = run_cli([
            "--state-dir", str(state),
            "start",
            "--cwd", str(self.root),
            "--label", "cli-smoke",
            "--",
            sys.executable, "-u", "-c", code,
        ])
        self.assertEqual(start_proc.returncode, 0, start_proc.stderr)
        started = json.loads(start_proc.stdout)
        sid = started["id"]
        token = json.loads(
            (state / "daemon.json").read_text(encoding="utf-8"))["token"]
        self.assertNotIn(token, start_proc.stdout)

        status_proc = run_cli([
            "status", sid, "--state-dir", str(state),
        ])
        self.assertEqual(status_proc.returncode, 0, status_proc.stderr)
        status = json.loads(status_proc.stdout)
        self.assertEqual(status["id"], sid)
        self.assertEqual(status["label"], "cli-smoke")
        self.assertNotIn(token, status_proc.stdout)

        deadline = time.monotonic() + 5.0
        read_output = None
        while time.monotonic() < deadline:
            read_proc = run_cli([
                "read", sid, "--state-dir", str(state), "--cursor", "0",
            ])
            self.assertEqual(read_proc.returncode, 0, read_proc.stderr)
            read_output = json.loads(read_proc.stdout)
            if "cli-output" in read_output["chunk"]:
                break
            time.sleep(0.05)
        self.assertIn("cli-output", read_output["chunk"])
        self.assertNotIn(token, json.dumps(read_output))

        stop_proc = run_cli([
            "stop", sid,
            "--state-dir", str(state),
            "--reason", "cli-stop",
            "--grace", "1",
        ])
        self.assertEqual(stop_proc.returncode, 0, stop_proc.stderr)
        stopped = json.loads(stop_proc.stdout)
        self.assertEqual(stopped["status"], "stopped")
        self.assertTrue(stopped["stopProof"]["confirmed"])

        list_proc = run_cli([
            "list", "--all", "--state-dir", str(state),
        ])
        self.assertEqual(list_proc.returncode, 0, list_proc.stderr)
        listing = json.loads(list_proc.stdout)
        self.assertIn(sid, [item["id"] for item in listing["sessions"]])

        error_proc = run_cli([
            "status", "sess-doesnotexist", "--state-dir", str(state),
        ])
        self.assertNotEqual(error_proc.returncode, 0)
        self.assertEqual(error_proc.stdout, "")
        error = json.loads(error_proc.stderr)
        self.assertEqual(error["code"], "not_found")

        command_proc = run_cli([
            "start", "--state-dir", str(state),
            "--command", "printf cli-command-ok",
        ])
        self.assertEqual(command_proc.returncode, 0, command_proc.stderr)
        command_session = json.loads(command_proc.stdout)
        waited = host.wait_session(
            command_session["id"], timeout_seconds=5.0, state_dir=state)
        self.assertEqual(waited["status"], "exited")
        self.assertEqual(waited["exitCode"], 0)


if __name__ == "__main__":
    unittest.main()
