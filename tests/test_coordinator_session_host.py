#!/usr/bin/env python3
"""Real-process integration tests for coordinator turns on session_host."""
from __future__ import annotations

import json
import os
import secrets
import shlex
import signal
import socket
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

import session_host as host  # noqa: E402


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


class CoordinatorSessionHostTest(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory(
            prefix="ao-coord-session-host-")
        self.root = Path(self._temp.name)
        self.state = self.root / "state"
        self.state.mkdir()
        self.session_state = self.state / "session-host"
        self.browser_token = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.browser_token + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        (self.state / "providers.json").write_text("{}", encoding="utf-8")
        self.repo = self._make_repo()
        self.procs = []
        self.daemon_pids = set()
        self.base = ""
        self.port = 0

    def tearDown(self):
        cleanup_errors = []
        self._remember_daemon_pid()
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
        self._remember_daemon_pid()
        try:
            listing = host.list_sessions(
                state_dir=self.session_state,
                include_released=True,
                autostart=False,
            )
        except Exception:
            listing = {"sessions": []}
        for session in listing.get("sessions") or []:
            liveness = session.get("liveness") or {}
            if (session.get("status") in host.ACTIVE_STATUSES or
                    liveness.get("groupAlive")):
                try:
                    host.stop_session(
                        session["id"],
                        reason="test_cleanup",
                        grace_seconds=0.25,
                        state_dir=self.session_state,
                        autostart=False,
                    )
                except host.SessionHostError:
                    pass
        try:
            host.shutdown_daemon(state_dir=self.session_state)
        except Exception:
            pass
        for pid in list(self.daemon_pids):
            if host._pid_alive(pid):
                try:
                    os.kill(pid, signal.SIGTERM)
                except OSError:
                    pass
        try:
            wait_until(
                lambda: not any(
                    host._pid_alive(pid) for pid in self.daemon_pids),
                timeout=4.0,
                interval=0.05,
                message="session host daemon cleanup",
            )
        except AssertionError as exc:
            cleanup_errors.append(exc)
        sessions_dir = self.session_state / "sessions"
        for metadata_path in (
                sessions_dir.glob("*.json")
                if sessions_dir.is_dir() else []):
            meta = host._read_json_file(metadata_path)
            if not isinstance(meta, dict):
                continue
            pgid = host._positive_int(meta.get("pgid"))
            if pgid and host._group_alive(pgid):
                try:
                    os.killpg(pgid, signal.SIGKILL)
                except OSError:
                    pass
                cleanup_errors.append(
                    RuntimeError("session process group survived cleanup"))
        self._temp.cleanup()
        if cleanup_errors:
            raise cleanup_errors[0]

    def _make_repo(self):
        repo = self.root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.name", "Coordinator Test"],
            check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.email",
             "coord@example.test"],
            check=True)
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
        return repo

    def _bridge_env(self, extra=None):
        env = dict(os.environ)
        for key in (
                "AGENT_OFFICE_SESSION_HOST_DIR",
                "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
                "BRIDGE_TOKEN",
                "AGENT_OFFICE_BRIDGE_URL"):
            env.pop(key, None)
        env.update({
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.state / "providers.json"),
            "AO_SESSION_HOST_IDLE_EXIT": "5",
            "AGENT_OFFICE_SESSION_STOP_GRACE": "0.25",
        })
        if extra:
            env.update(extra)
        return env

    def _start_bridge(self, extra_env=None, port=None):
        if port is None:
            port = free_port()
        base = "http://127.0.0.1:%d" % port
        env = self._bridge_env({
            "AGENT_OFFICE_BRIDGE_URL": base,
            **(extra_env or {}),
        })
        proc = subprocess.Popen(
            [sys.executable, "-I", str(BRIDGE), "--port", str(port)],
            cwd=str(self.root),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.procs.append(proc)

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
            raise
        self.base = base
        self.port = port
        return proc, base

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

    def _create_run(self, base, script_text, objective="coordinator host run"):
        script = self.root / (
            "coord-" + secrets.token_hex(6) + ".py")
        script.write_text(script_text, encoding="utf-8")
        command = shlex.join([sys.executable, "-u", str(script)])
        status, workspace = self._request(
            base,
            "/code/workspaces",
            "POST",
            {"path": str(self.repo), "name": objective},
        )
        self.assertEqual(status, 201, workspace)
        status, created = self._request(
            base,
            "/orchestration/runs",
            "POST",
            {
                "objective": objective,
                "workspaceId": workspace["workspace"]["id"],
                "coordinatorCmd": command,
                "coordinatorAgent": "fake",
                "workerCmd": "true",
            },
        )
        self.assertEqual(status, 201, created)
        return created["run"]["id"], script

    def _snapshot(self, base, run_id):
        status, snapshot = self._request(
            base, "/orchestration/runs/%s?diff=0" % run_id)
        self.assertEqual(status, 200, snapshot)
        return snapshot

    def _raw_run(self, run_id):
        data = json.loads(
            (self.state / "orchestration.json").read_text(encoding="utf-8"))
        return next(row for row in data["runs"] if row["id"] == run_id)

    def _remember_daemon_pid(self):
        info = host._load_daemon_info(self.session_state)
        if info and host._pid_alive(info["pid"]):
            self.daemon_pids.add(int(info["pid"]))

    def _log_text(self, run_id, suffix=".log"):
        return (
            self.state / "orchestration-coordinator" /
            (run_id + suffix)
        ).read_text(encoding="utf-8")

    def test_coordinator_turn_uses_session_host_and_redacts_output(self):
        proc_a, base = self._start_bridge()
        run_id, _ = self._create_run(
            base,
            "import os\n"
            "print('COORDINATOR_LINE_ONE', flush=True)\n"
            "print('debug-token=' + os.environ.get('AO_ORCH_TOKEN', ''), flush=True)\n"
            "print('COORDINATOR_LINE_TWO', flush=True)\n",
            "session host turn",
        )

        def settled():
            snapshot = self._snapshot(base, run_id)
            run = snapshot["run"]
            return (
                snapshot if run.get("coordinatorStatus") == "idle" and
                (run.get("coordinatorTurns") or 0) >= 1 else None)

        snapshot = wait_until(
            settled, timeout=20.0, message="coordinator turn completion")
        run = snapshot["run"]
        self.assertEqual(run.get("coordinatorError"), "")
        self.assertEqual(run.get("coordinatorTurns"), 1)
        self.assertFalse(run.get("coordinatorSessionActive"))
        self.assertEqual(run.get("coordinatorSessionStatus"), "exited")
        self.assertEqual(run.get("coordinatorSessionExitCode"), 0)
        session_id = run.get("coordinatorSessionId") or ""
        self.assertTrue(session_id.startswith("sess-"))
        self.assertNotIn("coordinatorToken", run)

        self._remember_daemon_pid()
        listing = host.list_sessions(
            state_dir=self.session_state,
            include_released=True,
            autostart=False,
        )
        matching = [
            row for row in listing.get("sessions") or []
            if row.get("label") == "coordinator:" + run_id
        ]
        self.assertEqual(len(matching), 1)
        self.assertEqual(matching[0]["id"], session_id)
        self.assertEqual(matching[0]["status"], "exited")
        self.assertEqual(matching[0]["exitCode"], 0)
        self.assertTrue(matching[0]["requestId"].startswith(
            "coordinator:" + run_id + ":"))

        log_text = self._log_text(run_id)
        self.assertTrue(log_text.startswith("== "))
        self.assertIn("COORDINATOR_LINE_ONE", log_text)
        self.assertIn("COORDINATOR_LINE_TWO", log_text)
        thread_text = self._log_text(run_id, "-thread.md")
        self.assertIn("COORDINATOR_LINE_ONE", thread_text)
        self.assertIn("COORDINATOR_LINE_TWO", thread_text)
        coordinator_token = str(self._raw_run(run_id).get("coordinatorToken") or "")
        self.assertTrue(coordinator_token)
        self.assertNotIn(coordinator_token, log_text)
        self.assertNotIn(coordinator_token, thread_text)

        status, transcript = self._request(
            base, "/orchestration/runs/%s/transcript" % run_id)
        self.assertEqual(status, 200, transcript)
        self.assertIn(
            "COORDINATOR_LINE_TWO",
            transcript.get("coordinatorText") or "")
        self.assertTrue(transcript.get("coordinatorEvents"))
        self.assertNotIn(
            coordinator_token, json.dumps(transcript, ensure_ascii=False))
        self.assertIsNone(proc_a.poll())

    def test_hard_crash_warm_reattach_finishes_once(self):
        proc_a, base = self._start_bridge()
        started = self.root / "warm-started"
        starts = self.root / "warm-runs.txt"
        final = self.root / "warm-final.txt"
        run_id, _ = self._create_run(
            base,
            "import pathlib, time\n"
            "root = pathlib.Path(%r)\n" % str(self.root) +
            "with (root / 'warm-runs.txt').open('a') as handle:\n"
            "    handle.write('start\\n')\n"
            "(root / 'warm-started').write_text('started')\n"
            "print('WARM_PHASE_ONE', flush=True)\n"
            "time.sleep(3.2)\n"
            "print('WARM_PHASE_TWO', flush=True)\n"
            "with (root / 'warm-final.txt').open('a') as handle:\n"
            "    handle.write('done\\n')\n",
            "warm reattach",
        )

        def phase_one_visible():
            if not started.exists():
                return False
            snapshot = self._snapshot(base, run_id)
            run = snapshot["run"]
            if not run.get("coordinatorSessionId"):
                return False
            log_path = (
                self.state / "orchestration-coordinator" /
                (run_id + ".log"))
            return (
                log_path.exists() and
                "WARM_PHASE_ONE" in log_path.read_text(encoding="utf-8")
            )

        wait_until(
            phase_one_visible, timeout=15.0,
            message="phase one visible before bridge crash")
        before = self._snapshot(base, run_id)["run"]
        session_id = before["coordinatorSessionId"]
        self._remember_daemon_pid()
        proc_a.kill()
        proc_a.wait(timeout=5)
        self.assertIsNotNone(proc_a.poll())
        live = host.get_session(
            session_id, state_dir=self.session_state, autostart=False)
        self.assertIn(
            live.get("status"), ("running", "running_unverified"),
            live)
        self.assertIsNone(live.get("exitCode"))

        proc_b, base_b = self._start_bridge(port=self.port)

        def reattached_and_complete():
            snapshot = self._snapshot(base_b, run_id)
            run = snapshot["run"]
            if (run.get("coordinatorStatus") == "idle" and
                    run.get("coordinatorTurns") == 1):
                return snapshot
            return None

        snapshot = wait_until(
            reattached_and_complete, timeout=20.0,
            message="warm reattach finalization")
        run = snapshot["run"]
        self.assertEqual(run.get("coordinatorError"), "")
        self.assertEqual(run.get("coordinatorTurns"), 1)
        self.assertEqual(run.get("coordinatorSessionId"), session_id)
        self.assertEqual(run.get("coordinatorSessionStatus"), "exited")
        log_text = self._log_text(run_id)
        self.assertIn("WARM_PHASE_ONE", log_text)
        self.assertIn("WARM_PHASE_TWO", log_text)
        self.assertNotIn("ERROR:", log_text)
        thread_text = self._log_text(run_id, "-thread.md")
        self.assertIn("WARM_PHASE_TWO", thread_text)
        self.assertEqual(
            (self.root / "warm-runs.txt").read_text().splitlines(),
            ["start"])
        self.assertEqual(
            (self.root / "warm-final.txt").read_text().splitlines(),
            ["done"])
        listing = host.list_sessions(
            state_dir=self.session_state,
            include_released=True,
            autostart=False,
        )
        matching = [
            row for row in listing.get("sessions") or []
            if row.get("label") == "coordinator:" + run_id
        ]
        self.assertEqual(len(matching), 1)
        self.assertEqual(matching[0]["id"], session_id)
        status, transcript = self._request(
            base_b, "/orchestration/runs/%s/transcript" % run_id)
        self.assertEqual(status, 200, transcript)
        self.assertIn(
            "WARM_PHASE_TWO",
            transcript.get("coordinatorText") or "")
        self.assertIsNone(proc_b.poll())

    def test_bridge_crash_keeps_delivering_message_and_delivers_once(self):
        proc_a, base = self._start_bridge()
        marker = self.root / "queued-target.txt"
        run_id, _ = self._create_run(
            base,
            "import os, pathlib, time\n"
            "prompt = os.environ.get('AGENT_OFFICE_PROMPT', '')\n"
            "if 'WARM_QUEUE_TARGET' not in prompt:\n"
            "    print('BOOTSTRAP_DONE', flush=True)\n"
            "    raise SystemExit(0)\n"
            "root = pathlib.Path(%r)\n" % str(self.root) +
            "with (root / 'queued-target.txt').open('a') as handle:\n"
            "    handle.write('target\\n')\n"
            "print('QUEUE_PHASE_ONE', flush=True)\n"
            "time.sleep(3.0)\n"
            "print('QUEUE_PHASE_TWO', flush=True)\n",
            "queued warm reattach",
        )

        def bootstrap_done():
            snapshot = self._snapshot(base, run_id)
            run = snapshot["run"]
            return snapshot if (
                run.get("coordinatorTurns") == 1 and
                run.get("coordinatorStatus") == "idle") else None

        wait_until(
            bootstrap_done, timeout=15.0,
            message="bootstrap turn completion")
        status, sent = self._request(
            base,
            "/orchestration/runs/%s/send" % run_id,
            "POST",
            {
                "target": "coordinator",
                "mode": "immediate",
                "text": "WARM_QUEUE_TARGET run once",
            },
        )
        self.assertIn(status, (200, 202), sent)
        message_id = sent["message"]["id"]

        def delivering():
            if not marker.exists():
                return False
            snapshot = self._snapshot(base, run_id)
            row = next(
                (item for item in snapshot.get("queue") or []
                 if item.get("id") == message_id), None)
            run = snapshot["run"]
            return (
                snapshot if row and row.get("status") == "delivering" and
                run.get("coordinatorStatus") == "working" and
                run.get("coordinatorSessionId") else None)

        delivering_snapshot = wait_until(
            delivering, timeout=15.0,
            message="coordinator message delivery in flight")
        session_id = delivering_snapshot["run"]["coordinatorSessionId"]
        self._remember_daemon_pid()
        proc_a.kill()
        proc_a.wait(timeout=5)
        self.assertIn(
            host.get_session(
                session_id,
                state_dir=self.session_state,
                autostart=False,
            ).get("status"),
            ("running", "running_unverified"),
        )

        _, base_b = self._start_bridge(port=self.port)

        def delivered():
            snapshot = self._snapshot(base_b, run_id)
            run = snapshot["run"]
            row = next(
                (item for item in snapshot.get("queue") or []
                 if item.get("id") == message_id), None)
            return (
                snapshot if row and row.get("status") == "delivered" and
                run.get("coordinatorStatus") == "idle" and
                run.get("coordinatorTurns") == 2 else None)

        snapshot = wait_until(
            delivered, timeout=20.0,
            message="queued message delivery after reattach")
        run = snapshot["run"]
        self.assertEqual(run.get("coordinatorError"), "")
        self.assertEqual(
            (self.root / "queued-target.txt").read_text().splitlines(),
            ["target"])
        self.assertIn("QUEUE_PHASE_TWO", self._log_text(run_id))
        listing = host.list_sessions(
            state_dir=self.session_state,
            include_released=True,
            autostart=False,
        )
        self.assertEqual(len([
            row for row in listing.get("sessions") or []
            if row.get("label") == "coordinator:" + run_id
        ]), 2)

    def test_interrupt_uses_stop_proof_then_runs_replacement(self):
        _, base = self._start_bridge()
        replacement = self.root / "interrupt-replacement.txt"
        pid_file = self.root / "interrupt-long.pid"
        run_id, _ = self._create_run(
            base,
            "import os, pathlib, signal, time\n"
            "root = pathlib.Path(%r)\n" % str(self.root) +
            "prompt = os.environ.get('AGENT_OFFICE_PROMPT', '')\n"
            "if 'INTERRUPT_REPLACEMENT' in prompt:\n"
            "    (root / 'interrupt-replacement.txt').write_text('ran\\n')\n"
            "    print('REPLACEMENT_DONE', flush=True)\n"
            "    raise SystemExit(0)\n"
            "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
            "(root / 'interrupt-long.pid').write_text(str(os.getpid()))\n"
            "print('LONG_RUNNING', flush=True)\n"
            "time.sleep(30)\n",
            "coordinator interrupt",
        )

        def running():
            if not pid_file.exists():
                return None
            snapshot = self._snapshot(base, run_id)
            run = snapshot["run"]
            if (run.get("coordinatorStatus") == "working" and
                    run.get("coordinatorSessionId")):
                return snapshot
            return None

        snapshot = wait_until(
            running, timeout=15.0, message="long coordinator running")
        session_id = snapshot["run"]["coordinatorSessionId"]
        old_pid = int(pid_file.read_text().strip())
        self.assertTrue(host._group_alive(old_pid))
        self._remember_daemon_pid()

        status, interrupted = self._request(
            base,
            "/orchestration/runs/%s/send" % run_id,
            "POST",
            {
                "target": "coordinator",
                "mode": "interrupt",
                "text": "INTERRUPT_REPLACEMENT now",
            },
            timeout=25.0,
        )
        self.assertEqual(status, 202, interrupted)
        self.assertTrue(interrupted.get("interrupted"), interrupted)
        proof = interrupted.get("interruptProof") or {}
        self.assertTrue(proof.get("confirmed"), proof)
        self.assertTrue(proof.get("signaled"), proof)
        self.assertEqual(proof.get("reason"), "signaled")
        self.assertEqual(proof.get("sessionId"), session_id)
        stop_proof = proof.get("stopProof") or {}
        self.assertTrue(stop_proof.get("confirmed"), stop_proof)
        self.assertFalse(stop_proof.get("groupAlive"), stop_proof)
        self.assertIn("SIGTERM", stop_proof.get("signalSequence") or [])
        self.assertIn("SIGKILL", stop_proof.get("signalSequence") or [])

        def replacement_completed():
            if not replacement.exists():
                return None
            snapshot = self._snapshot(base, run_id)
            run = snapshot["run"]
            return snapshot if (
                run.get("coordinatorStatus") == "idle" and
                (run.get("coordinatorTurns") or 0) >= 2) else None

        final_snapshot = wait_until(
            replacement_completed, timeout=20.0,
            message="replacement coordinator turn")
        final_run = final_snapshot["run"]
        self.assertEqual(final_run.get("coordinatorError"), "")
        self.assertGreaterEqual(final_run.get("coordinatorTurns") or 0, 2)
        self.assertFalse(host._group_alive(old_pid))
        message_id = interrupted["message"]["id"]
        row = next(
            item for item in final_snapshot.get("queue") or []
            if item.get("id") == message_id)
        self.assertEqual(row.get("status"), "delivered")
        self.assertTrue(
            (row.get("interruptProof") or {}).get("confirmed"))
        listing = host.list_sessions(
            state_dir=self.session_state,
            include_released=True,
            autostart=False,
        )
        matching = [
            item for item in listing.get("sessions") or []
            if item.get("label") == "coordinator:" + run_id
        ]
        self.assertEqual(len(matching), 2)
        old_session = next(
            item for item in matching if item.get("id") == session_id)
        self.assertEqual(old_session.get("status"), "stopped")
        self.assertTrue(
            (old_session.get("stopProof") or {}).get("confirmed"))

    def test_legacy_working_runs_without_host_session_use_recovered(self):
        _, base_a = self._start_bridge()
        status, workspace = self._request(
            base_a,
            "/code/workspaces",
            "POST",
            {"path": str(self.repo), "name": "legacy fallback"},
        )
        self.assertEqual(status, 201, workspace)
        status, created = self._request(
            base_a,
            "/orchestration/runs",
            "POST",
            {
                "objective": "legacy placeholder",
                "workspaceId": workspace["workspace"]["id"],
                "workerCmd": "true",
            },
        )
        self.assertEqual(status, 201, created)
        self.procs[-1].terminate()
        self.procs[-1].wait(timeout=5)

        script = self.root / "legacy-recover.py"
        script.write_text(
            "import os, pathlib\n"
            "run_id = os.environ.get('AO_ORCH_RUN', '')\n"
            "pathlib.Path(%r).joinpath('legacy-' + run_id + '.txt').write_text('ok')\n" % str(self.root) +
            "print('LEGACY_FALLBACK_OK ' + run_id, flush=True)\n",
            encoding="utf-8")
        command = shlex.join([sys.executable, "-u", str(script)])
        state_path = self.state / "orchestration.json"
        data = json.loads(state_path.read_text(encoding="utf-8"))
        base_run = next(
            row for row in data["runs"]
            if row["id"] == created["run"]["id"])
        first = dict(base_run)
        first.update({
            "id": "run-legacy-no-session",
            "objective": "legacy no session",
            "mode": "coordinator",
            "coordinatorCmd": command,
            "coordinatorStatus": "working",
            "coordinatorError": "stale working",
            "coordinatorSessionId": "",
            "coordinatorSessionActive": False,
            "coordinatorEvents": [],
            "auto": True,
            "status": "running",
        })
        second = dict(first)
        second.update({
            "id": "run-legacy-missing-session",
            "objective": "legacy missing session",
            "coordinatorSessionId": "sess-doesnotexist0000",
        })
        data["runs"] = [first, second]
        state_path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding="utf-8")

        _, base_b = self._start_bridge(port=self.port)
        run_ids = [first["id"], second["id"]]

        def recovered():
            snapshots = [self._snapshot(base_b, run_id) for run_id in run_ids]
            if all(
                    snapshot["run"].get("coordinatorStatus") == "idle" and
                    snapshot["run"].get("coordinatorTurns") == 1 and
                    snapshot["run"].get("coordinatorError") == ""
                    for snapshot in snapshots):
                return snapshots
            return None

        snapshots = wait_until(
            recovered, timeout=20.0,
            message="legacy coordinator recovery")
        for snapshot in snapshots:
            run = snapshot["run"]
            self.assertTrue(run.get("coordinatorSessionId"))
            self.assertEqual(run.get("coordinatorError"), "")
            marker = self.root / ("legacy-%s.txt" % run["id"])
            self.assertTrue(marker.exists(), run["id"])
        listing = host.list_sessions(
            state_dir=self.session_state,
            include_released=True,
            autostart=False,
        )
        self.assertEqual(len([
            row for row in listing.get("sessions") or []
            if row.get("label", "").startswith("coordinator:run-legacy-")
        ]), 2)

    def test_nonzero_exit_and_timeout_are_mapped(self):
        _, base = self._start_bridge(extra_env={"AO_COORDINATOR_TIMEOUT": "1"})
        nonzero_id, _ = self._create_run(
            base,
            "import sys\n"
            "print('NONZERO_READY', flush=True)\n"
            "sys.exit(7)\n",
            "coordinator nonzero",
        )
        timeout_id, _ = self._create_run(
            base,
            "import signal, time\n"
            "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
            "print('TIMEOUT_READY', flush=True)\n"
            "time.sleep(20)\n",
            "coordinator timeout",
        )

        def final_runs():
            nonzero = self._snapshot(base, nonzero_id)
            timed_out = self._snapshot(base, timeout_id)
            if (nonzero["run"].get("coordinatorStatus") == "idle" and
                    timed_out["run"].get("coordinatorStatus") == "idle"):
                return nonzero, timed_out
            return None

        nonzero, timed_out = wait_until(
            final_runs, timeout=20.0,
            message="nonzero and timeout finalization")
        self.assertEqual(
            nonzero["run"].get("coordinatorError"),
            "coordinator exited with code 7")
        self.assertEqual(nonzero["run"].get("coordinatorTurns"), 1)
        self.assertEqual(
            timed_out["run"].get("coordinatorError"),
            "coordinator timed out")
        self.assertEqual(timed_out["run"].get("coordinatorTurns"), 1)
        timeout_session = host.get_session(
            timed_out["run"]["coordinatorSessionId"],
            state_dir=self.session_state,
            autostart=False,
        )
        self.assertEqual(timeout_session.get("status"), "stopped")
        self.assertTrue(
            (timeout_session.get("stopProof") or {}).get("confirmed"))
        self.assertTrue(
            (timeout_session.get("stopProof") or {}).get("timedOut"))


class ProcessIdentityFormatTest(unittest.TestCase):
    @unittest.skipUnless(
        sys.platform == "darwin",
        "darwin libproc identity format guard")
    def test_unreadable_libproc_result_never_mixes_ps_timestamp_format(self):
        original_start = host._darwin_proc_start
        original_loaded = host._LIBPROC_LOADED
        original_lib = host._LIBPROC
        try:
            host._LIBPROC_LOADED = True
            host._LIBPROC = object()
            host._darwin_proc_start = lambda pid: None
            self.assertIsNone(host._proc_start(os.getpid()))
            alive, observed, state, matches = host._pid_identity_state(
                os.getpid(), "darwin:1.000000")
            self.assertTrue(alive)
            self.assertIsNone(observed)
            self.assertEqual(state, "unreadable")
            self.assertFalse(matches)
        finally:
            host._darwin_proc_start = original_start
            host._LIBPROC_LOADED = original_loaded
            host._LIBPROC = original_lib


if __name__ == "__main__":
    unittest.main()
