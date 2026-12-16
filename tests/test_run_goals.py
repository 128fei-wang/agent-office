#!/usr/bin/env python3
"""Goal completion criteria: store contract and real bridge integration."""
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

import orchestration  # noqa: E402
import session_host as host  # noqa: E402


BRIDGE = ROOT / "bridge.py"
ORCHCTL = ROOT / "scripts" / "orchctl.py"
OPENER = build_opener(ProxyHandler({}))
GOAL_KEYS = {
    "criteria", "verifyCommand", "maxIterations", "iterations", "status",
    "lastCheck", "history", "createdAt", "updatedAt",
}


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=15.0, interval=0.05, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001 - keep the original failure
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("%s: %r" % (message, last_error))
    raise AssertionError("timed out waiting for " + message)


class RunGoalStoreTest(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory(prefix="ao-run-goal-store-")
        self.state = Path(self._temp.name) / "state"
        self.path = self.state / "orchestration.json"
        self.store = orchestration.OrchestrationStore(self.path)
        created = self.store.create_run({
            "objective": "goal store contract",
            "workspaceId": "ws-goal-test",
            "coordinatorCmd": "true",
            "workerCmd": "true",
        })
        self.run_id = created["id"]
        self.store.set_coordinator(
            self.run_id, auto=True, status="running")

    def tearDown(self):
        self._temp.cleanup()

    def _deliver_queued_goal_messages(self):
        for row in self.store.list_queue(
                self.run_id, target="coordinator", status="queued"):
            if not row.get("goalContinuation"):
                continue
            self.store.begin_queue_delivery(self.run_id, row["id"])
            self.store.complete_queue_delivery(
                self.run_id, row["id"], action="coordinator_turn")

    def test_goal_contract_validation_projection_and_persistence(self):
        public = self.store.public_run(self.store._run(self.run_id))
        self.assertIsNone(public["goal"])
        self.assertNotIn("goalRevision", public)
        self.assertNotIn("goalPendingEval", public)

        bad_cases = (
            ({}, "bad_goal_criteria"),
            ({"criteria": "   "}, "bad_goal_criteria"),
            ({"criteria": 7}, "bad_goal_criteria"),
            ({"criteria": {"text": "x"}}, "bad_goal_criteria"),
            ({"criteria": "x" * 4001}, "bad_goal_criteria"),
            ({"criteria": "ok", "verifyCommand": 7},
             "bad_goal_verify_command"),
            ({"criteria": "ok", "verifyCommand": ["true"]},
             "bad_goal_verify_command"),
            ({"criteria": "ok", "verifyCommand": "x" * 2001},
             "bad_goal_verify_command"),
            ({"criteria": "ok", "maxIterations": True},
             "bad_goal_max_iterations"),
            ({"criteria": "ok", "maxIterations": "5"},
             "bad_goal_max_iterations"),
            ({"criteria": "ok", "maxIterations": 2.5},
             "bad_goal_max_iterations"),
            ({"criteria": "ok", "maxIterations": 0},
             "bad_goal_max_iterations"),
            ({"criteria": "ok", "maxIterations": 21},
             "bad_goal_max_iterations"),
        )
        for body, code in bad_cases:
            with self.assertRaises(orchestration.OrchestrationError) as caught:
                self.store.set_goal(self.run_id, body)
            self.assertEqual(caught.exception.status, 400, body)
            self.assertEqual(caught.exception.code, code, body)

        goal = self.store.set_goal(self.run_id, {
            "criteria": "  4000-char and 2000-char bounds work  ",
            "verifyCommand": "  " + ("v" * 2000) + "  ",
            "maxIterations": 20,
        })
        self.assertEqual(set(goal.keys()), GOAL_KEYS)
        self.assertEqual(goal["status"], "active")
        self.assertEqual(goal["iterations"], 0)
        self.assertIsNone(goal["lastCheck"])
        self.assertEqual(goal["history"], [])
        self.assertEqual(goal["verifyCommand"], "v" * 2000)

        goal = self.store.set_goal(self.run_id, {
            "criteria": "build and test pass",
            "maxIterations": 3,
        })
        self.assertEqual(goal["verifyCommand"], "")
        self.assertEqual(goal["maxIterations"], 3)
        snapshot = self.store.snapshot(self.run_id)
        self.assertEqual(snapshot["run"]["goal"], goal)
        self.assertNotIn("goalRevision", snapshot["run"])
        self.assertNotIn("goalScheduleSeq", snapshot["run"])
        self.assertNotIn("goalEvaluatedTurnIds", snapshot["run"])
        self.assertNotIn("goalPendingEval", snapshot["run"])

        begin = self.store.begin_goal_evaluation(
            self.run_id, "turn-one", coordinator_met=False)
        self.assertFalse(begin["skip"])
        applied = self.store.apply_goal_evaluation(
            self.run_id, "turn-one", False, "coordinator", None,
            "not met yet")
        self.assertTrue(applied["applied"])
        self.assertTrue(applied["scheduled"])
        self.assertEqual(applied["goal"]["iterations"], 1)
        self.assertEqual(
            applied["goal"]["lastCheck"]["source"], "coordinator")
        self.assertIsNone(applied["goal"]["lastCheck"]["exitCode"])
        self.assertEqual(applied["goal"]["history"][0]["iteration"], 0)
        self.assertEqual(
            set(applied["goal"]["lastCheck"].keys()),
            {"at", "met", "source", "exitCode", "summary"},
        )

        reloaded = orchestration.OrchestrationStore(self.path)
        restored = reloaded.public_run(reloaded._run(self.run_id))
        self.assertEqual(restored["goal"], applied["goal"])
        self.assertNotIn("goalPendingEval", restored)
        self.assertEqual(
            reloaded.get_goal(self.run_id)["criteria"],
            "build and test pass",
        )

        replaced = reloaded.set_goal(self.run_id, {
            "criteria": "replacement criteria",
            "verifyCommand": "true",
            "maxIterations": 2,
        })
        self.assertEqual(replaced["status"], "active")
        self.assertEqual(replaced["iterations"], 0)
        self.assertIsNone(replaced["lastCheck"])
        self.assertEqual(replaced["history"], [])
        queue = reloaded.list_queue(
            self.run_id, target="coordinator")
        self.assertTrue(any(
            row.get("goalContinuation") and row.get("status") == "cancelled"
            for row in queue))

    def test_pending_evaluation_survives_reload_and_preserves_marker(self):
        self.store.set_goal(self.run_id, {
            "criteria": "recover pending marker",
            "maxIterations": 2,
        })
        begun = self.store.begin_goal_evaluation(
            self.run_id, "pending-turn", coordinator_met=True)
        self.assertFalse(begun["skip"])
        reloaded = orchestration.OrchestrationStore(self.path)
        pending = reloaded.pending_goal_evaluations()
        self.assertEqual(len(pending), 1)
        self.assertEqual(pending[0]["runId"], self.run_id)
        self.assertEqual(pending[0]["turnId"], "pending-turn")
        resumed = reloaded.begin_goal_evaluation(
            self.run_id, "pending-turn", coordinator_met=False)
        self.assertFalse(resumed["skip"])
        self.assertTrue(resumed["resumed"])
        self.assertTrue(resumed["coordinatorMet"])
        applied = reloaded.apply_goal_evaluation(
            self.run_id, "pending-turn", True, "coordinator", None,
            "包含独立行 GOAL_MET")
        self.assertTrue(applied["applied"])
        self.assertEqual(applied["goal"]["status"], "met")
        self.assertEqual(reloaded.pending_goal_evaluations(), [])
        duplicate = reloaded.apply_goal_evaluation(
            self.run_id, "pending-turn", False, "coordinator", None,
            "must not overwrite")
        self.assertFalse(duplicate["applied"])
        self.assertEqual(
            reloaded.get_goal(self.run_id)["status"], "met")

    def test_evaluation_dedupe_history_limit_and_max_reached(self):
        self.store.set_goal(self.run_id, {
            "criteria": "bounded loop",
            "maxIterations": 2,
        })
        first = self.store.begin_goal_evaluation(
            self.run_id, "turn-a", coordinator_met=False)
        self.assertFalse(first["skip"])
        result = self.store.apply_goal_evaluation(
            self.run_id, "turn-a", False, "coordinator", None,
            "first failure")
        self.assertTrue(result["applied"])
        self.assertEqual(result["goal"]["iterations"], 1)
        goal_messages = [
            row for row in self.store.list_queue(self.run_id)
            if row.get("goalContinuation")]
        self.assertEqual(len(goal_messages), 1)
        duplicate = self.store.apply_goal_evaluation(
            self.run_id, "turn-a", False, "coordinator", None,
            "duplicate must be ignored")
        self.assertFalse(duplicate["applied"])
        duplicate_begin = self.store.begin_goal_evaluation(
            self.run_id, "turn-a", coordinator_met=False)
        self.assertTrue(duplicate_begin["skip"])
        self.assertEqual(
            self.store.get_goal(self.run_id)["iterations"], 1)
        self.assertEqual(len([
            row for row in self.store.list_queue(self.run_id)
            if row.get("goalContinuation")]), 1)

        self._deliver_queued_goal_messages()
        second = self.store.begin_goal_evaluation(
            self.run_id, "turn-b", coordinator_met=False)
        self.assertFalse(second["skip"])
        result = self.store.apply_goal_evaluation(
            self.run_id, "turn-b", False, "coordinator", None,
            "second failure")
        self.assertTrue(result["scheduled"])
        self.assertEqual(result["goal"]["iterations"], 2)
        self._deliver_queued_goal_messages()
        third = self.store.begin_goal_evaluation(
            self.run_id, "turn-c", coordinator_met=False)
        self.assertFalse(third["skip"])
        result = self.store.apply_goal_evaluation(
            self.run_id, "turn-c", False, "coordinator", None,
            "third failure")
        self.assertEqual(result["goal"]["status"], "max_reached")
        self.assertEqual(result["goal"]["iterations"], 2)
        self.assertFalse(result["scheduled"])
        self.assertEqual(len(result["goal"]["history"]), 3)
        self.assertEqual(
            [row["iteration"] for row in result["goal"]["history"]],
            [0, 1, 2],
        )

        # A long-running goal keeps only the most recent 20 checks.
        self.store.set_goal(self.run_id, {
            "criteria": "history bound",
            "maxIterations": 20,
        })
        for index in range(21):
            begin = self.store.begin_goal_evaluation(
                self.run_id, "limit-turn-%d" % index)
            self.assertFalse(begin["skip"], index)
            self.store.apply_goal_evaluation(
                self.run_id, "limit-turn-%d" % index, False,
                "coordinator", None, "failure %d" % index)
            self._deliver_queued_goal_messages()
        bounded = self.store.get_goal(self.run_id)
        self.assertEqual(bounded["status"], "max_reached")
        self.assertEqual(bounded["iterations"], 20)
        self.assertEqual(len(bounded["history"]), 20)
        self.assertEqual(bounded["history"][-1]["iteration"], 20)

    def test_pause_resume_clear_and_user_queue_survive(self):
        self.store.set_goal(self.run_id, {
            "criteria": "pause and resume",
            "maxIterations": 2,
        })
        self.store.begin_goal_evaluation(self.run_id, "pause-turn-1")
        applied = self.store.apply_goal_evaluation(
            self.run_id, "pause-turn-1", False, "coordinator", None,
            "unmet")
        self.assertTrue(applied["scheduled"])
        user_message = self.store.enqueue_message(self.run_id, {
            "target": "coordinator",
            "mode": "immediate",
            "text": "user message must remain queued",
        })
        queued_goal = [
            row for row in self.store.list_queue(self.run_id)
            if row.get("goalContinuation")][0]

        paused, scheduled = self.store.pause_goal(
            self.run_id, True)
        self.assertFalse(scheduled)
        self.assertEqual(paused["status"], "paused")
        self.assertEqual(paused["iterations"], 0)
        rows = {row["id"]: row for row in self.store.list_queue(
            self.run_id)}
        self.assertEqual(
            rows[queued_goal["id"]]["status"], "cancelled")
        self.assertEqual(
            rows[user_message["id"]]["status"], "queued")
        skipped = self.store.begin_goal_evaluation(
            self.run_id, "paused-turn")
        self.assertTrue(skipped["skip"])
        self.assertEqual(
            self.store.get_goal(self.run_id)["history"],
            applied["goal"]["history"],
        )

        resumed, scheduled = self.store.pause_goal(
            self.run_id, False)
        self.assertTrue(scheduled)
        self.assertEqual(resumed["status"], "active")
        self.assertEqual(resumed["iterations"], 1)
        pending_goal = [
            row for row in self.store.list_queue(
                self.run_id, status="queued")
            if row.get("goalContinuation")]
        self.assertEqual(len(pending_goal), 1)
        again, scheduled_again = self.store.pause_goal(
            self.run_id, False)
        self.assertFalse(scheduled_again)
        self.assertEqual(again["status"], "active")
        self.assertEqual(len([
            row for row in self.store.list_queue(
                self.run_id, status="queued")
            if row.get("goalContinuation")]), 1)

        cleared = self.store.clear_goal(self.run_id)
        self.assertEqual(cleared["status"], "cleared")
        self.assertEqual(len(cleared["history"]), 1)
        queued_ids = {
            row["id"] for row in self.store.list_queue(
                self.run_id, status="queued")}
        self.assertIn(user_message["id"], queued_ids)
        self.assertFalse(any(
            row.get("goalContinuation") for row in
            self.store.list_queue(self.run_id, status="queued")))
        self.assertEqual(
            self.store.clear_goal(self.run_id)["status"], "cleared")
        for paused_value in (True, False):
            with self.assertRaises(orchestration.OrchestrationError) as caught:
                self.store.pause_goal(self.run_id, paused_value)
            self.assertEqual(caught.exception.status, 409)
            self.assertEqual(caught.exception.code, "goal_terminal")


class RunGoalBridgeTest(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory(prefix="ao-run-goals-")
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
        self.bridge_logs = []
        self.daemon_pids = set()
        self.workspace_id = ""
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
        for handle in self.bridge_logs:
            try:
                handle.close()
            except OSError:
                pass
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
            ["git", "-C", str(repo), "config", "user.name", "Goal Test"],
            check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.email",
             "goal@example.test"],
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
                "AGENT_OFFICE_SESSION_TOKEN",
                "BRIDGE_TOKEN",
                "AGENT_OFFICE_BRIDGE_URL",
                "AO_GOAL_VERIFY_TIMEOUT",
                "AO_COORDINATOR_TIMEOUT",
                "GOAL_TEST_API_KEY"):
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
        log_handle = (
            self.root / ("bridge-%d-%s.log" % (
                port, secrets.token_hex(3)))).open("w", encoding="utf-8")
        self.bridge_logs.append(log_handle)
        proc = subprocess.Popen(
            [sys.executable, "-I", str(BRIDGE), "--port", str(port)],
            cwd=str(self.root),
            env=env,
            stdout=log_handle,
            stderr=subprocess.STDOUT,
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
                    json.loads(raw)
                    if raw.startswith(("{", "[")) else raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return exc.code, (
                json.loads(raw)
                if raw.startswith(("{", "[")) else raw)

    def _ensure_workspace(self, base):
        if self.workspace_id:
            return self.workspace_id
        status, workspace = self._request(
            base, "/code/workspaces", "POST", {
                "path": str(self.repo),
                "name": "Goal Workspace",
            })
        self.assertEqual(status, 201, workspace)
        self.workspace_id = workspace["workspace"]["id"]
        return self.workspace_id

    def _create_board_run(self, base, objective="goal api board run"):
        workspace_id = self._ensure_workspace(base)
        status, created = self._request(
            base, "/orchestration/runs", "POST", {
                "objective": objective,
                "workspaceId": workspace_id,
                "workerCmd": "true",
                "agentName": "noop",
            })
        self.assertEqual(status, 201, created)
        return created["run"]["id"]

    def _write_coordinator(self, name, body):
        counter = self.root / (name + ".count")
        calls = self.root / (name + ".calls.jsonl")
        script = self.root / (name + ".py")
        header = (
            "import fcntl, json, os, pathlib, subprocess, sys, time\n"
            "ROOT = pathlib.Path(%r)\n" % str(self.root) +
            "COUNTER = pathlib.Path(%r)\n" % str(counter) +
            "CALLS = pathlib.Path(%r)\n" % str(calls) +
            "CLI = %r\n" % str(ORCHCTL) +
            "PROMPT = os.environ.get('AGENT_OFFICE_PROMPT', '')\n"
            "RUN_ID = os.environ.get('AO_ORCH_RUN', '')\n"
            "\n"
            "def next_turn():\n"
            "    with COUNTER.open('a+', encoding='utf-8') as handle:\n"
            "        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)\n"
            "        try:\n"
            "            handle.seek(0)\n"
            "            raw = handle.read().strip()\n"
            "            turn = int(raw or '0') + 1\n"
            "            handle.seek(0)\n"
            "            handle.truncate()\n"
            "            handle.write(str(turn))\n"
            "            handle.flush()\n"
            "        finally:\n"
            "            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)\n"
            "    with CALLS.open('a', encoding='utf-8') as handle:\n"
            "        handle.write(json.dumps({\n"
            "            'turn': turn, 'prompt': PROMPT, 'runId': RUN_ID,\n"
            "        }, ensure_ascii=False) + '\\n')\n"
            "    return turn\n"
            "\n"
            "def wait_for(path, timeout=25):\n"
            "    path = pathlib.Path(path)\n"
            "    deadline = time.time() + timeout\n"
            "    while time.time() < deadline:\n"
            "        if path.exists():\n"
            "            return\n"
            "        time.sleep(0.02)\n"
            "    raise SystemExit('timeout waiting for ' + str(path))\n"
            "\n"
            "def run(*args, check=True):\n"
            "    proc = subprocess.run(\n"
            "        [sys.executable, CLI, *args],\n"
            "        capture_output=True, text=True)\n"
            "    if check and proc.returncode != 0:\n"
            "        raise SystemExit(proc.stderr or proc.stdout)\n"
            "    return proc\n"
            "\n"
            "turn = next_turn()\n"
        )
        script.write_text(header + body, encoding="utf-8")
        return script, calls

    def _create_coordinator_run(self, base, script, objective):
        workspace_id = self._ensure_workspace(base)
        command = shlex.join([sys.executable, "-u", str(script)])
        status, created = self._request(
            base, "/orchestration/runs", "POST", {
                "objective": objective,
                "workspaceId": workspace_id,
                "coordinatorCmd": command,
                "coordinatorAgent": "fake-goal-coordinator",
                "workerCmd": "true",
                "agentName": "noop",
            })
        self.assertEqual(status, 201, created)
        return created["run"]["id"]

    def _snapshot(self, base, run_id):
        status, snapshot = self._request(
            base, "/orchestration/runs/%s?diff=0" % run_id)
        self.assertEqual(status, 200, snapshot)
        return snapshot

    def _wait_snapshot(self, base, run_id, predicate,
                       timeout=25.0, message="snapshot condition"):
        def current():
            snapshot = self._snapshot(base, run_id)
            return snapshot if predicate(snapshot) else None

        return wait_until(current, timeout=timeout, message=message)

    def _goal(self, base, run_id):
        status, payload = self._request(
            base, "/orchestration/runs/%s/goal" % run_id)
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload.get("runId"), run_id)
        return payload.get("goal")

    def _set_goal(self, base, run_id, body):
        status, payload = self._request(
            base, "/orchestration/runs/%s/goal" % run_id,
            "POST", body)
        self.assertEqual(status, 200, payload)
        return payload["goal"]

    def _pause_goal(self, base, run_id, paused):
        status, payload = self._request(
            base, "/orchestration/runs/%s/goal/pause" % run_id,
            "POST", {"paused": paused})
        self.assertEqual(status, 200, payload)
        return payload["goal"]

    def _cli_calls(self, calls_path):
        if not calls_path.exists():
            return []
        return [
            json.loads(line)
            for line in calls_path.read_text(
                encoding="utf-8").splitlines()
            if line.strip()
        ]

    def _remember_daemon_pid(self):
        info = host._load_daemon_info(self.session_state)
        if info and host._pid_alive(info["pid"]):
            self.daemon_pids.add(int(info["pid"]))

    def test_goal_api_validation_controls_and_restart_persistence(self):
        _, base = self._start_bridge()
        run_id = self._create_board_run(base)
        missing_run = "run-does-not-exist"

        status, payload = self._request(
            base, "/orchestration/runs/%s/goal" % missing_run)
        self.assertEqual(status, 404, payload)
        status, payload = self._request(
            base, "/orchestration/runs/%s/goal" % missing_run,
            "POST", {"criteria": "valid"})
        self.assertEqual(status, 404, payload)
        status, payload = self._request(
            base, "/orchestration/runs/%s/goal/pause" % missing_run,
            "POST", {"paused": True})
        self.assertEqual(status, 404, payload)
        status, payload = self._request(
            base, "/orchestration/runs/%s/goal" % missing_run,
            "DELETE")
        self.assertEqual(status, 404, payload)

        status, payload = self._request(
            base, "/orchestration/runs/%s/goal" % run_id)
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload, {"runId": run_id, "goal": None})
        self.assertIsNone(self._snapshot(base, run_id)["run"]["goal"])
        status, payload = self._request(
            base, "/orchestration/runs/%s/goal/pause" % run_id,
            "POST", {"paused": True})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload.get("code"), "goal_not_set")
        status, payload = self._request(
            base, "/orchestration/runs/%s/goal" % run_id, "DELETE")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload, {"goal": None})

        invalid_cases = (
            ({}, 400, "bad_goal_criteria"),
            ({"criteria": "   "}, 400, "bad_goal_criteria"),
            ({"criteria": 9}, 400, "bad_goal_criteria"),
            ({"criteria": {"x": 1}}, 400, "bad_goal_criteria"),
            ({"criteria": "x" * 4001}, 400, "bad_goal_criteria"),
            ({"criteria": "ok", "verifyCommand": 9},
             400, "bad_goal_verify_command"),
            ({"criteria": "ok", "verifyCommand": "x" * 2001},
             400, "bad_goal_verify_command"),
            ({"criteria": "ok", "maxIterations": True},
             400, "bad_goal_max_iterations"),
            ({"criteria": "ok", "maxIterations": "5"},
             400, "bad_goal_max_iterations"),
            ({"criteria": "ok", "maxIterations": 1.5},
             400, "bad_goal_max_iterations"),
            ({"criteria": "ok", "maxIterations": 0},
             400, "bad_goal_max_iterations"),
            ({"criteria": "ok", "maxIterations": 21},
             400, "bad_goal_max_iterations"),
        )
        for body, expected_status, expected_code in invalid_cases:
            status, payload = self._request(
                base, "/orchestration/runs/%s/goal" % run_id,
                "POST", body)
            self.assertEqual(status, expected_status, (body, payload))
            self.assertEqual(payload.get("code"), expected_code, body)

        accepted = self._set_goal(base, run_id, {
            "criteria": "a" * 4000,
            "verifyCommand": "b" * 2000,
            "maxIterations": 20,
        })
        self.assertEqual(len(accepted["criteria"]), 4000)
        self.assertEqual(len(accepted["verifyCommand"]), 2000)
        self.assertEqual(accepted["maxIterations"], 20)

        goal = self._set_goal(base, run_id, {
            "criteria": "  ship the release  ",
            "verifyCommand": "  test -f release.txt  ",
            "maxIterations": 2,
        })
        self.assertEqual(set(goal.keys()), GOAL_KEYS)
        self.assertEqual(goal["criteria"], "ship the release")
        self.assertEqual(goal["verifyCommand"], "test -f release.txt")
        self.assertEqual(goal["maxIterations"], 2)
        self.assertEqual(goal["iterations"], 0)
        self.assertEqual(goal["status"], "active")
        self.assertIsNone(goal["lastCheck"])
        self.assertEqual(goal["history"], [])
        self.assertTrue(goal["createdAt"].endswith("Z"))
        self.assertTrue(goal["updatedAt"].endswith("Z"))
        self.assertEqual(self._goal(base, run_id), goal)
        snapshot = self._snapshot(base, run_id)
        self.assertEqual(snapshot["run"]["goal"], goal)
        self.assertFalse(any(
            key.startswith("goal") and key != "goal"
            for key in snapshot["run"]))
        raw_state = json.loads(
            (self.state / "orchestration.json").read_text(
                encoding="utf-8"))
        raw_run = next(
            row for row in raw_state["runs"] if row["id"] == run_id)
        self.assertEqual(raw_run["goal"], goal)

        for bad in ({}, {"paused": "yes"}, {"paused": 1}):
            status, payload = self._request(
                base, "/orchestration/runs/%s/goal/pause" % run_id,
                "POST", bad)
            self.assertEqual(status, 400, (bad, payload))
            self.assertEqual(payload.get("code"), "bad_goal_paused")

        paused = self._pause_goal(base, run_id, True)
        self.assertEqual(paused["status"], "paused")
        self.assertEqual(
            self._pause_goal(base, run_id, True)["status"], "paused")
        active = self._pause_goal(base, run_id, False)
        self.assertEqual(active["status"], "active")
        self.assertEqual(
            self._pause_goal(base, run_id, False)["status"], "active")

        cleared = self._request(
            base, "/orchestration/runs/%s/goal" % run_id, "DELETE")
        self.assertEqual(cleared[0], 200, cleared[1])
        self.assertEqual(
            set(cleared[1].keys()), {"goal"})
        self.assertEqual(cleared[1]["goal"]["status"], "cleared")
        again = self._request(
            base, "/orchestration/runs/%s/goal" % run_id, "DELETE")
        self.assertEqual(again[0], 200, again[1])
        self.assertEqual(again[1]["goal"]["status"], "cleared")
        for paused_value in (True, False):
            status, payload = self._request(
                base, "/orchestration/runs/%s/goal/pause" % run_id,
                "POST", {"paused": paused_value})
            self.assertEqual(status, 409, payload)
            self.assertEqual(payload.get("code"), "goal_terminal")

        replacement = self._set_goal(base, run_id, {
            "criteria": "persisted across restart",
            "verifyCommand": "true",
            "maxIterations": 4,
        })
        self.assertEqual(replacement["status"], "active")
        paused_replacement = self._pause_goal(
            base, run_id, True)
        proc_a = self.procs[-1]
        proc_a.terminate()
        proc_a.wait(timeout=5)

        _, base_b = self._start_bridge(port=self.port)
        restored = self._goal(base_b, run_id)
        self.assertEqual(restored, paused_replacement)
        resumed = self._pause_goal(base_b, run_id, False)
        self.assertEqual(resumed["status"], "active")
        status, payload = self._request(
            base_b, "/orchestration/runs/%s/goal" % run_id, "DELETE")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["goal"]["status"], "cleared")

    def test_verify_command_success_marks_met_without_auto_continue(self):
        _, base = self._start_bridge()
        script, calls_path = self._write_coordinator(
            "goal-verify-success",
            "(ROOT / 'success.started').write_text(str(turn))\n"
            "if turn == 1:\n"
            "    wait_for(ROOT / 'success.release')\n"
            "pathlib.Path('ready.txt').write_text('ready')\n"
            "print('VERIFY_SUCCESS_READY', flush=True)\n"
            "run('finish', '--summary', 'goal verified')\n",
        )
        run_id = self._create_coordinator_run(
            base, script, "verify command success")
        wait_until(
            lambda: (self.root / "success.started").exists(),
            timeout=15.0, message="first coordinator turn started")
        self._set_goal(base, run_id, {
            "criteria": "ready.txt exists",
            "verifyCommand": "test -f ready.txt",
            "maxIterations": 3,
        })
        (self.root / "success.release").write_text(
            "go", encoding="utf-8")
        snapshot = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["goal"]["status"] == "met" and
                snap["run"]["status"] == "done" and
                snap["run"]["coordinatorStatus"] == "idle" else None),
            message="verified goal completion",
        )
        run = snapshot["run"]
        goal = run["goal"]
        self.assertEqual(goal["iterations"], 0)
        self.assertEqual(goal["status"], "met")
        self.assertEqual(goal["lastCheck"]["met"], True)
        self.assertEqual(goal["lastCheck"]["source"], "command")
        self.assertEqual(goal["lastCheck"]["exitCode"], 0)
        self.assertIn("验证命令通过", goal["lastCheck"]["summary"])
        self.assertEqual(len(goal["history"]), 1)
        self.assertEqual(goal["history"][0]["iteration"], 0)
        self.assertFalse(any(
            row.get("goalContinuation")
            for row in snapshot.get("queue") or []))
        self.assertTrue(any(
            message.get("type") == "goal" and
            "目标完成标准已满足" in (message.get("subject") or "")
            for message in snapshot.get("messages") or []))
        self.assertEqual(len(self._cli_calls(calls_path)), 1)

    def test_missing_workspace_makes_verify_explicitly_unmet(self):
        _, base = self._start_bridge()
        script, calls_path = self._write_coordinator(
            "goal-missing-workspace",
            "(ROOT / ('missing-workspace-%d.started' % turn)).write_text(\n"
            "    str(turn))\n"
            "if turn == 1:\n"
            "    wait_for(ROOT / 'missing-workspace.release')\n"
            "print('MISSING_WORKSPACE_TURN_%d' % turn, flush=True)\n",
        )
        command = shlex.join([sys.executable, "-u", str(script)])
        status, created = self._request(
            base, "/orchestration/runs", "POST", {
                "objective": "missing workspace goal evaluation",
                "workspaceId": "ws-does-not-exist",
                "coordinatorCmd": command,
                "coordinatorAgent": "fake-goal-coordinator",
                "workerCmd": "true",
                "agentName": "noop",
            })
        self.assertEqual(status, 201, created)
        run_id = created["run"]["id"]
        wait_until(
            lambda: (self.root / "missing-workspace-1.started").exists(),
            timeout=15.0, message="missing workspace turn started")
        self._set_goal(base, run_id, {
            "criteria": "workspace path must be readable",
            "verifyCommand": "true",
            "maxIterations": 1,
        })
        (self.root / "missing-workspace.release").write_text(
            "go", encoding="utf-8")
        snapshot = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["goal"]["status"] == "max_reached" and
                snap["run"]["coordinatorTurns"] == 2 and
                snap["run"]["coordinatorStatus"] == "idle" else None),
            message="missing workspace verify failures",
        )
        goal = snapshot["run"]["goal"]
        self.assertEqual(goal["iterations"], 1)
        self.assertEqual(len(goal["history"]), 2)
        for check in goal["history"]:
            self.assertFalse(check["met"])
            self.assertEqual(check["source"], "command")
            self.assertIsNone(check["exitCode"])
            self.assertIn("无法执行验证命令", check["summary"])
            self.assertIn("workspace", check["summary"].lower())
        self.assertEqual(len(self._cli_calls(calls_path)), 2)

    def test_verify_failure_auto_continues_until_max_reached(self):
        _, base = self._start_bridge()
        script, calls_path = self._write_coordinator(
            "goal-verify-fail",
            "(ROOT / ('verify-fail-turn-%d.started' % turn)).write_text(\n"
            "    str(turn))\n"
            "if turn == 1:\n"
            "    wait_for(ROOT / 'verify-fail.release')\n"
            "print('VERIFY_ATTEMPT_%d' % turn, flush=True)\n"
            "run('finish', '--summary', 'attempt %d' % turn)\n",
        )
        run_id = self._create_coordinator_run(
            base, script, "verify command reaches max")
        wait_until(
            lambda: (self.root / "verify-fail-turn-1.started").exists(),
            timeout=15.0, message="first verify turn started")
        self._set_goal(base, run_id, {
            "criteria": "CRITERIA_VERIFY_MARKER",
            "verifyCommand":
                "printf 'VERIFY_FALSE_EVIDENCE\\n' >&2; exit 7",
            "maxIterations": 2,
        })
        (self.root / "verify-fail.release").write_text(
            "go", encoding="utf-8")
        snapshot = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["goal"]["status"] == "max_reached" and
                snap["run"]["status"] == "done" and
                snap["run"]["coordinatorTurns"] == 3 and
                snap["run"]["coordinatorStatus"] == "idle" else None),
            message="max reached after automatic continuations",
        )
        goal = snapshot["run"]["goal"]
        self.assertEqual(goal["iterations"], 2)
        self.assertEqual(goal["status"], "max_reached")
        self.assertEqual(
            [row["iteration"] for row in goal["history"]],
            [0, 1, 2],
        )
        for check in goal["history"]:
            self.assertFalse(check["met"])
            self.assertEqual(check["source"], "command")
            self.assertEqual(check["exitCode"], 7)
            self.assertIn(
                "VERIFY_FALSE_EVIDENCE", check["summary"])
        self.assertIn(
            "VERIFY_FALSE_EVIDENCE", goal["lastCheck"]["summary"])

        goal_rows = [
            row for row in snapshot.get("queue") or []
            if row.get("goalContinuation")]
        self.assertEqual(len(goal_rows), 2)
        self.assertEqual(
            [row["goalIteration"] for row in goal_rows], [1, 2])
        for row in goal_rows:
            self.assertEqual(row["status"], "delivered")
            self.assertEqual(row["createdBy"], "goal")
            self.assertEqual(row["source"], "goal")
            self.assertIn(
                "CRITERIA_VERIFY_MARKER", row["text"])
            self.assertIn(
                "VERIFY_FALSE_EVIDENCE", row["text"])
            self.assertIn("verifyCommand", row["text"])
            self.assertIn("返回 0", row["text"])
        self.assertTrue(any(
            message.get("type") == "goal" and
            "目标已达到最大自动继续次数" in
            (message.get("subject") or "")
            for message in snapshot.get("messages") or []))
        self.assertEqual(len(self._cli_calls(calls_path)), 3)
        for paused_value in (True, False):
            status, payload = self._request(
                base, "/orchestration/runs/%s/goal/pause" % run_id,
                "POST", {"paused": paused_value})
            self.assertEqual(status, 409, payload)
            self.assertEqual(payload.get("code"), "goal_terminal")

    def test_coordinator_marker_requires_exact_standalone_goal_met(self):
        _, base = self._start_bridge()
        script, calls_path = self._write_coordinator(
            "goal-coordinator-marker",
            "if turn == 1:\n"
            "    (ROOT / 'marker.started').write_text('1')\n"
            "    wait_for(ROOT / 'marker.release')\n"
            "    print('GOAL_MET: reason is not an exact line', flush=True)\n"
            "    print('not finished', flush=True)\n"
            "else:\n"
            "    print('summary complete', flush=True)\n"
            "    print('  goal_met  ', flush=True)\n",
        )
        run_id = self._create_coordinator_run(
            base, script, "coordinator marker")
        wait_until(
            lambda: (self.root / "marker.started").exists(),
            timeout=15.0, message="marker turn started")
        self._set_goal(base, run_id, {
            "criteria": "MARKER_CRITERIA",
            "maxIterations": 3,
        })
        (self.root / "marker.release").write_text(
            "go", encoding="utf-8")
        snapshot = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["goal"]["status"] == "met" and
                snap["run"]["coordinatorTurns"] == 2 and
                snap["run"]["coordinatorStatus"] == "idle" else None),
            message="coordinator marker goal met",
        )
        goal = snapshot["run"]["goal"]
        self.assertEqual(goal["iterations"], 1)
        self.assertEqual(len(goal["history"]), 2)
        self.assertFalse(goal["history"][0]["met"])
        self.assertTrue(goal["history"][1]["met"])
        self.assertEqual(goal["history"][0]["source"], "coordinator")
        self.assertEqual(goal["history"][1]["source"], "coordinator")
        self.assertIsNone(goal["history"][0]["exitCode"])
        self.assertIsNone(goal["history"][1]["exitCode"])
        self.assertIn(
            "未包含独立行 GOAL_MET",
            goal["history"][0]["summary"])
        self.assertIn(
            "包含独立行 GOAL_MET",
            goal["history"][1]["summary"])
        rows = [
            row for row in snapshot.get("queue") or []
            if row.get("goalContinuation")]
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["status"], "delivered")
        self.assertEqual(row["goalIteration"], 1)
        self.assertIn("MARKER_CRITERIA", row["text"])
        self.assertIn("GOAL_MET", row["text"])
        self.assertIn("最后一行", row["text"])
        self.assertIn("未包含独立行 GOAL_MET", row["text"])
        calls = self._cli_calls(calls_path)
        self.assertEqual(len(calls), 2)
        self.assertIn("MARKER_CRITERIA", calls[1]["prompt"])
        self.assertIn("【Goal 自动继续 #1/3】", calls[1]["prompt"])

    def test_pause_blocks_evaluation_and_resume_queues_exactly_once(self):
        _, base = self._start_bridge()
        script, calls_path = self._write_coordinator(
            "goal-pause-resume",
            "(ROOT / ('pause-turn-%d.started' % turn)).write_text(\n"
            "    str(turn))\n"
            "wait_for(ROOT / ('pause-turn-%d.release' % turn))\n"
            "print('PAUSE_TURN_%d' % turn, flush=True)\n",
        )
        run_id = self._create_coordinator_run(
            base, script, "goal pause and resume")
        wait_until(
            lambda: (self.root / "pause-turn-1.started").exists(),
            timeout=15.0, message="pause turn one started")
        self._set_goal(base, run_id, {
            "criteria": "PAUSE_CRITERIA",
            "verifyCommand": "exit 5",
            "maxIterations": 2,
        })
        (self.root / "pause-turn-1.release").write_text(
            "go", encoding="utf-8")
        wait_until(
            lambda: (self.root / "pause-turn-2.started").exists(),
            timeout=20.0, message="first automatic continuation started")
        paused = self._pause_goal(base, run_id, True)
        self.assertEqual(paused["status"], "paused")
        (self.root / "pause-turn-2.release").write_text(
            "go", encoding="utf-8")
        snapshot = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["coordinatorTurns"] == 2 and
                snap["run"]["coordinatorStatus"] == "idle" and
                snap["run"]["coordinatorQueue"] == 0 and
                not snap["run"]["coordinatorSessionActive"] else None),
            message="paused goal coordinator idle",
        )
        self.assertEqual(len(snapshot["run"]["goal"]["history"]), 1)
        self.assertEqual(snapshot["run"]["goal"]["iterations"], 1)
        self.assertEqual(len(self._cli_calls(calls_path)), 2)
        self.assertFalse(
            (self.root / "pause-turn-3.started").exists())
        self.assertFalse(any(
            row.get("goalContinuation") and row.get("status") == "queued"
            for row in snapshot.get("queue") or []))

        resumed = self._pause_goal(base, run_id, False)
        self.assertEqual(resumed["status"], "active")
        wait_until(
            lambda: (self.root / "pause-turn-3.started").exists(),
            timeout=20.0, message="resumed goal continuation started")
        calls = self._cli_calls(calls_path)
        self.assertEqual(len(calls), 3)
        self.assertIn("暂停恢复后触发", calls[2]["prompt"])
        mid = self._snapshot(base, run_id)
        goal_rows = [
            row for row in mid.get("queue") or []
            if row.get("goalContinuation")]
        self.assertEqual(
            [row["goalIteration"] for row in goal_rows], [1, 2])
        self.assertEqual(mid["run"]["goal"]["iterations"], 2)
        (self.root / "pause-turn-3.release").write_text(
            "go", encoding="utf-8")
        final = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["goal"]["status"] == "max_reached" and
                snap["run"]["coordinatorTurns"] == 3 and
                snap["run"]["coordinatorStatus"] == "idle" else None),
            message="resumed goal reached max",
        )
        self.assertEqual(final["run"]["goal"]["iterations"], 2)
        self.assertEqual(len(final["run"]["goal"]["history"]), 2)
        self.assertEqual(len(self._cli_calls(calls_path)), 3)

    def test_clear_goal_stops_future_automatic_continue(self):
        _, base = self._start_bridge()
        script, calls_path = self._write_coordinator(
            "goal-clear",
            "(ROOT / ('clear-turn-%d.started' % turn)).write_text(\n"
            "    str(turn))\n"
            "wait_for(ROOT / ('clear-turn-%d.release' % turn))\n"
            "print('CLEAR_TURN_%d' % turn, flush=True)\n",
        )
        run_id = self._create_coordinator_run(
            base, script, "clear goal stops loop")
        wait_until(
            lambda: (self.root / "clear-turn-1.started").exists(),
            timeout=15.0, message="clear turn one started")
        self._set_goal(base, run_id, {
            "criteria": "CLEAR_CRITERIA",
            "verifyCommand": "exit 6",
            "maxIterations": 3,
        })
        (self.root / "clear-turn-1.release").write_text(
            "go", encoding="utf-8")
        wait_until(
            lambda: (self.root / "clear-turn-2.started").exists(),
            timeout=20.0, message="clear continuation started")
        status, cleared = self._request(
            base, "/orchestration/runs/%s/goal" % run_id, "DELETE")
        self.assertEqual(status, 200, cleared)
        self.assertEqual(cleared["goal"]["status"], "cleared")
        self.assertEqual(len(cleared["goal"]["history"]), 1)
        (self.root / "clear-turn-2.release").write_text(
            "go", encoding="utf-8")
        snapshot = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["coordinatorTurns"] == 2 and
                snap["run"]["coordinatorStatus"] == "idle" and
                snap["run"]["coordinatorQueue"] == 0 and
                not snap["run"]["coordinatorSessionActive"] else None),
            message="cleared goal coordinator idle",
        )
        self.assertEqual(snapshot["run"]["goal"]["status"], "cleared")
        self.assertEqual(len(snapshot["run"]["goal"]["history"]), 1)
        self.assertEqual(len(self._cli_calls(calls_path)), 2)
        self.assertFalse((self.root / "clear-turn-3.started").exists())
        self.assertFalse(any(
            row.get("goalContinuation") and row.get("status") == "queued"
            for row in snapshot.get("queue") or []))

    def test_goal_continuation_and_user_message_coexist_without_loss(self):
        _, base = self._start_bridge()
        script, calls_path = self._write_coordinator(
            "goal-coexist",
            "if turn == 1:\n"
            "    (ROOT / 'coexist.started').write_text('1')\n"
            "    wait_for(ROOT / 'coexist.release')\n"
            "print('COEXIST_TURN_%d' % turn, flush=True)\n",
        )
        run_id = self._create_coordinator_run(
            base, script, "goal and user message coexist")
        wait_until(
            lambda: (self.root / "coexist.started").exists(),
            timeout=15.0, message="coexist turn started")
        self._set_goal(base, run_id, {
            "criteria": "COEXIST_CRITERIA",
            "verifyCommand": "exit 1",
            "maxIterations": 1,
        })
        status, sent = self._request(
            base, "/orchestration/runs/%s/send" % run_id,
            "POST", {
                "target": "coordinator",
                "mode": "immediate",
                "text": "USER_COEXIST_KEEP",
            })
        self.assertIn(status, (200, 202), sent)
        user_message_id = sent["message"]["id"]
        (self.root / "coexist.release").write_text(
            "go", encoding="utf-8")
        snapshot = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["goal"]["status"] == "max_reached" and
                snap["run"]["coordinatorTurns"] == 3 and
                snap["run"]["coordinatorStatus"] == "idle" and
                snap["run"]["coordinatorQueue"] == 0 else None),
            message="goal and user messages both delivered",
        )
        queue = snapshot.get("queue") or []
        user_rows = [
            row for row in queue if row.get("id") == user_message_id]
        goal_rows = [
            row for row in queue if row.get("goalContinuation")]
        self.assertEqual(len(user_rows), 1)
        self.assertEqual(user_rows[0]["status"], "delivered")
        self.assertEqual(user_rows[0]["text"], "USER_COEXIST_KEEP")
        self.assertEqual(len(goal_rows), 1)
        self.assertEqual(goal_rows[0]["status"], "delivered")
        self.assertEqual(goal_rows[0]["goalIteration"], 1)
        self.assertEqual(snapshot["run"]["goal"]["iterations"], 1)
        self.assertEqual(len(snapshot["run"]["goal"]["history"]), 3)
        calls = self._cli_calls(calls_path)
        self.assertEqual(len(calls), 3)
        self.assertTrue(any(
            "USER_COEXIST_KEEP" in call["prompt"] for call in calls))
        self.assertTrue(any(
            "COEXIST_CRITERIA" in call["prompt"] and
            "【Goal 自动继续 #1/1】" in call["prompt"]
            for call in calls))

    def test_bridge_restart_continues_goal_without_duplicate_evaluation(self):
        proc_a, base = self._start_bridge()
        script, calls_path = self._write_coordinator(
            "goal-restart",
            "(ROOT / ('restart-turn-%d.started' % turn)).write_text(\n"
            "    str(turn))\n"
            "if turn in (1, 2):\n"
            "    wait_for(ROOT / ('restart-turn-%d.release' % turn))\n"
            "print('RESTART_TURN_%d' % turn, flush=True)\n",
        )
        run_id = self._create_coordinator_run(
            base, script, "goal across bridge restart")
        wait_until(
            lambda: (self.root / "restart-turn-1.started").exists(),
            timeout=15.0, message="restart turn one started")
        self._set_goal(base, run_id, {
            "criteria": "RESTART_CRITERIA",
            "verifyCommand": "exit 4",
            "maxIterations": 1,
        })
        (self.root / "restart-turn-1.release").write_text(
            "go", encoding="utf-8")
        wait_until(
            lambda: (self.root / "restart-turn-2.started").exists(),
            timeout=20.0, message="restart turn two started")
        before = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["coordinatorTurns"] == 1 and
                snap["run"]["coordinatorStatus"] == "working" and
                snap["run"]["coordinatorSessionId"] and
                snap["run"]["goal"]["iterations"] == 1 else None),
            message="working goal continuation before restart")
        session_id = before["run"]["coordinatorSessionId"]
        self._remember_daemon_pid()
        proc_a.kill()
        proc_a.wait(timeout=5)

        _, base_b = self._start_bridge(port=self.port)
        persisted = self._goal(base_b, run_id)
        self.assertEqual(persisted["criteria"], "RESTART_CRITERIA")
        self.assertEqual(persisted["iterations"], 1)
        (self.root / "restart-turn-2.release").write_text(
            "go", encoding="utf-8")
        final = self._wait_snapshot(
            base_b, run_id,
            lambda snap: (
                snap if snap["run"]["goal"]["status"] == "max_reached" and
                snap["run"]["coordinatorTurns"] == 2 and
                snap["run"]["coordinatorStatus"] == "idle" and
                snap["run"]["coordinatorQueue"] == 0 else None),
            message="goal continuation after bridge restart",
        )
        goal = final["run"]["goal"]
        self.assertEqual(goal["iterations"], 1)
        self.assertEqual(len(goal["history"]), 2)
        self.assertEqual(final["run"]["coordinatorSessionId"], session_id)
        goal_rows = [
            row for row in final.get("queue") or []
            if row.get("goalContinuation")]
        self.assertEqual(len(goal_rows), 1)
        self.assertEqual(goal_rows[0]["status"], "delivered")
        self.assertEqual(len(self._cli_calls(calls_path)), 2)
        self.assertFalse(
            (self.root / "restart-turn-3.started").exists())

    def test_verify_output_is_redacted_and_tail_limited(self):
        fake_env_secret = "goal-secret-" + secrets.token_hex(8)
        fake_bearer = "bearer-" + secrets.token_hex(12) + "ABCDEFGH"
        fake_sk = "sk-" + secrets.token_hex(14)
        _, base = self._start_bridge(extra_env={
            "GOAL_TEST_API_KEY": fake_env_secret,
        })
        verify_script = self.repo / (
            "goal-verify-" + secrets.token_hex(4) + ".py")
        verify_script.write_text(
            "import os, sys\n"
            "print('HEAD_DROP_MARKER')\n"
            "print('A' * 12000)\n"
            "print('TAIL_KEEP_MARKER')\n"
            "print('api_key=' + os.environ.get('GOAL_TEST_API_KEY', ''))\n"
            "print('Authorization: Bearer ' + %r)\n" % fake_bearer +
            "print(%r)\n" % fake_sk,
            encoding="utf-8",
        )
        script, calls_path = self._write_coordinator(
            "goal-redaction",
            "if turn == 1:\n"
            "    (ROOT / 'redaction.started').write_text('1')\n"
            "    wait_for(ROOT / 'redaction.release')\n"
            "print('REDACTION_TURN', flush=True)\n",
        )
        run_id = self._create_coordinator_run(
            base, script, "goal output redaction")
        wait_until(
            lambda: (self.root / "redaction.started").exists(),
            timeout=15.0, message="redaction turn started")
        self._set_goal(base, run_id, {
            "criteria": "redacted output",
            "verifyCommand": shlex.join(
                [sys.executable, str(verify_script)]),
            "maxIterations": 1,
        })
        (self.root / "redaction.release").write_text(
            "go", encoding="utf-8")
        snapshot = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["goal"]["status"] == "met" and
                snap["run"]["coordinatorStatus"] == "idle" else None),
            message="redacted verify result",
        )
        goal = snapshot["run"]["goal"]
        summary = goal["lastCheck"]["summary"]
        self.assertIn("TAIL_KEEP_MARKER", summary)
        self.assertNotIn("HEAD_DROP_MARKER", summary)
        self.assertIn("[redacted]", summary)
        self.assertLessEqual(len(summary.encode("utf-8")), 8300)
        for fake in (fake_env_secret, fake_bearer, fake_sk):
            self.assertNotIn(fake, summary)
            self.assertNotIn(
                fake, json.dumps(snapshot, ensure_ascii=False))
            self.assertNotIn(
                fake, (self.state / "orchestration.json").read_text(
                    encoding="utf-8"))
        status, transcript = self._request(
            base, "/orchestration/runs/%s/transcript" % run_id)
        self.assertEqual(status, 200, transcript)
        transcript_json = json.dumps(
            transcript, ensure_ascii=False)
        for fake in (fake_env_secret, fake_bearer, fake_sk):
            self.assertNotIn(fake, transcript_json)
        self.assertEqual(len(self._cli_calls(calls_path)), 1)

    def test_verify_timeout_kills_process_group_and_retries(self):
        _, base = self._start_bridge(extra_env={
            "AO_GOAL_VERIFY_TIMEOUT": "1",
        })
        script, calls_path = self._write_coordinator(
            "goal-timeout",
            "if turn == 1:\n"
            "    (ROOT / 'timeout.started').write_text('1')\n"
            "    wait_for(ROOT / 'timeout.release')\n"
            "print('TIMEOUT_TURN_%d' % turn, flush=True)\n",
        )
        run_id = self._create_coordinator_run(
            base, script, "goal verify timeout")
        wait_until(
            lambda: (self.root / "timeout.started").exists(),
            timeout=15.0, message="timeout turn started")
        self._set_goal(base, run_id, {
            "criteria": "verify timeout is retried",
            "verifyCommand": (
                "if [ -f goal-timeout-seen ]; then exit 0; else "
                "touch goal-timeout-seen; sleep 30 & child=$!; "
                "echo \"$$ $child\" > goal-timeout-pids; "
                "wait \"$child\"; fi"
            ),
            "maxIterations": 1,
        })
        (self.root / "timeout.release").write_text(
            "go", encoding="utf-8")
        snapshot = self._wait_snapshot(
            base, run_id,
            lambda snap: (
                snap if snap["run"]["goal"]["status"] == "met" and
                snap["run"]["coordinatorTurns"] == 2 and
                snap["run"]["coordinatorStatus"] == "idle" else None),
            timeout=30.0,
            message="timeout retry completed",
        )
        goal = snapshot["run"]["goal"]
        self.assertEqual(goal["iterations"], 1)
        self.assertEqual(len(goal["history"]), 2)
        timed_out = goal["history"][0]
        passed = goal["history"][1]
        self.assertFalse(timed_out["met"])
        self.assertIsNone(timed_out["exitCode"])
        self.assertIn("超时", timed_out["summary"])
        self.assertTrue(passed["met"])
        self.assertEqual(passed["exitCode"], 0)
        self.assertEqual(len(self._cli_calls(calls_path)), 2)
        pid_file = self.repo / "goal-timeout-pids"
        self.assertTrue(pid_file.exists())
        group_pid, child_pid = [
            int(part) for part in pid_file.read_text(
                encoding="utf-8").split()]
        wait_until(
            lambda: not host._group_alive(group_pid),
            timeout=5.0,
            message="goal verify process group termination",
        )
        self.assertFalse(host._pid_alive(child_pid))


if __name__ == "__main__":
    unittest.main()
