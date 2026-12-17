#!/usr/bin/env python3
"""End-to-end tests for session-hosted Workbench PTYs."""
from __future__ import annotations

import base64
import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import session_host as host  # noqa: E402
import terminal  # noqa: E402

BRIDGE = ROOT / "bridge.py"
OPENER = build_opener(ProxyHandler({}))


def wait_until(predicate, timeout=8.0, interval=0.05, message="condition"):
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
    raise AssertionError("timed out waiting for %s" % message)


def pid_alive(pid):
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def bridge_json(base, token, method, path, body=None, timeout=15.0):
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = Request(
        base + path,
        data=data,
        method=method,
        headers={
            "Content-Type": "application/json",
            "Origin": "http://127.0.0.1:5173",
            "X-Agent-Office-Session": token,
        },
    )
    try:
        response = OPENER.open(request, timeout=timeout)
        try:
            raw = response.read()
            status = response.getcode()
        finally:
            response.close()
    except HTTPError as exc:
        status = int(exc.code)
        raw = exc.read()
        exc.close()
    payload = json.loads(raw.decode("utf-8")) if raw else {}
    return status, payload


def read_until(state_dir, run_id, terminal_id, marker, timeout=8.0,
               start_cursor=0):
    cursor = start_cursor
    chunks = []
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = host.read_pty(
            run_id,
            cursor=cursor,
            wait=0.8,
            terminal_id=terminal_id,
            state_dir=state_dir,
            autostart=True,
        )["terminal"]
        cursor = int(result.get("cursor") or cursor)
        data = base64.b64decode(result.get("data") or "")
        if data:
            chunks.append(data)
        text = b"".join(chunks).decode("utf-8", "replace")
        if marker in text:
            return text, cursor, result
    raise AssertionError(
        "timed out waiting for %r in terminal %s" % (marker, terminal_id))


@unittest.skipUnless(terminal.available(), "POSIX PTY is not available")
class WorkbenchSessionHostTest(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory(prefix="ao-workbench-pty-")
        self.root = Path(self._temp.name)
        self.worktree = self.root / "worktree"
        self.worktree.mkdir()
        self.state = self.root / "state"
        self._tracked_states = [self.state]
        self._bridge_procs = []

    def tearDown(self):
        for proc in reversed(self._bridge_procs):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)
        for state in reversed(self._tracked_states):
            self._cleanup_state(state)
        self._temp.cleanup()

    def _cleanup_state(self, state):
        pty_dir = state / "pty"
        if pty_dir.is_dir():
            for path in list(pty_dir.glob("*.json")):
                try:
                    meta = json.loads(path.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                for key in ("ownerPid", "pid"):
                    pid = meta.get(key)
                    if pid_alive(pid):
                        try:
                            os.kill(int(pid), signal.SIGTERM)
                        except OSError:
                            pass
            time.sleep(0.15)
            for path in list(pty_dir.glob("*.json")):
                try:
                    meta = json.loads(path.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                for key in ("ownerPid", "pid"):
                    pid = meta.get(key)
                    if pid_alive(pid):
                        try:
                            os.kill(int(pid), signal.SIGKILL)
                        except OSError:
                            pass
        try:
            host.shutdown_daemon(state_dir=state)
        except Exception:
            pass

    def _start(self, run_id="run-1", cols=100, rows=30):
        return host.start_pty(
            run_id,
            str(self.worktree),
            cols=cols,
            rows=rows,
            state_dir=self.state,
            autostart=True,
        )

    def _meta(self, terminal_id):
        path = self.state / "pty" / (terminal_id + ".json")
        return json.loads(path.read_text(encoding="utf-8"))

    def test_start_read_resize_stop_and_minimal_env(self):
        sentinel = "AO_SECRET_SENTINEL_" + os.urandom(6).hex()
        os.environ["AO_PTY_TEST_SECRET"] = sentinel
        try:
            started = self._start()
            info = started["terminal"]
            terminal_id = info["id"]
            self.assertTrue(info["alive"])
            self.assertEqual(info["hostedBy"], "session_host")
            self.assertEqual(Path(info["cwd"]), self.worktree.resolve())
            self.assertIn(info["shell"], ("zsh", "bash", "sh", "fish"))
            self.assertNotIn("token", info)
            self.assertNotIn("port", info)
            self.assertEqual(info["cols"], 100)
            self.assertEqual(info["rows"], 30)
            self.assertEqual(
                list((self.state / "pty" / "specs").glob("*.json")), [])
            self.assertEqual(
                (self.state / "pty" / (terminal_id + ".json")).stat().st_mode
                & 0o777,
                0o600,
            )

            host.write_pty(
                "run-1",
                "printf '[%s]' \"$AO_PTY_TEST_SECRET\"; "
                "printf 'AO_%s_%s\\n' PTY READY\n",
                terminal_id=terminal_id,
                state_dir=self.state,
                autostart=True,
            )
            output, cursor, last = read_until(
                self.state, "run-1", terminal_id, "AO_PTY_READY")
            self.assertIn("[]", output)
            self.assertNotIn(sentinel, output)
            self.assertGreater(cursor, 0)
            self.assertTrue(last["alive"])

            resized = host.resize_pty(
                "run-1", 120, 40,
                terminal_id=terminal_id,
                state_dir=self.state,
                autostart=True,
            )
            self.assertEqual((resized["cols"], resized["rows"]), (120, 40))
            after_resize = host.read_pty(
                "run-1",
                cursor=cursor,
                wait=0.1,
                terminal_id=terminal_id,
                state_dir=self.state,
                autostart=True,
            )["terminal"]
            self.assertEqual((after_resize["cols"], after_resize["rows"]), (120, 40))

            metadata_text = (self.state / "pty" / (terminal_id + ".json")).read_text(
                encoding="utf-8")
            self.assertNotIn(sentinel, metadata_text)
            self.assertNotIn("token", json.dumps(started))
            self.assertNotIn("token", json.dumps(host.list_pty(
                "run-1", state_dir=self.state, autostart=True)))

            stopped = host.stop_pty(
                "run-1",
                terminal_id=terminal_id,
                state_dir=self.state,
                autostart=True,
            )
            proof = stopped["stopProof"]
            self.assertTrue(proof["confirmed"])
            self.assertFalse(proof["pidAlive"])
            self.assertFalse(proof["groupAlive"])
            self.assertTrue(proof["descendantsChecked"])
            wait_until(
                lambda: not pid_alive(proof["pid"]),
                message="terminal shell process exits",
            )
            self.assertEqual(stopped["terminals"], [])
            with self.assertRaises(host.SessionHostError) as ctx:
                host.read_pty(
                    "run-1",
                    terminal_id=terminal_id,
                    state_dir=self.state,
                    autostart=True,
                )
            self.assertEqual(ctx.exception.code, "terminal_stopped")
        finally:
            os.environ.pop("AO_PTY_TEST_SECRET", None)

    def test_reattach_after_host_daemon_sigkill_replays_bounded_buffer(self):
        started = self._start(run_id="run-reattach")
        terminal_id = started["terminal"]["id"]
        original_shell_pid = self._meta(terminal_id)["pid"]
        daemon_path = self.state / "daemon.json"
        old_daemon = json.loads(daemon_path.read_text(encoding="utf-8"))
        host.write_pty(
            "run-reattach",
            "printf 'AO_%s_%s\\n' BEFORE HOST_RESTART\n",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        read_until(
            self.state, "run-reattach", terminal_id, "AO_BEFORE_HOST_RESTART")

        os.kill(int(old_daemon["pid"]), signal.SIGKILL)
        wait_until(
            lambda: not pid_alive(old_daemon["pid"]),
            message="old session-host daemon exits",
        )
        wait_until(
            lambda: not pid_alive(old_daemon["pid"]),
            message="old session-host daemon reaped",
        )

        attached = host.attach_pty(
            "run-reattach",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        self.assertTrue(attached["terminal"]["alive"])
        self.assertEqual(attached["terminal"]["hostedBy"], "session_host")
        new_daemon = json.loads(daemon_path.read_text(encoding="utf-8"))
        self.assertNotEqual(new_daemon["pid"], old_daemon["pid"])

        replay = host.read_pty(
            "run-reattach",
            cursor=0,
            wait=0.2,
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )["terminal"]
        replayed = base64.b64decode(replay["data"]).decode("utf-8", "replace")
        self.assertIn("AO_BEFORE_HOST_RESTART", replayed)

        host.write_pty(
            "run-reattach",
            "printf 'AO_%s\\n' AFTER_REATTACH\n",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        output, _cursor, _last = read_until(
            self.state,
            "run-reattach",
            terminal_id,
            "AO_AFTER_REATTACH",
            start_cursor=int(replay.get("cursor") or 0),
        )
        self.assertIn("AO_AFTER_REATTACH", output)
        self.assertEqual(self._meta(terminal_id)["pid"], original_shell_pid)
        host.stop_pty(
            "run-reattach",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )

    def test_stop_proves_background_descendants_exited(self):
        started = self._start(run_id="run-background")
        terminal_id = started["terminal"]["id"]
        host.write_pty(
            "run-background",
            "sleep 30 & echo $! > child.pid; printf 'BG_READY\\n'\n",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        read_until(self.state, "run-background", terminal_id, "BG_READY")
        child_file = self.worktree / "child.pid"
        wait_until(child_file.is_file, message="background child pid file")
        child_pid = int(child_file.read_text(encoding="utf-8").strip())
        self.assertTrue(pid_alive(child_pid))

        stopped = host.stop_pty(
            "run-background",
            terminal_id=terminal_id,
            grace_seconds=1.0,
            state_dir=self.state,
            autostart=True,
        )
        proof = stopped["stopProof"]
        self.assertTrue(proof["confirmed"])
        self.assertFalse(proof["groupAlive"])
        wait_until(
            lambda: not pid_alive(child_pid),
            timeout=4.0,
            message="background descendant exits",
        )

    def test_scrollback_buffer_is_bounded_and_reports_reset(self):
        started = self._start(run_id="run-buffer")
        terminal_id = started["terminal"]["id"]
        command = (
            "printf 'AO_%s_%s\\n' OLDEST MARKER; "
            "python3 -c 'print(chr(66) * 450000)'; "
            "printf 'AO_%s_%s\\n' NEWEST MARKER\n"
        )
        host.write_pty(
            "run-buffer",
            command,
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        read_until(
            self.state,
            "run-buffer",
            terminal_id,
            "AO_NEWEST_MARKER",
            timeout=15.0,
        )
        history = host.read_pty(
            "run-buffer",
            cursor=0,
            wait=0.1,
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )["terminal"]
        self.assertTrue(history["reset"])
        replayed = b""
        cursor = 0
        for _ in range(32):
            chunk = host.read_pty(
                "run-buffer",
                cursor=cursor,
                wait=0.0,
                terminal_id=terminal_id,
                state_dir=self.state,
                autostart=True,
            )["terminal"]
            data = base64.b64decode(chunk.get("data") or "")
            if not data:
                break
            if cursor == 0:
                self.assertTrue(chunk["reset"])
            replayed += data
            cursor = int(chunk.get("cursor") or cursor)
        self.assertGreaterEqual(cursor, terminal.MAX_BUFFER)
        self.assertLessEqual(
            len(replayed), terminal.MAX_BUFFER + terminal.MAX_READ)
        self.assertNotIn(b"AO_OLDEST_MARKER", replayed)
        self.assertIn(b"AO_NEWEST_MARKER", replayed)
        host.stop_pty(
            "run-buffer",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )

    def test_bad_sessions_and_cwd_boundaries_are_explicit(self):
        missing = self.root / "missing-worktree"
        with self.assertRaises(host.SessionHostError) as ctx:
            host.start_pty(
                "run-missing",
                str(missing),
                state_dir=self.state,
                autostart=True,
            )
        self.assertEqual(ctx.exception.code, "worktree_missing")

        file_path = self.root / "not-a-directory"
        file_path.write_text("x", encoding="utf-8")
        with self.assertRaises(host.SessionHostError) as ctx:
            host.start_pty(
                "run-file",
                str(file_path),
                state_dir=self.state,
                autostart=True,
            )
        self.assertEqual(ctx.exception.code, "worktree_missing")

        with self.assertRaises(host.SessionHostError) as ctx:
            host.read_pty(
                "run-1",
                terminal_id="term-missing",
                state_dir=self.state,
                autostart=True,
            )
        self.assertEqual(ctx.exception.code, "terminal_not_found")
        self.assertEqual(ctx.exception.status, 404)

        started = self._start(run_id="run-bad-input")
        terminal_id = started["terminal"]["id"]
        with self.assertRaises(host.SessionHostError) as ctx:
            host.write_pty(
                "run-bad-input",
                "",
                terminal_id=terminal_id,
                state_dir=self.state,
                autostart=True,
            )
        self.assertEqual(ctx.exception.code, "bad_input")

        host.write_pty(
            "run-bad-input",
            "exit\n",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        wait_until(
            lambda: host.read_pty(
                "run-bad-input",
                cursor=0,
                wait=0.1,
                terminal_id=terminal_id,
                state_dir=self.state,
                autostart=True,
            )["terminal"]["alive"] is False,
            message="shell exits",
        )
        with self.assertRaises(host.SessionHostError) as ctx:
            host.write_pty(
                "run-bad-input",
                "echo nope\n",
                terminal_id=terminal_id,
                state_dir=self.state,
                autostart=True,
            )
        self.assertEqual(ctx.exception.code, "terminal_exited")
        stopped = host.stop_pty(
            "run-bad-input",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        self.assertTrue(stopped["stopProof"]["confirmed"])

    def test_graceful_daemon_shutdown_keeps_pty_alive(self):
        started = self._start(run_id="run-graceful")
        terminal_id = started["terminal"]["id"]
        host.write_pty(
            "run-graceful",
            "printf 'AO_%s\\n' STILL_ALIVE\n",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        read_until(self.state, "run-graceful", terminal_id, "AO_STILL_ALIVE")
        host.shutdown_daemon(state_dir=self.state)
        attached = host.attach_pty(
            "run-graceful",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        self.assertTrue(attached["terminal"]["alive"])
        host.write_pty(
            "run-graceful",
            "printf 'AO_%s\\n' AFTER_GRACEFUL\n",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )
        output, _cursor, _last = read_until(
            self.state, "run-graceful", terminal_id, "AO_AFTER_GRACEFUL")
        self.assertIn("AO_AFTER_GRACEFUL", output)
        host.stop_pty(
            "run-graceful",
            terminal_id=terminal_id,
            state_dir=self.state,
            autostart=True,
        )

    def test_bridge_restart_reattaches_and_forged_cwd_is_ignored(self):
        repo = self.root / "repo"
        repo.mkdir()
        subprocess.run(
            ["git", "-C", str(repo), "init", "-q"], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.name", "PTY Test"],
            check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.email",
             "pty@example.test"],
            check=True)
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "commit", "-qm", "base"], check=True)

        bridge_state = self.root / "bridge-state"
        bridge_state.mkdir()
        self._tracked_states.append(bridge_state / "session-host")
        home = self.root / "home"
        home.mkdir()
        token = os.urandom(24).hex()
        token_file = bridge_state / "browser-session.token"
        token_file.write_text(token + "\n", encoding="utf-8")
        token_file.chmod(0o600)

        env = dict(os.environ)
        env.update({
            "BRIDGE_STATE_DIR": str(bridge_state),
            "BRIDGE_STATE": str(bridge_state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.root / "empty-providers.json"),
            "HOME": str(home),
            "PYTHONDONTWRITEBYTECODE": "1",
        })
        for key in list(env):
            if key.startswith((
                    "OPENAI_", "ANTHROPIC_", "DEEPSEEK_", "GEMINI_",
                    "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_",
                    "DOUBAO_", "ARK_", "WORKBUDDY_")):
                env.pop(key, None)

        def start_bridge():
            port = free_port()
            proc = subprocess.Popen(
                [sys.executable, "-I", str(BRIDGE), "--port", str(port)],
                cwd=str(self.root),
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            self._bridge_procs.append(proc)
            base = "http://127.0.0.1:%d" % port
            wait_until(
                lambda: bridge_json(base, token, "GET", "/health")[0] == 200,
                timeout=20.0,
                message="bridge becomes healthy",
            )
            return proc, base

        proc, base = start_bridge()
        status, data = bridge_json(
            base, token, "POST", "/code/workspaces",
            {"path": str(repo), "name": "PTY Bridge"})
        self.assertEqual(status, 201, data)
        workspace_id = data["workspace"]["id"]
        status, data = bridge_json(
            base, token, "POST", "/code/runs",
            {
                "workspaceId": workspace_id,
                "prompt": "bridge terminal reattach",
                "agentCmd": "sleep 30",
                "permission": "review",
            })
        self.assertEqual(status, 201, data)
        code_run = data["run"]
        run_id = code_run["id"]
        worktree = Path(code_run["worktree"]).resolve()
        wait_until(worktree.is_dir, message="code run worktree exists")
        forged_cwd = self.root / "forged-cwd"

        status, data = bridge_json(
            base, token, "POST", "/code/runs/%s/terminal" % run_id,
            {
                "op": "start",
                "cols": 96,
                "rows": 28,
                "cwd": str(forged_cwd),
            })
        self.assertEqual(status, 200, data)
        terminal_id = data["terminal"]["id"]
        self.assertEqual(Path(data["terminal"]["cwd"]), worktree)
        self.assertEqual(data["terminal"]["hostedBy"], "session_host")
        status, data = bridge_json(
            base, token, "POST", "/code/runs/%s/terminal" % run_id,
            {
                "op": "input",
                "terminalId": terminal_id,
                "data": "printf 'AO_%s_%s\\n' BEFORE BRIDGE_RESTART\n",
            })
        self.assertEqual(status, 200, data)

        cursor = 0
        output = ""
        deadline = time.monotonic() + 8.0
        while deadline > time.monotonic() and "AO_BEFORE_BRIDGE_RESTART" not in output:
            status, data = bridge_json(
                base, token, "GET",
                "/code/runs/%s/terminal?terminalId=%s&cursor=%d&wait=1"
                % (run_id, terminal_id, cursor))
            self.assertEqual(status, 200, data)
            cursor = int(data["terminal"]["cursor"])
            output += base64.b64decode(
                data["terminal"].get("data") or "").decode("utf-8", "replace")
        self.assertIn("AO_BEFORE_BRIDGE_RESTART", output)

        proc.terminate()
        proc.wait(timeout=5)
        self._tracked_states.append(bridge_state / "session-host")
        self.assertTrue(host.pty_has_active(bridge_state / "session-host"))
        self.assertTrue(pid_alive(
            json.loads(
                (bridge_state / "session-host" / "pty" /
                 (terminal_id + ".json")).read_text(encoding="utf-8")
            )["ownerPid"]))

        proc2, base2 = start_bridge()
        status, data = bridge_json(
            base2, token, "GET", "/code/runs/%s/terminals" % run_id)
        self.assertEqual(status, 200, data)
        self.assertEqual(
            [row["id"] for row in data["terminals"]], [terminal_id])
        status, data = bridge_json(
            base2, token, "POST", "/code/runs/%s/terminal" % run_id,
            {"op": "attach", "terminalId": terminal_id})
        self.assertEqual(status, 200, data)
        self.assertTrue(data["terminal"]["alive"])

        status, data = bridge_json(
            base2, token, "GET",
            "/code/runs/%s/terminal?terminalId=%s&cursor=0&wait=0.2"
            % (run_id, terminal_id))
        self.assertEqual(status, 200, data)
        replay = base64.b64decode(
            data["terminal"].get("data") or "").decode("utf-8", "replace")
        self.assertIn("AO_BEFORE_BRIDGE_RESTART", replay)

        status, data = bridge_json(
            base2, token, "POST", "/code/runs/%s/terminal" % run_id,
            {
                "op": "input",
                "terminalId": terminal_id,
                "data": "printf 'AO_%s\\n' AFTER_BRIDGE_RESTART\n",
            })
        self.assertEqual(status, 200, data)
        cursor = 0
        output = ""
        deadline = time.monotonic() + 8.0
        while deadline > time.monotonic() and "AO_AFTER_BRIDGE_RESTART" not in output:
            status, data = bridge_json(
                base2, token, "GET",
                "/code/runs/%s/terminal?terminalId=%s&cursor=%d&wait=1"
                % (run_id, terminal_id, cursor))
            self.assertEqual(status, 200, data)
            cursor = int(data["terminal"]["cursor"])
            output += base64.b64decode(
                data["terminal"].get("data") or "").decode("utf-8", "replace")
        self.assertIn("AO_AFTER_BRIDGE_RESTART", output)

        status, data = bridge_json(
            base2, token, "POST", "/code/runs/%s/terminal" % run_id,
            {"op": "stop", "terminalId": terminal_id})
        self.assertEqual(status, 200, data)
        self.assertTrue(data["stopProof"]["confirmed"])
        self.assertFalse(data["alive"])
        self.assertEqual(data["terminals"], [])
        # The forged cwd never became a session working directory.
        self.assertFalse(forged_cwd.exists())

        status, data = bridge_json(
            base2, token, "POST",
            "/code/runs/%s/file?path=README.md" % run_id,
            {"content": "saved via workbench\n"})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["file"]["content"], "saved via workbench\n")
        self.assertEqual(
            (worktree / "README.md").read_text(encoding="utf-8"),
            "saved via workbench\n")

        status, data = bridge_json(
            base2, token, "POST",
            "/code/runs/%s/file?path=../outside.txt" % run_id,
            {"content": "nope"})
        self.assertEqual(status, 403, data)
        self.assertEqual(data["code"], "path_outside_worktree")

        outside = self.root / "outside"
        outside.mkdir()
        os.symlink(str(outside), str(worktree / "escape"))
        status, data = bridge_json(
            base2, token, "POST",
            "/code/runs/%s/file?path=escape/escape.txt" % run_id,
            {"content": "nope"})
        self.assertEqual(status, 403, data)
        self.assertEqual(data["code"], "path_outside_worktree")
        self.assertFalse((outside / "escape.txt").exists())

        (worktree / "binary.dat").write_bytes(b"\x00binary")
        status, data = bridge_json(
            base2, token, "POST",
            "/code/runs/%s/file?path=binary.dat" % run_id,
            {"content": "text"})
        self.assertEqual(status, 400, data)
        self.assertEqual(data["code"], "binary_file")

        status, data = bridge_json(
            base2, token, "POST",
            "/code/runs/%s/file?path=large.txt" % run_id,
            {"content": "x" * (1024 * 1024 + 1)})
        self.assertEqual(status, 413, data)
        self.assertEqual(data["code"], "content_too_large")

        bridge_json(
            base2, token, "POST", "/code/runs/%s/stop" % run_id, {})
        proc2.terminate()
        proc2.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
