#!/usr/bin/env python3
"""Real-bridge tests for lightweight orchestration transcript payloads."""
from __future__ import annotations

import json
import os
import secrets
import shlex
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


BRIDGE = ROOT / "bridge.py"
OPENER = build_opener(ProxyHandler({}))


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=20.0, interval=0.1, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001 - retain the failure cause
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("%s: %r" % (message, last_error))
    raise AssertionError("timed out waiting for " + message)


def pid_alive(pid):
    try:
        pid = int(pid or 0)
        if pid <= 0:
            return False
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def group_alive(pgid):
    try:
        pgid = int(pgid or 0)
        if pgid <= 0:
            return False
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


class TranscriptLightTest(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory(
            prefix="ao-transcript-light-")
        self.root = Path(self._temp.name)
        self.state = self.root / "state"
        self.state.mkdir()
        self.home = self.root / "home"
        self.home.mkdir()
        self.browser_token = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.browser_token + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        providers = self.state / "providers.json"
        providers.write_text("{}", encoding="utf-8")
        providers.chmod(0o600)
        self.repo = self._make_repo()
        self.procs = []
        self.bridge_logs = {}
        self.base = ""

    def tearDown(self):
        cleanup_errors = []
        for proc in list(self.procs):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        cleanup_errors.append(
                            RuntimeError("bridge process did not exit"))
        pgids = set()
        pids = set()
        try:
            raw = json.loads(
                (self.state / "code-workspaces.json").read_text("utf-8"))
        except (OSError, ValueError):
            raw = {}
        for run in raw.get("runs") or []:
            pgid = int(run.get("pidGroup") or run.get("pidPgid") or 0)
            pid = int(run.get("pid") or 0)
            if pgid:
                pgids.add(pgid)
            if pid:
                pids.add(pid)
        db_path = self.state / "agent-office.db"
        if db_path.exists():
            try:
                conn = sqlite3.connect(str(db_path), timeout=3)
                conn.row_factory = sqlite3.Row
                try:
                    for row in conn.execute(
                            "SELECT session_pgid FROM runs").fetchall():
                        pgid = int(row["session_pgid"] or 0)
                        if pgid:
                            pgids.add(pgid)
                finally:
                    conn.close()
            except sqlite3.Error:
                pass
        own_pgid = os.getpgrp()
        for pgid in list(pgids):
            if pgid != own_pgid and group_alive(pgid):
                try:
                    os.killpg(pgid, signal.SIGKILL)
                except OSError:
                    pass
        for pid in list(pids):
            if pid > 0 and pid != os.getpid() and pid_alive(pid):
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
        try:
            wait_until(
                lambda: not any(
                    group_alive(pgid) for pgid in pgids
                    if pgid != own_pgid)
                and not any(
                    pid_alive(pid) for pid in pids
                    if pid not in (0, os.getpid())),
                timeout=5.0,
                interval=0.05,
                message="worker process cleanup",
            )
        except AssertionError as exc:
            cleanup_errors.append(exc)
        self._temp.cleanup()
        if cleanup_errors:
            raise cleanup_errors[0]

    def _make_repo(self):
        repo = self.root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.name", "Transcript Test"],
            check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.email",
             "transcript@example.test"],
            check=True)
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        (repo / "test_sample.py").write_text(
            "import unittest\n"
            "class TestSample(unittest.TestCase):\n"
            "    def test_ok(self):\n"
            "        self.assertTrue(True)\n",
            encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
        return repo

    def _bridge_env(self, base):
        env = dict(os.environ)
        for key in (
                "BRIDGE_TOKEN",
                "AGENT_OFFICE_SESSION_HOST_DIR",
                "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
                "AGENT_OFFICE_BRIDGE_URL"):
            env.pop(key, None)
        env.update({
            "HOME": str(self.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.state / "providers.json"),
            "AGENT_OFFICE_SESSION_HOST_DIR":
                str(self.state / "session-host"),
            "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART": "1",
            "AGENT_OFFICE_BRIDGE_URL": base,
            "AO_RUNNER_HEARTBEAT_SEC": "0.2",
        })
        return env

    def _start_bridge(self):
        port = free_port()
        base = "http://127.0.0.1:%d" % port
        log_path = self.root / ("bridge-%d.log" % port)
        with log_path.open("ab") as log:
            proc = subprocess.Popen(
                [sys.executable, "-I", str(BRIDGE), "--port", str(port)],
                cwd=str(self.root),
                env=self._bridge_env(base),
                stdout=log,
                stderr=subprocess.STDOUT,
            )
        self.procs.append(proc)
        self.bridge_logs[proc.pid] = log_path

        def healthy():
            try:
                with OPENER.open(base + "/health", timeout=1.0) as response:
                    return response.status == 200
            except Exception:
                return False

        try:
            wait_until(healthy, timeout=30.0, message="bridge health")
        except Exception:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            try:
                tail = log_path.read_text(
                    encoding="utf-8", errors="replace")[-2000:]
            except OSError:
                tail = ""
            raise AssertionError("bridge did not become healthy: " + tail)
        self.base = base
        return base

    def _request_raw(self, path, method="GET", body=None, timeout=30.0):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={
                "Content-Type": "application/json",
                "Origin": "http://127.0.0.1:5173",
                "X-Agent-Office-Session": self.browser_token,
            },
        )
        try:
            with OPENER.open(request, timeout=timeout) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read()

    def _request_json(self, path, method="GET", body=None, expected=200):
        status, raw = self._request_raw(path, method=method, body=body)
        self.assertEqual(status, expected, "%s %s" % (method, path))
        return json.loads(raw.decode("utf-8"))

    def _get_transcript(self, run_id, query=""):
        path = "/orchestration/runs/%s/transcript%s" % (run_id, query)
        status, raw = self._request_raw(path)
        self.assertEqual(status, 200, "GET transcript%s" % query)
        return raw, json.loads(raw.decode("utf-8"))

    def _create_workers(self, script_path):
        workspace = self._request_json(
            "/code/workspaces", "POST",
            {"path": str(self.repo), "name": "light transcript"},
            expected=201)["workspace"]
        command = shlex.join([sys.executable, "-u", str(script_path)])
        run = self._request_json(
            "/orchestration/runs", "POST", {
                "objective": "large transcript fixture",
                "workspaceId": workspace["id"],
                "workerCmd": command,
                "agentName": "large-diff-worker",
                "permissionMode": "auto-edits",
                "concurrency": 2,
                "testCommand": "python3 -m unittest test_sample -q",
            }, expected=201)["run"]
        run_id = run["id"]
        task_ids = []
        dispatch_ids = []
        for index in range(2):
            task = self._request_json(
                "/orchestration/runs/%s/tasks" % run_id, "POST",
                {"title": "Large diff %d" % index,
                 "spec": "write large.txt for diff payload"},
                expected=201)["task"]
            task_ids.append(task["id"])
            started = self._request_json(
                "/orchestration/tasks/%s/dispatch" % task["id"], "POST", {},
                expected=201)
            dispatch_ids.append(started["dispatch"]["id"])
        return run_id, task_ids, dispatch_ids

    def _wait_workers_completed(self, run_id, dispatch_ids):
        expected = set(dispatch_ids)

        def completed():
            status, raw = self._request_raw(
                "/orchestration/runs/%s?diff=0" % run_id)
            if status != 200:
                return None
            snapshot = json.loads(raw.decode("utf-8"))
            rows = {
                row.get("id"): row
                for row in snapshot.get("dispatches") or []
                if row.get("id") in expected
            }
            if set(rows) != expected:
                return None
            if any(row.get("status") != "completed" for row in rows.values()):
                return None
            if any(not row.get("codeRunId") or not row.get("diffStat")
                   for row in rows.values()):
                return None
            return snapshot

        return wait_until(
            completed, timeout=30.0, interval=0.15,
            message="large-diff workers completed")

    def _dispatch_secret(self, run_id):
        data = json.loads(
            (self.state / "orchestration.json").read_text("utf-8"))
        tokens = [
            str(row.get("token") or "")
            for row in data.get("dispatches") or []
            if row.get("runId") == run_id and row.get("token")
        ]
        self.assertTrue(tokens, "dispatch token missing from fixture")
        return tokens[0]

    def _assert_light_payload(self, payload):
        for key in (
                "run", "tasks", "dispatches", "messages", "gates",
                "coordinatorLog", "coordinatorThread", "coordinatorEvents",
                "coordinatorText", "workers", "queue", "messageQueue",
                "handoffs"):
            self.assertIn(key, payload)
        self.assertEqual(payload["messageQueue"], payload["queue"])
        self.assertEqual(len(payload["workers"]), 2)
        for worker in payload["workers"]:
            self.assertFalse(worker.get("diff"),
                             "light transcript leaked worker diff")
            self.assertTrue(worker.get("diffStat"))
            self.assertTrue(worker.get("events"))
            self.assertTrue(worker.get("log"))
            self.assertIsInstance(worker.get("liveness"), dict)
            self.assertIsInstance(worker.get("observation"), dict)
            self.assertTrue(worker.get("taskId"))
            self.assertTrue(worker.get("codeRunId"))
            self.assertTrue(worker.get("branch"))
            self.assertTrue(worker.get("worktree"))
            self.assertTrue(worker.get("tests"))

    def test_transcript_light_query_removes_only_worker_diffs(self):
        script = self.root / "large-diff-worker.py"
        script.write_text(
            "import pathlib\n"
            "rows = ("
            "'line-%06d-abcdefghijklmnopqrstuvwxyz0123456789\\n' % i "
            "for i in range(6000))\n"
            "pathlib.Path('large.txt').write_text(''.join(rows), "
            "encoding='utf-8')\n"
            "print('WORKER_PREPARED_LARGE_DIFF', flush=True)\n"
            "print('WORKER_FINISHED', flush=True)\n",
            encoding="utf-8",
        )
        self._start_bridge()
        run_id, task_ids, dispatch_ids = self._create_workers(script)
        self._wait_workers_completed(run_id, dispatch_ids)

        gate = self._request_json(
            "/orchestration/tasks/%s/gates" % task_ids[0], "POST",
            {"kind": "question", "question": "Keep gate in light transcript?"},
            expected=201)["gate"]
        secret = self._dispatch_secret(run_id)
        status, _ = self._request_raw(
            "/orchestration/runs/%s/messages" % run_id, "POST",
            {"type": "system", "subject": "redaction check",
             "body": "token=" + secret})
        self.assertEqual(status, 201, "create redaction fixture message")

        default_raw, default = self._get_transcript(run_id)
        self._assert_light_payload({
            "run": default["run"],
            "tasks": default["tasks"],
            "dispatches": default["dispatches"],
            "messages": default["messages"],
            "gates": default["gates"],
            "coordinatorLog": default["coordinatorLog"],
            "coordinatorThread": default["coordinatorThread"],
            "coordinatorEvents": default["coordinatorEvents"],
            "coordinatorText": default["coordinatorText"],
            "workers": [
                {**worker, "diff": ""}
                for worker in default["workers"]
            ],
            "queue": default["queue"],
            "messageQueue": default["messageQueue"],
            "handoffs": default["handoffs"],
        })
        default_workers = {
            worker["id"]: worker for worker in default["workers"]
        }
        self.assertEqual(set(default_workers), set(dispatch_ids))
        for worker in default["workers"]:
            self.assertIn("large.txt", worker.get("diff") or "")
            self.assertIn("line-000000", worker.get("diff") or "")
        self.assertEqual(default["gates"][0]["id"], gate["id"])
        self.assertTrue(default["messages"])
        self.assertFalse(secret.encode("utf-8") in default_raw,
                         "redaction failed: token leaked in default response")
        redacted = [
            row for row in default["messages"]
            if row.get("subject") == "redaction check"
        ]
        self.assertEqual(len(redacted), 1)
        self.assertFalse(
            secret in str(redacted[0].get("body") or ""),
            "redaction failed: token leaked in message")
        self.assertIn("[redacted]",
                      str(redacted[0].get("body") or ""))

        light_raw, light = self._get_transcript(run_id, "?light=1")
        self._assert_light_payload(light)
        self.assertGreater(
            len(default_raw), len(light_raw) * 10,
            "light transcript must be at least 10x smaller")
        self.assertFalse(secret.encode("utf-8") in light_raw,
                         "redaction failed: token leaked in light response")
        for key in (
                "run", "tasks", "dispatches", "messages", "gates",
                "coordinatorLog", "coordinatorThread", "coordinatorEvents",
                "coordinatorText", "queue", "messageQueue", "handoffs"):
            self.assertEqual(light[key], default[key], key)
        light_workers = {worker["id"]: worker for worker in light["workers"]}
        self.assertEqual(set(light_workers), set(default_workers))
        for worker_id in default_workers:
            for key, value in default_workers[worker_id].items():
                if key == "diff":
                    continue
                self.assertEqual(
                    light_workers[worker_id].get(key), value,
                    "worker %s differs in %s" % (worker_id, key))

        for query in ("?diff=0", "?diff=false", "?light=1&diff=1"):
            _, payload = self._get_transcript(run_id, query)
            self._assert_light_payload(payload)

        for query in ("", "?light=0", "?diff=1", "?diff=true", "?unknown=1"):
            raw, payload = self._get_transcript(run_id, query)
            self.assertFalse(secret.encode("utf-8") in raw,
                             "redaction failed for query %s" % query)
            for worker in payload["workers"]:
                self.assertEqual(
                    worker.get("diff"),
                    default_workers[worker["id"]].get("diff"),
                    "diff changed for query %s" % query)


if __name__ == "__main__":
    unittest.main()
