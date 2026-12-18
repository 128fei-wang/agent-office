#!/usr/bin/env python3
"""MCP runtime lifecycle, redaction and PID safety tests."""
from __future__ import annotations

import json
import os
import signal
import stat
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import extensions  # noqa: E402
import mcp_runtime  # noqa: E402


class McpRuntimeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-mcp-runtime-")
        self.root = Path(self.tmp.name)
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.store = extensions.ExtensionStore(self.state)
        self.runtimes = []
        self.servers = []

    def tearDown(self):
        for runtime in reversed(self.runtimes):
            for server_id in list(runtime._processes.keys()):
                try:
                    runtime.stop(server_id)
                except Exception:
                    pass
            for proc in list(runtime._processes.values()):
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except OSError:
                    pass
                try:
                    proc.wait(timeout=1.0)
                except Exception:
                    pass
        for server in self.servers:
            try:
                server.shutdown()
            except Exception:
                pass
            try:
                server.server_close()
            except Exception:
                pass
        self.tmp.cleanup()

    def make_runtime(self, **kwargs):
        kwargs.setdefault("stop_grace", 0.4)
        kwargs.setdefault("http_timeout", 0.5)
        runtime = mcp_runtime.McpRuntime(self.state, **kwargs)
        self.runtimes.append(runtime)
        return runtime

    def register_stdio(self, code, name="fake-mcp", env=None):
        return self.store.create_server({
            "name": name,
            "transport": "stdio",
            "command": sys.executable,
            "args": ["-u", "-c", code],
            "env": env or {},
        })["server"]["id"]

    def register_http(self, url, name="fake-http", headers=None):
        return self.store.create_server({
            "name": name,
            "transport": "http",
            "url": url,
            "headers": headers or {},
        })["server"]["id"]

    def wait_for(self, predicate, timeout=5.0):
        deadline = time.monotonic() + timeout
        last = None
        while time.monotonic() < deadline:
            last = predicate()
            if last:
                return last
            time.sleep(0.03)
        self.fail("condition was not met before timeout; last=%r" % (last,))

    def start_probe_http(self, expected_auth=None):
        seen = []

        class Handler(BaseHTTPRequestHandler):
            def do_HEAD(self):
                seen.append(self.headers.get("Authorization"))
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_GET(self):
                seen.append(self.headers.get("Authorization"))
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

            def log_message(self, fmt, *args):
                return

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(
            target=server.serve_forever,
            kwargs={"poll_interval": 0.03},
            daemon=True,
        )
        thread.start()
        self.servers.append(server)
        url = "http://127.0.0.1:%d/mcp" % server.server_address[1]
        return url, seen

    def test_start_status_logs_redaction_duplicate_stop_and_permissions(self):
        secret_env = "env-secret-7f9c31b2"
        secret_auth = "Bearer header-secret-4d2a8c1e"
        code = (
            "import os,time\n"
            "print('READY', flush=True)\n"
            "print('ENV_VALUE=' + os.environ.get('TEST_TOKEN', ''), "
            "flush=True)\n"
            "print('AUTH_VALUE=' + os.environ.get('AUTH_VALUE', ''), "
            "flush=True)\n"
            "time.sleep(30)\n"
        )
        server_id = self.register_stdio(code, env={
            "TEST_TOKEN": secret_env,
            "AUTH_VALUE": secret_auth,
        })
        runtime = self.make_runtime()

        initial = runtime.status(server_id)
        self.assertEqual(initial["status"], "unknown")
        self.assertIsNone(initial["pid"])
        self.assertFalse(initial["processAlive"])

        started = runtime.start(server_id)
        self.assertEqual(started["status"], "running")
        self.assertIsInstance(started["pid"], int)
        self.assertTrue(started["processAlive"])
        self.assertTrue(mcp_runtime._pid_alive(started["pid"]))

        runtime_dir = self.state / "mcp-runtime"
        log_dir = runtime_dir / "logs"
        state_path = runtime_dir / "state.json"
        log_path = log_dir / (server_id + ".log")
        self.assertEqual(stat.S_IMODE(runtime_dir.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(log_dir.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(state_path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(log_path.stat().st_mode), 0o600)

        self.wait_for(
            lambda: "READY" in runtime.logs(server_id, tail=20)["text"])
        logs = runtime.logs(server_id, tail=20)
        status = runtime.status(server_id)
        self.assertIn("READY", logs["text"])
        self.assertIn("***", logs["text"])
        for leaked in (secret_env, secret_auth, "header-secret-4d2a8c1e"):
            self.assertNotIn(leaked, logs["text"])
            self.assertNotIn(leaked, json.dumps(status, ensure_ascii=False))
            self.assertNotIn(
                leaked, state_path.read_text(encoding="utf-8"))
            self.assertNotIn(
                leaked, log_path.read_text(encoding="utf-8"))

        with self.assertRaises(mcp_runtime.McpRuntimeError) as ctx:
            runtime.start(server_id)
        self.assertEqual(ctx.exception.code, "already_running")
        self.assertEqual(ctx.exception.status, 409)

        stopped = runtime.stop(server_id)
        self.assertTrue(stopped["ok"])
        self.assertEqual(stopped["status"], "stopped")
        proof = stopped["stopProof"]
        self.assertTrue(proof["confirmed"])
        self.assertFalse(proof["pidAlive"])
        self.assertFalse(proof["groupAlive"])
        self.assertIn("SIGTERM", proof["signalSequence"])
        self.assertFalse(mcp_runtime._pid_alive(started["pid"]))

        again = runtime.stop(server_id)
        self.assertTrue(again["ok"])
        self.assertTrue(again["alreadyStopped"])
        self.assertTrue(again["stopProof"]["confirmed"])
        self.assertEqual(
            again["stopProof"]["signalSequence"],
            proof["signalSequence"],
        )

    def test_log_file_is_bounded_and_keeps_the_tail(self):
        code = (
            "import sys,time\n"
            "sys.stdout.write('HEAD-' + ('x' * 70000) + '-TAIL-MARKER\\n')\n"
            "sys.stdout.flush()\n"
            "time.sleep(30)\n"
        )
        server_id = self.register_stdio(code)
        runtime = self.make_runtime()
        runtime.start(server_id)
        log_path = self.state / "mcp-runtime" / "logs" / (server_id + ".log")

        def has_tail():
            if not log_path.is_file():
                return False
            return "TAIL-MARKER" in log_path.read_text(
                encoding="utf-8", errors="replace")

        self.wait_for(has_tail)
        self.assertLessEqual(log_path.stat().st_size, 64 * 1024)
        logs = runtime.logs(server_id, tail=5)
        self.assertIn("TAIL-MARKER", logs["text"])
        self.assertLessEqual(len(logs["text"].encode("utf-8")), 64 * 1024)
        status = runtime.status(server_id)
        self.assertIn("TAIL-MARKER", status["logTail"])
        self.assertLessEqual(len(status["logTail"]), 2000)
        runtime.stop(server_id)

    def test_crash_exit_code_and_spawn_failure_are_detected(self):
        code = (
            "import sys,time\n"
            "print('BOOM', flush=True)\n"
            "time.sleep(0.12)\n"
            "sys.exit(7)\n"
        )
        server_id = self.register_stdio(code)
        runtime = self.make_runtime()
        runtime.start(server_id)

        def exited_row():
            row = runtime.status(server_id)
            return row if row["status"] != "running" else None

        final = self.wait_for(exited_row)
        self.assertEqual(final["status"], "failed")
        self.assertEqual(final["exitCode"], 7)
        self.assertEqual(final["errorCode"], "nonzero_exit")
        self.assertFalse(final["processAlive"])
        self.assertIn("BOOM", final["logTail"])

        bad_id = self.store.create_server({
            "name": "missing-command",
            "transport": "stdio",
            "command": str(self.root / "definitely-missing-cli"),
            "args": [],
            "env": {"API_TOKEN": "spawn-secret-9911"},
        })["server"]["id"]
        with self.assertRaises(mcp_runtime.McpRuntimeError) as ctx:
            runtime.start(bad_id)
        self.assertEqual(ctx.exception.code, "spawn_failed")
        self.assertEqual(ctx.exception.status, 500)
        failed = runtime.status(bad_id)
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["errorCode"], "spawn_failed")
        self.assertNotIn(
            "spawn-secret-9911",
            json.dumps(failed, ensure_ascii=False),
        )
        self.assertNotIn(
            "spawn-secret-9911",
            runtime.path.read_text(encoding="utf-8"),
        )

    def test_stop_escalates_to_sigkill_when_term_is_ignored(self):
        code = (
            "import signal,time\n"
            "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
            "print('IGNORE-TERM', flush=True)\n"
            "time.sleep(30)\n"
        )
        server_id = self.register_stdio(code)
        runtime = self.make_runtime(stop_grace=0.15)
        started = runtime.start(server_id)
        self.wait_for(
            lambda: "IGNORE-TERM" in runtime.logs(server_id)["text"])
        stopped = runtime.stop(server_id)
        proof = stopped["stopProof"]
        self.assertTrue(stopped["ok"])
        self.assertTrue(proof["confirmed"])
        self.assertTrue(proof["timedOut"])
        self.assertTrue(proof["forced"])
        self.assertEqual(proof["signalSequence"], ["SIGTERM", "SIGKILL"])
        self.assertFalse(mcp_runtime._pid_alive(started["pid"]))

    def test_reject_unknown_http_transport_and_bad_log_tail(self):
        runtime = self.make_runtime()
        with self.assertRaises(mcp_runtime.McpRuntimeError) as missing:
            runtime.start("mcp-000000000000")
        self.assertEqual(missing.exception.code, "unknown_server")
        self.assertEqual(missing.exception.status, 404)

        auth = "Bearer header-secret-0f3b"
        http_id = self.register_http(
            "http://127.0.0.1:9/mcp",
            headers={"Authorization": auth},
        )
        with self.assertRaises(mcp_runtime.McpRuntimeError) as unsupported:
            runtime.start(http_id)
        self.assertEqual(unsupported.exception.code, "unsupported_transport")
        self.assertEqual(unsupported.exception.status, 400)
        self.assertEqual(runtime.status(http_id)["status"], "unknown")

        stdio_id = self.register_stdio("import time\ntime.sleep(30)\n")
        with self.assertRaises(mcp_runtime.McpRuntimeError) as bad_tail:
            runtime.logs(stdio_id, tail=0)
        self.assertEqual(bad_tail.exception.code, "bad_tail")

    def test_http_health_is_loopback_only_and_redacted(self):
        auth = "Bearer header-secret-local-1234"
        url, seen_auth = self.start_probe_http()
        server_id = self.register_http(
            url, headers={"Authorization": auth})
        runtime = self.make_runtime()
        result = runtime.health(server_id)
        self.assertTrue(result["ok"])
        self.assertTrue(result["healthy"])
        self.assertEqual(result["statusCode"], 200)
        self.assertEqual(seen_auth, [auth])
        self.assertNotIn("header-secret-local-1234", json.dumps(result))

        remote_id = self.register_http(
            "https://example.invalid/mcp",
            name="remote-http",
            headers={"Authorization": auth},
        )
        remote = runtime.health(remote_id)
        self.assertFalse(remote["ok"])
        self.assertEqual(remote["errorCode"], "non_loopback")
        self.assertNotIn("header-secret-local-1234", json.dumps(remote))

    def test_reconcile_never_signals_a_reused_or_unrelated_pid(self):
        forged_id = self.register_stdio("import time\ntime.sleep(30)\n")
        runtime = self.make_runtime()
        runtime.path.write_text(json.dumps({
            "version": 1,
            "servers": {
                forged_id: {
                    "serverId": forged_id,
                    "status": "running",
                    "pid": os.getpid(),
                    "pgid": os.getpgrp(),
                    "procStart": "forged:not-this-process",
                    "observedCommandHash": "deadbeef",
                    "startedAt": "2026-01-01T00:00:00Z",
                    "updatedAt": "2026-01-01T00:00:00Z",
                    "exitCode": None,
                    "stopRequested": False,
                },
            },
        }), encoding="utf-8")
        os.chmod(str(runtime.path), 0o600)

        reloaded = self.make_runtime()
        status = reloaded.status(forged_id)
        self.assertEqual(status["status"], "unknown")
        self.assertEqual(status["identityState"], "mismatch")
        self.assertTrue(status["pidAlive"])
        self.assertFalse(status["processAlive"])
        self.assertFalse(status["identityVerified"])

        stopped = reloaded.stop(forged_id)
        self.assertFalse(stopped["ok"])
        self.assertFalse(stopped["stopProof"]["confirmed"])
        self.assertEqual(stopped["stopProof"]["reason"], "identity_mismatch")
        self.assertFalse(stopped["stopProof"]["signaled"])
        self.assertEqual(os.getpid(), os.getpid())
        self.assertTrue(mcp_runtime._pid_alive(os.getpid()))

        unverifiable_id = self.register_stdio(
            "import time\ntime.sleep(30)\n", name="unverifiable-process")
        state = json.loads(runtime.path.read_text(encoding="utf-8"))
        state["servers"][unverifiable_id] = {
            "serverId": unverifiable_id,
            "status": "running",
            "pid": os.getpid(),
            "pgid": os.getpgrp(),
            "procStart": "",
            "observedCommandHash": "",
            "startedAt": "2026-01-01T00:00:00Z",
            "updatedAt": "2026-01-01T00:00:00Z",
            "exitCode": None,
            "stopRequested": False,
        }
        runtime.path.write_text(
            json.dumps(state), encoding="utf-8")
        os.chmod(str(runtime.path), 0o600)
        verifier = self.make_runtime()
        self.assertEqual(
            verifier.status(unverifiable_id)["identityState"],
            "stored_missing",
        )
        with self.assertRaises(mcp_runtime.McpRuntimeError) as unverified:
            verifier.start(unverifiable_id)
        self.assertEqual(unverified.exception.code, "identity_unverified")
        self.assertEqual(unverified.exception.status, 409)

        lost_id = self.register_stdio(
            "import time\ntime.sleep(30)\n", name="lost-process")
        state = json.loads(runtime.path.read_text(encoding="utf-8"))
        state["servers"][lost_id] = {
            "serverId": lost_id,
            "status": "running",
            "pid": 99999999,
            "pgid": 99999999,
            "procStart": "gone:start",
            "startedAt": "2026-01-01T00:00:00Z",
            "updatedAt": "2026-01-01T00:00:00Z",
            "exitCode": None,
            "stopRequested": False,
        }
        runtime.path.write_text(
            json.dumps(state), encoding="utf-8")
        os.chmod(str(runtime.path), 0o600)
        reconciled = self.make_runtime().status(lost_id)
        self.assertEqual(reconciled["status"], "exited")
        self.assertEqual(reconciled["errorCode"], "process_lost")
        self.assertFalse(reconciled["pidAlive"])

    def test_restart_replaces_process_and_lists_statuses(self):
        code = "import time\nprint('UP', flush=True)\ntime.sleep(30)\n"
        server_id = self.register_stdio(code)
        runtime = self.make_runtime()
        first = runtime.start(server_id)
        first_pid = first["pid"]
        restarted = runtime.restart(server_id)
        self.assertTrue(restarted["restarted"])
        self.assertEqual(restarted["status"], "running")
        self.assertNotEqual(restarted["pid"], first_pid)
        self.assertTrue(restarted["previousStopProof"]["confirmed"])
        self.assertFalse(mcp_runtime._pid_alive(first_pid))
        self.assertTrue(mcp_runtime._pid_alive(restarted["pid"]))

        listing = runtime.list_status()
        self.assertEqual(listing["count"], 1)
        self.assertEqual(listing["servers"][0]["serverId"], server_id)
        self.assertEqual(listing["servers"][0]["status"], "running")
        runtime.stop(server_id)

    def test_stop_from_another_runtime_is_not_overwritten_by_old_reader(self):
        code = "import time\nprint('UP', flush=True)\ntime.sleep(30)\n"
        server_id = self.register_stdio(code)
        owner = self.make_runtime()
        started = owner.start(server_id)
        strict_stopper = self.make_runtime()
        stopped = strict_stopper.stop(server_id)
        self.assertTrue(stopped["stopProof"]["confirmed"])
        self.assertFalse(mcp_runtime._pid_alive(started["pid"]))
        time.sleep(0.15)
        final = owner.status(server_id)
        self.assertEqual(final["status"], "stopped")
        self.assertTrue(final["stopProof"]["confirmed"])
        self.assertFalse(final["processAlive"])


if __name__ == "__main__":
    unittest.main()
