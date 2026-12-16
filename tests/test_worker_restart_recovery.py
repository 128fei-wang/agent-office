#!/usr/bin/env python3
"""Real-process recovery tests for worker runner processes across bridge death."""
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

import code_workspace  # noqa: E402


BRIDGE = ROOT / "bridge.py"
OPENER = build_opener(ProxyHandler({}))


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=15.0, interval=0.1, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001 - preserve the failure cause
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


class WorkerRestartRecoveryTest(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory(
            prefix="ao-worker-restart-")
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
        self.port = 0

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
                            RuntimeError("test process did not exit"))
        pgids = set()
        pids = set()
        raw = self._raw_code_workspaces()
        for run in raw.get("runs") or []:
            pgid = int(run.get("pidGroup") or 0)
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
        for name in ("worker.pid", "worker-child.pid"):
            path = self.root / name
            if path.exists():
                try:
                    pids.add(int(path.read_text(encoding="utf-8").strip()))
                except (OSError, ValueError):
                    pass
        own_pgid = os.getpgrp()
        for pgid in list(pgids):
            if pgid == own_pgid:
                continue
            if group_alive(pgid):
                try:
                    os.killpg(pgid, signal.SIGKILL)
                except OSError:
                    pass
        for pid in list(pids):
            if pid <= 0 or pid == os.getpid():
                continue
            if pid_alive(pid):
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
        try:
            wait_until(
                lambda: not any(group_alive(pgid) for pgid in pgids
                                if pgid != own_pgid)
                and not any(pid_alive(pid) for pid in pids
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
            ["git", "-C", str(repo), "config", "user.name", "Worker Test"],
            check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.email",
             "worker@example.test"],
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
            "AGENT_OFFICE_BRIDGE_URL": base,
            "AO_RUNNER_HEARTBEAT_SEC": "0.2",
            "AO_SESSION_HOST_IDLE_EXIT": "1",
        })
        return env

    def _start_bridge(self, port=None):
        if port is None:
            port = free_port()
        base = "http://127.0.0.1:%d" % port
        log_path = self.root / (
            "bridge-%d-%s.log" % (port, secrets.token_hex(4)))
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
            log_tail = ""
            try:
                log_tail = log_path.read_text(
                    encoding="utf-8", errors="replace")[-2000:]
            except OSError:
                pass
            raise AssertionError(
                "bridge did not become healthy: " + log_tail)
        self.base = base
        self.port = port
        return proc, base, port

    def _request(self, base, path, method="GET", body=None, timeout=20.0):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(
            base + path,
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
                raw = response.read().decode("utf-8")
                return response.status, (
                    json.loads(raw) if raw.startswith(("{", "[")) else raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return exc.code, (
                json.loads(raw) if raw.startswith(("{", "[")) else raw)

    def _snapshot(self, base, run_id, include_diff=False):
        status, snapshot = self._request(
            base,
            "/orchestration/runs/%s?diff=%d" % (
                run_id, 1 if include_diff else 0),
        )
        self.assertEqual(status, 200, snapshot)
        return snapshot

    def _code_run(self, base, code_run_id):
        status, payload = self._request(base, "/code/runs/" + code_run_id)
        self.assertEqual(status, 200, payload)
        return payload["run"]

    def _write_script(self, name, source):
        script = self.root / (name + "-" + secrets.token_hex(4) + ".py")
        script.write_text(source, encoding="utf-8")
        return str(script)

    def _create_worker_run(self, base, script_path, objective):
        status, workspace = self._request(
            base, "/code/workspaces", "POST",
            {"path": str(self.repo), "name": objective})
        self.assertEqual(status, 201, workspace)
        command = shlex.join([sys.executable, "-u", script_path])
        status, created = self._request(
            base, "/orchestration/runs", "POST", {
                "objective": objective,
                "workspaceId": workspace["workspace"]["id"],
                "workerCmd": command,
                "agentName": "fake-worker",
                "permissionMode": "auto-edits",
                "concurrency": 1,
                "testCommand": "python3 -m unittest test_sample -q",
            })
        self.assertEqual(status, 201, created)
        run_id = created["run"]["id"]
        status, task = self._request(
            base, "/orchestration/runs/%s/tasks" % run_id, "POST",
            {"title": "Recover worker", "spec": "write feature.txt"})
        self.assertEqual(status, 201, task)
        task_id = task["task"]["id"]
        status, started = self._request(
            base, "/orchestration/tasks/%s/dispatch" % task_id, "POST", {})
        self.assertEqual(status, 201, started)
        dispatch = started["dispatch"]
        code_run = started.get("codeRun") or {}
        return {
            "run_id": run_id,
            "task_id": task_id,
            "dispatch_id": dispatch["id"],
            "code_run_id": code_run.get("id") or dispatch.get("codeRunId") or "",
            "workspace_id": workspace["workspace"]["id"],
        }

    def _raw_code_workspaces(self):
        try:
            data = json.loads(
                (self.state / "code-workspaces.json").read_text("utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _raw_code_run(self, code_run_id):
        for run in self._raw_code_workspaces().get("runs") or []:
            if run.get("id") == code_run_id:
                return run
        return None

    def _db_row(self, runner_run_id):
        db_path = self.state / "agent-office.db"
        if not db_path.exists() or not runner_run_id:
            return None
        conn = sqlite3.connect(str(db_path), timeout=3)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT * FROM runs WHERE id=?", (runner_run_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def _db_evidence(self, runner_run_id):
        db_path = self.state / "agent-office.db"
        conn = sqlite3.connect(str(db_path), timeout=3)
        conn.row_factory = sqlite3.Row
        try:
            rows = conn.execute(
                "SELECT kind, content FROM run_evidence WHERE run_id=? "
                "ORDER BY created_at, id", (runner_run_id,)).fetchall()
            return {row["kind"]: row["content"] for row in rows}
        finally:
            conn.close()

    def _db_run_count(self, task_id):
        db_path = self.state / "agent-office.db"
        conn = sqlite3.connect(str(db_path), timeout=3)
        try:
            return conn.execute(
                "SELECT COUNT(*) FROM runs WHERE task_id=?",
                (task_id,)).fetchone()[0]
        finally:
            conn.close()

    def _wait_worker_running(self, base, ids):
        def running():
            if not (self.root / "worker-starts.txt").exists():
                return None
            raw = self._raw_code_run(ids["code_run_id"])
            if not raw or not raw.get("runnerRunId") or not raw.get("pid"):
                return None
            row = self._db_row(raw["runnerRunId"])
            if not row or row.get("status") != "running":
                return None
            if not row.get("session_pgid"):
                return None
            snapshot = self._snapshot(base, ids["run_id"])
            dispatch = next(
                (item for item in snapshot.get("dispatches") or []
                 if item.get("id") == ids["dispatch_id"]), None)
            if not dispatch or dispatch.get("status") not in (
                    "starting", "running"):
                return None
            code_run = self._code_run(base, ids["code_run_id"])
            if code_run.get("status") not in ("starting", "running"):
                return None
            return raw, row, snapshot
        result = wait_until(
            running, timeout=15.0, interval=0.1,
            message="worker runner running")
        return result

    def _wait_dispatch_completed(self, base, ids):
        def completed():
            snapshot = self._snapshot(base, ids["run_id"], include_diff=True)
            dispatch = next(
                (item for item in snapshot.get("dispatches") or []
                 if item.get("id") == ids["dispatch_id"]), None)
            task = next(
                (item for item in snapshot.get("tasks") or []
                 if item.get("id") == ids["task_id"]), None)
            if dispatch and dispatch.get("status") == "completed" \
                    and task and task.get("status") == "review":
                return snapshot
            return None
        return wait_until(
            completed, timeout=20.0, interval=0.1,
            message="worker dispatch completion")

    def _assert_worker_evidence_complete(self, ids, code_run_id):
        raw = self._raw_code_run(code_run_id)
        self.assertIsNotNone(raw)
        row = self._db_row(raw["runnerRunId"])
        self.assertIsNotNone(row)
        self.assertEqual(row["status"], "waiting_approval", row)
        self.assertFalse(row.get("fail_reason"), row)
        self.assertEqual(row["exit_code"], 0, row)
        self.assertEqual(row["frozen"], 1, row)
        self.assertTrue(row.get("diff_hash"))
        self.assertTrue(row.get("test_output_hash"))
        self.assertTrue(row.get("receipt_hash"))
        self.assertTrue(row.get("head_commit"))
        evidence = self._db_evidence(raw["runnerRunId"])
        self.assertTrue({"exit", "diff", "test_output", "agent_output"}
                        .issubset(evidence.keys()))
        self.assertEqual(json.loads(evidence["exit"]).get("exit_code"), 0)
        self.assertEqual(
            self._db_run_count(raw["runnerTaskId"]), 1,
            "runner must execute exactly once")
        starts = (self.root / "worker-starts.txt").read_text(
            encoding="utf-8").splitlines()
        self.assertEqual(len(starts), 1, starts)
        return raw, row, evidence

    def test_worker_continues_across_bridge_sigkill_and_reconciles_once(self):
        script = self._write_script("resilient", (
            "import os, pathlib, time\n"
            "root = pathlib.Path(%r)\n" % str(self.root) +
            "with (root / 'worker-starts.txt').open('a') as handle:\n"
            "    handle.write(str(os.getpid()) + '\\n')\n"
            "(root / 'worker.pid').write_text(str(os.getpid()))\n"
            "print('WORKER_READY', flush=True)\n"
            "gate = root / 'allow-progress'\n"
            "deadline = time.time() + 10\n"
            "while not gate.exists() and time.time() < deadline:\n"
            "    time.sleep(0.05)\n"
            "(root / 'worker-progress.txt').write_text('progress:' + str(os.getpid()))\n"
            "print('WORKER_PHASE_TWO', flush=True)\n"
            "finish = root / 'allow-finish'\n"
            "deadline = time.time() + 10\n"
            "while not finish.exists() and time.time() < deadline:\n"
            "    time.sleep(0.05)\n"
            "pathlib.Path('feature.txt').write_text('continued across bridge crash\\n')\n"
            "print('WORKER_WRITING_DIFF', flush=True)\n"
            "(root / 'worker-done.txt').write_text('done')\n"
        ))
        proc_a, base_a, port = self._start_bridge()
        ids = self._create_worker_run(
            base_a, script, "worker survives bridge SIGKILL")
        raw, row, _ = self._wait_worker_running(base_a, ids)
        runner_pid = int(raw["pid"])
        agent_pgid = int(row["session_pgid"])
        agent_log = Path(raw["agentLog"])
        self.assertTrue(pid_alive(runner_pid))
        self.assertTrue(group_alive(agent_pgid))

        proc_a.kill()
        proc_a.wait(timeout=5)
        self.assertTrue(pid_alive(runner_pid))
        self.assertTrue(group_alive(agent_pgid))
        (self.root / "allow-progress").write_text("go", encoding="utf-8")

        def phase_two_visible():
            if not (self.root / "worker-progress.txt").exists():
                return False
            try:
                return "WORKER_PHASE_TWO" in agent_log.read_text(
                    encoding="utf-8", errors="replace")
            except OSError:
                return False

        wait_until(
            phase_two_visible, timeout=8.0, interval=0.1,
            message="worker output while bridge is down")
        self.assertTrue(pid_alive(runner_pid))
        self.assertTrue(group_alive(agent_pgid))

        proc_b, base_b, _ = self._start_bridge(port=port)

        def running_after_restart():
            snapshot = self._snapshot(base_b, ids["run_id"])
            dispatch = next(
                (item for item in snapshot.get("dispatches") or []
                 if item.get("id") == ids["dispatch_id"]), None)
            if dispatch and dispatch.get("status") == "running":
                return snapshot
            return None

        self.assertTrue(wait_until(
            running_after_restart,
            timeout=10.0, interval=0.1,
            message="bridge B adoption while worker still running"))
        (self.root / "allow-finish").write_text("go", encoding="utf-8")

        snapshot = self._wait_dispatch_completed(base_b, ids)
        dispatch = next(
            item for item in snapshot.get("dispatches") or []
            if item.get("id") == ids["dispatch_id"])
        self.assertEqual(dispatch.get("status"), "completed")
        self.assertIn("continued across bridge crash", dispatch.get("diff") or "")
        code_run = self._code_run(base_b, ids["code_run_id"])
        self.assertEqual(code_run.get("status"), "waiting_approval", code_run)
        self.assertFalse(code_run.get("failReason"))
        self.assertIn("continued across bridge crash", code_run.get("diff") or "")
        self.assertIn("WORKER_PHASE_TWO", code_run.get("agentOutput") or "")
        self.assertIn("Ran 1 test", code_run.get("testOutput") or "")
        self.assertIn("OK", code_run.get("testOutput") or "")
        raw, _, _ = self._assert_worker_evidence_complete(
            ids, ids["code_run_id"])
        self.assertEqual(raw.get("status"), "waiting_approval")
        self.assertIsNone(proc_b.poll())

    def test_worker_finishes_while_bridge_down_and_reconciles_without_rerun(self):
        script = self._write_script("finish-down", (
            "import os, pathlib, time\n"
            "root = pathlib.Path(%r)\n" % str(self.root) +
            "with (root / 'worker-starts.txt').open('a') as handle:\n"
            "    handle.write(str(os.getpid()) + '\\n')\n"
            "(root / 'worker.pid').write_text(str(os.getpid()))\n"
            "print('WORKER_READY', flush=True)\n"
            "finish = root / 'allow-finish'\n"
            "deadline = time.time() + 10\n"
            "while not finish.exists() and time.time() < deadline:\n"
            "    time.sleep(0.05)\n"
            "time.sleep(0.4)\n"
            "pathlib.Path('feature.txt').write_text('finished while bridge down\\n')\n"
            "print('WORKER_FINISHED_DOWN', flush=True)\n"
            "(root / 'worker-done.txt').write_text('done')\n"
        ))
        proc_a, base_a, port = self._start_bridge()
        ids = self._create_worker_run(
            base_a, script, "worker completes while bridge down")
        raw, row, _ = self._wait_worker_running(base_a, ids)
        runner_pid = int(raw["pid"])
        agent_pgid = int(row["session_pgid"])

        proc_a.kill()
        proc_a.wait(timeout=5)
        self.assertTrue(pid_alive(runner_pid))
        (self.root / "allow-finish").write_text("go", encoding="utf-8")

        def terminal_while_down():
            current = self._db_row(raw["runnerRunId"])
            return (
                current if current
                and current.get("status") == "waiting_approval"
                and not pid_alive(runner_pid)
                and not group_alive(agent_pgid) else None)

        terminal = wait_until(
            terminal_while_down, timeout=10.0, interval=0.1,
            message="worker completion while bridge down")
        self.assertEqual(terminal["exit_code"], 0)
        self.assertTrue((self.root / "worker-done.txt").exists())

        self._start_bridge(port=port)
        snapshot = self._wait_dispatch_completed(self.base, ids)
        dispatch = next(
            item for item in snapshot.get("dispatches") or []
            if item.get("id") == ids["dispatch_id"])
        self.assertEqual(dispatch.get("status"), "completed")
        code_run = self._code_run(self.base, ids["code_run_id"])
        self.assertEqual(code_run.get("status"), "waiting_approval", code_run)
        self.assertIn("finished while bridge down", code_run.get("diff") or "")
        self.assertIn("WORKER_FINISHED_DOWN",
                      code_run.get("agentOutput") or "")
        self.assertIn("Ran 1 test", code_run.get("testOutput") or "")
        raw, _, _ = self._assert_worker_evidence_complete(
            ids, ids["code_run_id"])
        self.assertEqual(raw.get("status"), "waiting_approval")
        self.assertEqual(
            len([run for run in self._raw_code_workspaces().get("runs") or []
                 if run.get("workspaceId") == ids["workspace_id"]]), 1)

    def _sleeping_worker_script(self, name):
        return self._write_script(name, (
            "import os, pathlib, subprocess, sys, time\n"
            "root = pathlib.Path(%r)\n" % str(self.root) +
            "child = subprocess.Popen([\n"
            "    sys.executable, '-c', 'import time; time.sleep(120)'])\n"
            "(root / 'worker.pid').write_text(str(os.getpid()))\n"
            "(root / 'worker-child.pid').write_text(str(child.pid))\n"
            "with (root / 'worker-starts.txt').open('a') as handle:\n"
            "    handle.write(str(os.getpid()) + '\\n')\n"
            "print('WORKER_SLEEPING', flush=True)\n"
            "time.sleep(120)\n"
        ))

    def _assert_stop_processes_gone(self, runner_pid, agent_pgid,
                                    worker_pid=None, child_pid=None):
        wait_until(
            lambda: not pid_alive(runner_pid)
            and not group_alive(agent_pgid)
            and (not worker_pid or not pid_alive(worker_pid))
            and (not child_pid or not pid_alive(child_pid)),
            timeout=4.0,
            interval=0.05,
            message="runner and agent process groups exited",
        )

    def test_worker_stop_proves_runner_and_agent_groups_exited(self):
        script = self._sleeping_worker_script("stop-live")
        _, base, _ = self._start_bridge()
        ids = self._create_worker_run(
            base, script, "verified worker stop")
        raw, row, _ = self._wait_worker_running(base, ids)
        runner_pid = int(raw["pid"])
        agent_pgid = int(row["session_pgid"])
        worker_pid = int(
            (self.root / "worker.pid").read_text(encoding="utf-8").strip())
        child_pid = int(
            (self.root / "worker-child.pid").read_text(
                encoding="utf-8").strip())
        self.assertTrue(pid_alive(runner_pid))
        self.assertTrue(group_alive(agent_pgid))
        self.assertTrue(pid_alive(worker_pid))
        self.assertTrue(pid_alive(child_pid))

        status, stopped = self._request(
            base, "/orchestration/dispatches/%s/stop" % ids["dispatch_id"],
            "POST", {}, timeout=20.0)
        self.assertEqual(status, 200, stopped)
        proof = stopped.get("stopProof") or {}
        self.assertTrue(proof.get("confirmed"), proof)
        self.assertTrue(proof.get("runnerVerifiedGone"), proof)
        self.assertTrue(proof.get("groupVerifiedGone"), proof)
        self.assertFalse(proof.get("runnerAlive"), proof)
        self.assertFalse(proof.get("groupAlive"), proof)
        self.assertEqual(stopped["dispatch"]["status"], "stopped")
        self._assert_stop_processes_gone(
            runner_pid, agent_pgid, worker_pid, child_pid)

        code_run = self._code_run(base, ids["code_run_id"])
        self.assertEqual(code_run.get("status"), "failed", code_run)
        self.assertEqual(code_run.get("failReason"), "killed", code_run)
        snapshot = self._snapshot(base, ids["run_id"])
        task = next(
            row for row in snapshot.get("tasks") or []
            if row.get("id") == ids["task_id"])
        self.assertEqual(task.get("status"), "ready")

        status, repeated = self._request(
            base, "/orchestration/dispatches/%s/stop" % ids["dispatch_id"],
            "POST", {}, timeout=10.0)
        self.assertEqual(status, 200, repeated)
        self.assertEqual(repeated["dispatch"]["status"], "stopped")
        self.assertFalse((repeated.get("stopProof") or {}).get("signaled"))

    def test_worker_stop_after_bridge_restart_is_still_verifiable(self):
        script = self._sleeping_worker_script("stop-restart")
        proc_a, base_a, port = self._start_bridge()
        ids = self._create_worker_run(
            base_a, script, "stop after bridge restart")
        raw, row, _ = self._wait_worker_running(base_a, ids)
        runner_pid = int(raw["pid"])
        agent_pgid = int(row["session_pgid"])
        worker_pid = int(
            (self.root / "worker.pid").read_text(encoding="utf-8").strip())
        child_pid = int(
            (self.root / "worker-child.pid").read_text(
                encoding="utf-8").strip())
        self.assertTrue(raw.get("pidStart"))
        proc_a.kill()
        proc_a.wait(timeout=5)
        self.assertTrue(pid_alive(runner_pid))
        self.assertTrue(group_alive(agent_pgid))

        proc_b, base_b, _ = self._start_bridge(port=port)

        def adopted():
            snapshot = self._snapshot(base_b, ids["run_id"])
            dispatch = next(
                (item for item in snapshot.get("dispatches") or []
                 if item.get("id") == ids["dispatch_id"]), None)
            if not dispatch or dispatch.get("status") not in (
                    "starting", "running"):
                return None
            code_run = self._code_run(base_b, ids["code_run_id"])
            if code_run.get("status") in ("starting", "running") \
                    and code_run.get("runnerRunId"):
                return code_run
            return None
        wait_until(adopted, timeout=10.0, interval=0.1,
                   message="worker adopted by restarted bridge")

        status, stopped = self._request(
            base_b, "/orchestration/dispatches/%s/stop" % ids["dispatch_id"],
            "POST", {}, timeout=20.0)
        self.assertEqual(status, 200, stopped)
        proof = stopped.get("stopProof") or {}
        self.assertTrue(proof.get("confirmed"), proof)
        self.assertTrue(proof.get("runnerVerifiedGone"), proof)
        self.assertTrue(proof.get("groupVerifiedGone"), proof)
        self.assertEqual(stopped["dispatch"]["status"], "stopped")
        self._assert_stop_processes_gone(
            runner_pid, agent_pgid, worker_pid, child_pid)
        self.assertIsNone(proc_b.poll())

    def test_dead_runner_is_orphaned_immediately_after_restart(self):
        script = self._sleeping_worker_script("crashed-runner")
        proc_a, base_a, port = self._start_bridge()
        ids = self._create_worker_run(
            base_a, script, "runner crash orphan recovery")
        raw, row, _ = self._wait_worker_running(base_a, ids)
        runner_pid = int(raw["pid"])
        agent_pgid = int(row["session_pgid"])

        proc_a.kill()
        proc_a.wait(timeout=5)
        os.kill(runner_pid, signal.SIGKILL)
        wait_until(
            lambda: not pid_alive(runner_pid),
            timeout=5.0, interval=0.05,
            message="runner exit after SIGKILL")
        self.assertTrue(group_alive(agent_pgid))

        self._start_bridge(port=port)

        def orphaned():
            current = self._db_row(raw["runnerRunId"])
            code_run = self._code_run(self.base, ids["code_run_id"])
            if current and current.get("status") == "failed" \
                    and current.get("fail_reason") == "orphaned" \
                    and code_run.get("status") == "failed":
                return current, code_run
            return None
        current, code_run = wait_until(
            orphaned, timeout=10.0, interval=0.1,
            message="immediate orphan reconciliation")
        self.assertEqual(current.get("fail_reason"), "orphaned")
        self.assertEqual(code_run.get("failReason"), "orphaned")
        self.assertNotEqual(code_run.get("status"), "running")

    def test_standalone_runner_kill_proves_agent_group_exit(self):
        _, base, _ = self._start_bridge()
        head = subprocess.run(
            ["git", "-C", str(self.repo), "rev-parse", "HEAD"],
            capture_output=True, text=True, check=True).stdout.strip()
        task_id = "standalone-" + secrets.token_hex(4)
        agent_cmd = shlex.join([
            sys.executable, "-c", "import time; time.sleep(60)"])
        runner_proc = subprocess.Popen(
            [
                sys.executable, str(ROOT / "runner.py"),
                "--task-id", task_id,
                "--worktree", str(self.repo),
                "--base-commit", head,
                "--agent-cmd", agent_cmd,
                "--timeout", "60",
            ],
            cwd=str(self.repo),
            env=self._bridge_env(base),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        self.procs.append(runner_proc)

        def running_row():
            db_path = self.state / "agent-office.db"
            if not db_path.exists():
                return None
            conn = sqlite3.connect(str(db_path), timeout=3)
            conn.row_factory = sqlite3.Row
            try:
                row = conn.execute(
                    "SELECT * FROM runs WHERE task_id=? AND status='running' "
                    "AND session_pgid IS NOT NULL LIMIT 1",
                    (task_id,)).fetchone()
                return dict(row) if row else None
            finally:
                conn.close()

        row = wait_until(
            running_row, timeout=10.0, interval=0.1,
            message="standalone runner running")
        run_id = row["id"]
        agent_pgid = int(row["session_pgid"])
        self.assertTrue(group_alive(agent_pgid))

        status, killed = self._request(
            base, "/runs/%s/kill" % run_id, "POST", {}, timeout=15.0)
        self.assertEqual(status, 200, killed)
        proof = killed.get("stopProof") or {}
        self.assertTrue(proof.get("confirmed"), proof)
        self.assertTrue(proof.get("runnerVerifiedGone"), proof)
        self.assertTrue(proof.get("groupVerifiedGone"), proof)
        self.assertFalse(group_alive(agent_pgid))
        runner_proc.wait(timeout=5)
        final_row = self._db_row(run_id)
        self.assertEqual(final_row["status"], "failed")
        self.assertEqual(final_row["fail_reason"], "killed")
        conn = sqlite3.connect(str(self.state / "agent-office.db"), timeout=3)
        try:
            kill_events = conn.execute(
                "SELECT COUNT(*) FROM events WHERE type='kill' "
                "AND resource_id=?", (run_id,)).fetchone()[0]
        finally:
            conn.close()
        self.assertEqual(kill_events, 1)

    def test_reused_pid_is_not_treated_as_live_runner(self):
        decoy = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"])
        self.procs.append(decoy)
        observed = code_workspace.pid_liveness(
            decoy.pid, "simulated:different-start")
        self.assertEqual(observed["state"], "exited")
        self.assertEqual(observed["proof"], "pid_reused")
        self.assertTrue(observed["pidAlive"])
        self.assertFalse(observed["alive"])

        pid_state = self.root / "pid-reuse-state"
        pid_state.mkdir()
        (pid_state / "code-workspaces.json").write_text(
            json.dumps({
                "version": 1,
                "workspaces": [],
                "setupRuns": {},
                "runs": [{
                    "id": "cr-reused-pid",
                    "workspaceId": "ws-none",
                    "runnerTaskId": "code-cr-reused-pid",
                    "status": "running",
                    "pid": decoy.pid,
                    "pidStart": "simulated:different-start",
                    "pidPgid": decoy.pid,
                    "createdAt": "2026-01-01T00:00:00Z",
                    "updatedAt": "2026-01-01T00:00:00Z",
                }],
            }),
            encoding="utf-8",
        )
        store = code_workspace.CodeWorkspaceStore(pid_state)
        self.assertTrue(store.recover_runs())
        recovered = store.get_run("cr-reused-pid")
        self.assertEqual(recovered.get("status"), "failed")
        self.assertEqual(recovered.get("failReason"),
                         "runner_exited_without_run")


if __name__ == "__main__":
    unittest.main()
