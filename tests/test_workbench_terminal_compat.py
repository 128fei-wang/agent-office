#!/usr/bin/env python3
"""Compatibility tests for legacy Workbench terminal routes and fallback."""
from __future__ import annotations

import json
import os
import secrets
import signal
import socket
import stat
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


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=25.0, interval=0.05, message="condition"):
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
            status = int(response.getcode())
        finally:
            response.close()
    except HTTPError as exc:
        status = int(exc.code)
        raw = exc.read()
        exc.close()
    payload = json.loads(raw.decode("utf-8")) if raw else {}
    return status, payload


def make_git_repo(path):
    path.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "-C", str(path), "init", "-q"], check=True)
    subprocess.run(
        ["git", "-C", str(path), "config", "user.name", "PTY Compat"],
        check=True,
    )
    subprocess.run(
        ["git", "-C", str(path), "config", "user.email",
         "pty-compat@example.test"],
        check=True,
    )
    (path / "README.md").write_text("base\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(path), "add", "-A"], check=True)
    subprocess.run(
        ["git", "-C", str(path), "commit", "-qm", "base"], check=True)
    return path


@unittest.skipUnless(terminal.available(), "POSIX PTY is not available")
class WorkbenchTerminalCompatibilityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-wb-terminal-")
        self.root = Path(self.tmp.name)
        self.procs = []
        self.states = [self.root / "state" / "session-host"]

    def tearDown(self):
        for proc in reversed(self.procs):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)
        for state in reversed(self.states):
            pty_dir = state / "pty"
            if pty_dir.is_dir():
                for path in list(pty_dir.glob("*.json")):
                    try:
                        meta = json.loads(path.read_text(encoding="utf-8"))
                    except (OSError, ValueError):
                        continue
                    for key in ("ownerPid", "pid"):
                        pid = meta.get(key)
                        if not isinstance(pid, int) or pid <= 0:
                            continue
                        try:
                            os.kill(pid, signal.SIGTERM)
                        except OSError:
                            pass
            try:
                host.shutdown_daemon(state_dir=state)
            except Exception:
                pass
        self.tmp.cleanup()

    def test_legacy_code_run_terminal_routes_use_session_host_when_available(self):
        repo = make_git_repo(self.root / "repo")
        state = self.root / "state"
        state.mkdir()
        home = self.root / "home"
        home.mkdir()
        token = secrets.token_hex(32)
        token_file = state / "browser-session.token"
        token_file.write_text(token + "\n", encoding="utf-8")
        token_file.chmod(0o600)

        env = {
            key: value for key, value in os.environ.items()
            if not key.startswith((
                "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
                "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
                "ARK_", "WORKBUDDY_", "OLLAMA_", "NVIDIA_",
            ))
        }
        env.update({
            "BRIDGE_STATE_DIR": str(state),
            "BRIDGE_STATE": str(state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.root / "empty-providers.json"),
            "HOME": str(home),
            "PYTHONDONTWRITEBYTECODE": "1",
        })
        port = free_port()
        base = "http://127.0.0.1:%d" % port
        proc = subprocess.Popen(
            [sys.executable, "-I", str(BRIDGE), "--port", str(port)],
            cwd=str(self.root),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.procs.append(proc)
        wait_until(
            lambda: bridge_json(base, token, "GET", "/health")[0] == 200,
            message="bridge becomes healthy",
        )
        status, workspace = bridge_json(
            base,
            token,
            "POST",
            "/code/workspaces",
            {"path": str(repo), "name": "Legacy PTY"},
        )
        self.assertEqual(status, 201, workspace)
        status, run = bridge_json(
            base,
            token,
            "POST",
            "/code/runs",
            {
                "workspaceId": workspace["workspace"]["id"],
                "prompt": "legacy workbench terminal",
                "agentCmd": "sleep 30",
                "permission": "review",
            },
        )
        self.assertEqual(status, 201, run)
        run_id = run["run"]["id"]
        terminal_id = ""
        try:
            status, started = bridge_json(
                base,
                token,
                "POST",
                "/code/runs/%s/terminal" % run_id,
                {"op": "start", "cols": 88, "rows": 26},
            )
            self.assertEqual(status, 200, started)
            info = started["terminal"]
            terminal_id = info["id"]
            self.assertEqual(info["hostedBy"], "session_host")
            self.assertTrue(info["alive"])
            self.assertNotIn("token", json.dumps(started))
            meta_path = (
                state / "session-host" / "pty" / (terminal_id + ".json"))
            self.assertTrue(meta_path.is_file())
            self.assertEqual(stat.S_IMODE(meta_path.stat().st_mode), 0o600)
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            self.assertIsInstance(meta.get("ownerPid"), int)
            self.assertNotEqual(meta.get("ownerPid"), proc.pid)

            status, listed = bridge_json(
                base, token, "GET", "/code/runs/%s/terminals" % run_id)
            self.assertEqual(status, 200, listed)
            self.assertEqual(
                [row["id"] for row in listed["terminals"]], [terminal_id])
            self.assertEqual(
                listed["terminals"][0].get("hostedBy"), "session_host")

            status, listed_post = bridge_json(
                base,
                token,
                "POST",
                "/code/runs/%s/terminal" % run_id,
                {"op": "list"},
            )
            self.assertEqual(status, 200, listed_post)
            self.assertEqual(
                [row["id"] for row in listed_post["terminals"]],
                [terminal_id],
            )

            status, attached = bridge_json(
                base,
                token,
                "POST",
                "/code/runs/%s/terminal" % run_id,
                {"op": "attach", "terminalId": terminal_id},
            )
            self.assertEqual(status, 200, attached)
            self.assertTrue(attached["terminal"]["alive"])
            self.assertEqual(
                attached["terminal"].get("hostedBy"), "session_host")

            status, read = bridge_json(
                base,
                token,
                "GET",
                "/code/runs/%s/terminal?terminalId=%s&cursor=0&wait=0.1"
                % (run_id, terminal_id),
            )
            self.assertEqual(status, 200, read)
            self.assertIn("terminal", read)
            self.assertNotIn(
                str(meta.get("token") or ""), json.dumps(read))

            status, stopped = bridge_json(
                base,
                token,
                "POST",
                "/code/runs/%s/terminal" % run_id,
                {"op": "stop", "terminalId": terminal_id},
            )
            self.assertEqual(status, 200, stopped)
            self.assertFalse(stopped.get("alive", True))
            self.assertTrue(
                (stopped.get("stopProof") or {}).get("confirmed"))
            self.assertEqual(stopped.get("terminals"), [])
            terminal_id = ""
        finally:
            if terminal_id:
                bridge_json(
                    base,
                    token,
                    "POST",
                    "/code/runs/%s/terminal" % run_id,
                    {"op": "stop", "terminalId": terminal_id},
                    timeout=10.0,
                )
            bridge_json(
                base, token, "POST", "/code/runs/%s/stop" % run_id, {})

    def test_fallback_uses_legacy_terminal_manager_when_session_host_missing(self):
        state = self.root / "fallback-state"
        state.mkdir()
        home = self.root / "fallback-home"
        home.mkdir()
        env = {
            key: value for key, value in os.environ.items()
            if not key.startswith((
                "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
                "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
                "ARK_", "WORKBUDDY_", "OLLAMA_", "NVIDIA_",
            ))
        }
        env.update({
            "BRIDGE_STATE_DIR": str(state),
            "BRIDGE_STATE": str(state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.root / "empty-providers.json"),
            "HOME": str(home),
            "PYTHONDONTWRITEBYTECODE": "1",
        })
        script = (
            "import json, sys, tempfile\n"
            "from pathlib import Path\n"
            "sys.path.insert(0, sys.argv[1])\n"
            "import bridge\n"
            "bridge.session_host_module = None\n"
            "assert bridge._workbench_terminal_hosted() is False\n"
            "assert bridge._workbench_terminal_available() is True\n"
            "cwd = tempfile.mkdtemp(prefix='ao-legacy-pty-cwd-')\n"
            "started = bridge._workbench_terminal_start("
            "'run-legacy', cwd, 80, 24)\n"
            "try:\n"
            "    info = started['terminal']\n"
            "    assert info['hostedBy'] == 'terminal_owner', info\n"
            "    listed = bridge._workbench_terminal_list('run-legacy')\n"
            "    assert [row['id'] for row in listed] == [info['id']]\n"
            "    bridge._workbench_terminal_write("
            "'run-legacy', \"printf 'AO_LEGACY_FALLBACK\\\\n'\\n\", info['id'])\n"
            "    data = bridge._workbench_terminal_read("
            "'run-legacy', 0, 1.0, info['id'])\n"
            "    assert data['alive'] is True\n"
            "finally:\n"
            "    stopped = bridge._workbench_terminal_stop("
            "'run-legacy', info['id'] if 'info' in locals() else '')\n"
            "print(json.dumps({'started': started, 'stopped': stopped}))\n"
        )
        completed = subprocess.run(
            [sys.executable, "-I", "-c", script, str(ROOT)],
            cwd=str(self.root),
            env=env,
            capture_output=True,
            text=True,
            timeout=25,
        )
        self.assertEqual(
            completed.returncode, 0,
            completed.stderr or completed.stdout,
        )
        payload = json.loads(completed.stdout)
        self.assertEqual(
            payload["started"]["terminal"].get("hostedBy"),
            "terminal_owner",
        )
        self.assertFalse(payload["stopped"].get("alive", True))
        self.assertFalse((state / "session-host" / "pty").exists())


if __name__ == "__main__":
    unittest.main()
