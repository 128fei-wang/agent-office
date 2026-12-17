#!/usr/bin/env python3
"""Real-bridge tests for bounded transcript caching and invalidation."""
from __future__ import annotations

import concurrent.futures
import hashlib
import json
import os
import secrets
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import agentdb
import code_workspace
import orchestration


BRIDGE = ROOT / "bridge.py"
OPENER = build_opener(ProxyHandler({}))


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=30.0, interval=0.1, message="condition"):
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


class TranscriptCacheTest(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory(
            prefix="ao-transcript-cache-")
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
        self.procs = []
        self.children = []
        self.code_runs = []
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
        for proc in list(self.children):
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
                            RuntimeError("child process did not exit"))
        self._temp.cleanup()
        if cleanup_errors:
            raise cleanup_errors[0]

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
        opener = build_opener(ProxyHandler({}))
        try:
            with opener.open(request, timeout=timeout) as response:
                return (
                    response.status,
                    response.read(),
                    {key.lower(): value
                     for key, value in response.headers.items()},
                )
        except urllib.error.HTTPError as exc:
            return (
                exc.code,
                exc.read(),
                {key.lower(): value
                 for key, value in (exc.headers or {}).items()},
            )

    def _request_json(self, path, method="GET", body=None, expected=200):
        status, raw, _headers = self._request_raw(
            path, method=method, body=body)
        self.assertEqual(status, expected, "%s %s" % (method, path))
        return json.loads(raw.decode("utf-8"))

    def _get_transcript(self, run_id, query=""):
        started = time.perf_counter()
        status, raw, headers = self._request_raw(
            "/orchestration/runs/%s/transcript%s" % (run_id, query))
        elapsed = time.perf_counter() - started
        self.assertEqual(status, 200, "GET transcript%s" % query)
        cache = headers.get("x-agent-office-transcript-cache", "").lower()
        return raw, json.loads(raw.decode("utf-8")), cache, elapsed

    def _seed_db_worker(self, output):
        db_path = agentdb.default_db_path(self.state)
        conn = agentdb.connect(db_path)
        try:
            agentdb.init_schema(conn)
            runner_run_id = "runner-" + secrets.token_hex(6)
            runner_task_id = "runner-task-" + secrets.token_hex(6)
            now = agentdb.now_iso()
            conn.execute(
                "INSERT OR IGNORE INTO tasks "
                "(id, mission_id, status, no_tests, data) VALUES (?,?,?,?,?)",
                (runner_task_id, None, "in_progress", 0, "{}"))
            conn.execute(
                "INSERT INTO runs "
                "(id, task_id, mission_id, status, worktree_path, "
                "started_at, ended_at, session_pgid) "
                "VALUES (?,?,?,?,?,?,?,?)",
                (runner_run_id, runner_task_id, None, "done",
                 str(self.root), now, now, 0))
            agentdb.add_run_evidence(
                conn, runner_run_id, "agent_output", output)
            conn.commit()
            return runner_run_id, runner_task_id, now, now
        finally:
            conn.close()

    def _update_db_output(self, runner_run_id, output):
        db_path = agentdb.default_db_path(self.state)
        conn = sqlite3.connect(str(db_path), timeout=5)
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            digest = hashlib.sha256(output.encode("utf-8")).hexdigest()
            conn.execute(
                "UPDATE run_evidence SET content=?, content_hash=? "
                "WHERE run_id=? AND kind='agent_output'",
                (output, digest, runner_run_id))
            conn.commit()
        finally:
            conn.close()

    def _create_run(self, objective, workers=(), messages=()):
        store = orchestration.OrchestrationStore(
            self.state / "orchestration.json")
        run = store.create_run({
            "objective": objective,
            "workspaceId": "ws-test",
            "coordinatorCmd": "fake coordinator",
            "agentName": "fixture-worker",
            "concurrency": 4,
        })
        run_id = run["id"]
        raw_run = next(
            row for row in store.data["runs"] if row["id"] == run_id)
        now = agentdb.now_iso()
        task_ids = []
        dispatch_ids = []
        worker_rows = []
        for index, spec in enumerate(workers):
            name = spec.get("name") or ("worker-%d" % index)
            task = store.add_task(run_id, {
                "title": name,
                "spec": "transcript cache fixture",
            })
            dispatch = store.create_dispatch(task["id"], {
                "agentName": name,
                "agentCmd": "true",
            })
            raw_dispatch = next(
                row for row in store.data["dispatches"]
                if row["id"] == dispatch["id"])
            code_run_id = "code-" + secrets.token_hex(6)
            worktree = self.root / "worktrees" / code_run_id
            worktree.mkdir(parents=True)
            log_path = ""
            runner_run_id = ""
            runner_task_id = ""
            # Mirror the DB row timestamps so process_liveness reconciliation
            # does not rewrite workspace state during the first transcript
            # read (which would legitimately invalidate that cache fill).
            db_started_at = ""
            db_ended_at = ""
            if "db_output" in spec:
                runner_run_id, runner_task_id, db_started_at, db_ended_at = (
                    self._seed_db_worker(spec.get("db_output") or ""))
            else:
                log_file = self.root / (code_run_id + ".log")
                log_file.write_text(
                    spec.get("log_text") or "INITIAL_WORKER_LOG\n",
                    encoding="utf-8")
                log_path = str(log_file)
            branch = "ao/cache-%d-%s" % (index, code_run_id[-6:])
            code_status = spec.get("code_status") or "done"
            self.code_runs.append({
                "id": code_run_id,
                "workspaceId": "ws-test",
                "worktree": str(worktree),
                "branch": branch,
                "status": code_status,
                "runnerRunId": runner_run_id,
                "runnerTaskId": runner_task_id,
                "exitCode": None,
                "diffHash": None,
                "testOutputHash": None,
                "reviewReason": "",
                "failReason": "",
                "headCommit": "",
                "mergedAt": "",
                "committedAt": now if code_status == "done" else "",
                "mergeCommit": "",
                "agentLog": log_path,
                "logTail": "",
                "createdAt": now,
                "startedAt": db_started_at or now,
                "endedAt": db_ended_at or now,
                "updatedAt": now,
                "pid": int(spec.get("pid") or 0),
                "pidStart": spec.get("pidStart") or "",
                "pidPgid": int(spec.get("pidPgid") or 0),
                "keepOpen": False,
            })
            raw_dispatch.update({
                "status": spec.get("status") or "completed",
                "codeRunId": code_run_id,
                "worktree": str(worktree),
                "branch": branch,
                "diff": spec.get("diff") or "",
                "tests": spec.get("tests") or "OK (1 test)",
                "summary": spec.get("summary") or "fixture complete",
                "updatedAt": now,
            })
            task_ids.append(task["id"])
            dispatch_ids.append(dispatch["id"])
            worker_rows.append({
                "dispatch_id": dispatch["id"],
                "task_id": task["id"],
                "code_run_id": code_run_id,
                "token": raw_dispatch.get("token") or "",
                "log_path": log_path,
                "runner_run_id": runner_run_id,
            })
        for message in messages:
            store.add_message(run_id, message)
        store._save()
        return {
            "run_id": run_id,
            "run_token": raw_run.get("coordinatorToken") or "",
            "task_ids": task_ids,
            "dispatch_ids": dispatch_ids,
            "workers": worker_rows,
        }

    def _write_coordinator_log(self, run_id, text):
        coord_dir = self.state / "orchestration-coordinator"
        coord_dir.mkdir(parents=True, exist_ok=True)
        log_path = coord_dir / (run_id + ".log")
        log_path.write_text(text, encoding="utf-8")
        return log_path

    def _write_code_workspaces(self):
        path = self.state / "code-workspaces.json"
        path.write_text(json.dumps({
            "version": 1,
            "workspaces": [{
                "id": "ws-test",
                "path": str(self.root),
                "name": "transcript cache fixture",
            }],
            "runs": self.code_runs,
            "setupRuns": {},
        }, ensure_ascii=False, indent=2), encoding="utf-8")

    def _start_fixture_bridge(self):
        self._write_code_workspaces()
        return self._start_bridge()

    def _worker(self, payload, dispatch_id):
        return next(
            row for row in payload.get("workers") or []
            if row.get("id") == dispatch_id)

    def test_cache_hit_and_source_invalidations(self):
        fixture = self._create_run(
            "cache invalidation fixture",
            workers=[
                {
                    "name": "log-worker",
                    "log_text": "INITIAL_WORKER_LOG_MARKER\nWORKER_LEGAL\n",
                    "diff": "diff --git a/a.txt b/a.txt\n+alpha\n",
                },
                {
                    "name": "db-worker",
                    "db_output": "INITIAL_DB_OUTPUT_MARKER\n",
                    "diff": "diff --git a/b.txt b/b.txt\n+beta\n",
                },
            ])
        run_id = fixture["run_id"]
        coord_log = self._write_coordinator_log(
            run_id, "INITIAL_COORDINATOR_MARKER\n")
        self._start_fixture_bridge()

        raw1, payload1, cache1, _ = self._get_transcript(run_id, "?light=1")
        self.assertEqual(cache1, "miss")
        raw2, payload2, cache2, _ = self._get_transcript(run_id, "?light=1")
        self.assertEqual(cache2, "hit")
        self.assertEqual(raw2, raw1)
        self.assertEqual(payload2, payload1)

        self._request_json(
            "/orchestration/runs/%s/messages" % run_id, "POST", {
                "type": "system",
                "subject": "CACHE_FRESH_SUBJECT",
                "body": "CACHE_FRESH_BODY",
            }, expected=201)
        raw3, payload3, cache3, _ = self._get_transcript(run_id, "?light=1")
        self.assertEqual(cache3, "miss")
        self.assertNotEqual(raw3, raw1)
        self.assertTrue(any(
            row.get("subject") == "CACHE_FRESH_SUBJECT"
            for row in payload3.get("messages") or []))
        _raw4, payload4, cache4, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache4, "hit")
        self.assertEqual(payload4, payload3)

        with coord_log.open("a", encoding="utf-8") as handle:
            handle.write("COORDINATOR_APPEND_MARKER\n")
        _raw5, payload5, cache5, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache5, "miss")
        self.assertIn(
            "COORDINATOR_APPEND_MARKER",
            payload5.get("coordinatorLog") or "")
        _raw6, payload6, cache6, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache6, "hit")
        self.assertEqual(payload6, payload5)

        log_worker = fixture["workers"][0]
        with Path(log_worker["log_path"]).open("a", encoding="utf-8") as handle:
            handle.write("WORKER_APPEND_MARKER\n")
        _raw7, payload7, cache7, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache7, "miss")
        self.assertIn(
            "WORKER_APPEND_MARKER",
            self._worker(payload7, log_worker["dispatch_id"]).get("log") or "")
        _raw8, payload8, cache8, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache8, "hit")
        self.assertEqual(payload8, payload7)

        db_worker = fixture["workers"][1]
        self._update_db_output(
            db_worker["runner_run_id"], "UPDATED_DB_OUTPUT_MARKER\n")
        _raw9, payload9, cache9, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache9, "miss")
        self.assertIn(
            "UPDATED_DB_OUTPUT_MARKER",
            self._worker(payload9, db_worker["dispatch_id"]).get("log") or "")
        _raw10, payload10, cache10, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache10, "hit")
        self.assertEqual(payload10, payload9)

        gate = self._request_json(
            "/orchestration/tasks/%s/gates" % fixture["task_ids"][0],
            "POST", {
                "kind": "question",
                "question": "CACHE_GATE_QUESTION",
            }, expected=201)["gate"]
        _raw11, payload11, cache11, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache11, "miss")
        self.assertIn(
            gate["id"],
            {row.get("id") for row in payload11.get("gates") or []})
        self.assertTrue(
            self._worker(payload11, log_worker["dispatch_id"])
            .get("observation", {}).get("waitingOnHuman"))
        _raw12, payload12, cache12, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache12, "hit")
        self.assertEqual(payload12, payload11)

    def test_cache_separates_light_default_and_runs(self):
        run_a = self._create_run(
            "cache run a",
            workers=[{
                "name": "worker-a",
                "log_text": "RUN_A_WORKER_LOG\n",
                "diff": "diff --git a/a.txt b/a.txt\n+alpha\n",
            }],
            messages=[{
                "type": "system",
                "subject": "RUN_A_MARKER",
                "body": "RUN_A_BODY",
            }])
        run_b = self._create_run(
            "cache run b",
            workers=[{
                "name": "worker-b",
                "log_text": "RUN_B_WORKER_LOG\n",
                "diff": "diff --git a/b.txt b/b.txt\n+beta\n",
            }],
            messages=[{
                "type": "system",
                "subject": "RUN_B_MARKER",
                "body": "RUN_B_BODY",
            }])
        self._start_fixture_bridge()

        raw_a_default, payload_a_default, cache, _ = self._get_transcript(
            run_a["run_id"])
        self.assertEqual(cache, "miss")
        self.assertIn(
            "+alpha",
            payload_a_default["workers"][0].get("diff") or "")

        raw_a_light, payload_a_light, cache, _ = self._get_transcript(
            run_a["run_id"], "?light=1")
        self.assertEqual(cache, "miss")
        self.assertEqual(
            payload_a_light["workers"][0].get("diff"), "")
        self.assertEqual(
            payload_a_light["workers"][0].get("diffStat"),
            payload_a_default["workers"][0].get("diffStat"))

        raw_a_default_hit, payload_a_default_hit, cache, _ = (
            self._get_transcript(run_a["run_id"]))
        self.assertEqual(cache, "hit")
        self.assertEqual(raw_a_default_hit, raw_a_default)
        self.assertEqual(payload_a_default_hit, payload_a_default)

        raw_a_light_hit, payload_a_light_hit, cache, _ = (
            self._get_transcript(run_a["run_id"], "?light=1"))
        self.assertEqual(cache, "hit")
        self.assertEqual(raw_a_light_hit, raw_a_light)
        self.assertEqual(payload_a_light_hit, payload_a_light)

        _raw, payload, cache, _ = self._get_transcript(
            run_a["run_id"], "?light=0")
        self.assertEqual(cache, "hit")
        self.assertIn("+alpha", payload["workers"][0].get("diff") or "")

        _raw, payload, cache, _ = self._get_transcript(
            run_a["run_id"], "?diff=0")
        self.assertEqual(cache, "hit")
        self.assertEqual(payload["workers"][0].get("diff"), "")

        raw_b_light, payload_b_light, cache, _ = self._get_transcript(
            run_b["run_id"], "?light=1")
        self.assertEqual(cache, "miss")
        self.assertEqual(payload_b_light["run"]["id"], run_b["run_id"])
        self.assertIn(
            "RUN_B_WORKER_LOG",
            payload_b_light["workers"][0].get("log") or "")
        self.assertNotIn(
            "RUN_A_MARKER", json.dumps(payload_b_light, ensure_ascii=False))

        raw_b_default, payload_b_default, cache, _ = self._get_transcript(
            run_b["run_id"])
        self.assertEqual(cache, "miss")
        self.assertIn("+beta", payload_b_default["workers"][0].get("diff") or "")
        self.assertNotEqual(raw_b_light, raw_a_light)

        self._raw, payload, cache, _ = self._get_transcript(run_b["run_id"])
        self.assertEqual(cache, "hit")
        self.assertEqual(payload, payload_b_default)
        self._raw, payload, cache, _ = self._get_transcript(run_a["run_id"])
        self.assertEqual(cache, "hit")
        self.assertEqual(payload, payload_a_default)

    def test_redaction_cache_hit_and_secret_change_invalidation(self):
        fixture = self._create_run(
            "redaction cache fixture",
            workers=[{
                "name": "redaction-worker",
                "log_text": "placeholder\n",
                "diff": "diff --git a/redact.txt b/redact.txt\n+legal diff\n",
            }])
        run_id = fixture["run_id"]
        worker = fixture["workers"][0]
        run_token = fixture["run_token"]
        dispatch_token = worker["token"]
        self.assertTrue(run_token)
        self.assertTrue(dispatch_token)
        credential = "ao_pair_" + "A" * 24
        bearer_secret = "B" * 24
        bearer = "Bearer " + bearer_secret
        rotating_secret = "w30-rotating-secret-value-1234567890"
        Path(worker["log_path"]).write_text(
            "WORKER token=%s coordinator=%s %s %s rotating=%s\n"
            "LEGAL_WORKER_CONTENT\n" % (
                dispatch_token, run_token, credential, bearer, rotating_secret),
            encoding="utf-8")
        store = orchestration.OrchestrationStore(
            self.state / "orchestration.json")
        store.add_message(run_id, {
            "type": "system",
            "subject": "redaction check",
            "body": (
                "run=%s dispatch=%s %s %s rotating=%s "
                "LEGAL_MESSAGE_CONTENT" % (
                    run_token, dispatch_token, credential, bearer,
                    rotating_secret)),
        })
        self._write_coordinator_log(
            run_id,
            "COORD token=%s %s %s rotating=%s\nLEGAL_COORDINATOR_CONTENT\n" % (
                run_token, credential, bearer, rotating_secret))
        self._start_fixture_bridge()

        forbidden = (run_token, dispatch_token, credential, bearer_secret)
        default_raw, default_payload, cache, _ = self._get_transcript(run_id)
        self.assertEqual(cache, "miss")
        light_raw, light_payload, cache, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache, "miss")
        for raw, payload in (
                (default_raw, default_payload), (light_raw, light_payload)):
            text = raw.decode("utf-8")
            for secret in forbidden:
                self.assertNotIn(secret, text)
            self.assertIn("[redacted]", text)
            self.assertIn("LEGAL_MESSAGE_CONTENT", text)
            self.assertIn("LEGAL_WORKER_CONTENT", text)
            self.assertIn("LEGAL_COORDINATOR_CONTENT", text)
            self.assertEqual(len(payload["workers"]), 1)

        for query, expected_raw in (("", default_raw),
                                    ("?light=1", light_raw)):
            raw, _payload, cache, _ = self._get_transcript(run_id, query)
            self.assertEqual(cache, "hit")
            self.assertEqual(raw, expected_raw)
            text = raw.decode("utf-8")
            for secret in forbidden:
                self.assertNotIn(secret, text)
            self.assertIn("[redacted]", text)

        self._request_json(
            "/hosts", "POST", {
                "hostId": "host-cache-secret",
                "name": "Cache Secret Fixture",
                "environment": "cache-secret-env",
                "transport": "lan",
                "endpoint": "http://127.0.0.1:9999",
                "sessionToken": rotating_secret,
                "scope": "read",
            }, expected=201)
        for query in ("", "?light=1"):
            raw, payload, cache, _ = self._get_transcript(run_id, query)
            self.assertEqual(cache, "miss")
            text = raw.decode("utf-8")
            self.assertNotIn(rotating_secret, text)
            self.assertIn("[redacted]", text)
            self.assertEqual(len(payload["workers"]), 1)
            _raw_hit, hit_payload, hit_cache, _ = self._get_transcript(
                run_id, query)
            self.assertEqual(hit_cache, "hit")
            self.assertEqual(hit_payload, payload)

    def test_live_process_exit_invalidates_cached_liveness(self):
        child = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(60)"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.children.append(child)
        try:
            pid_group = os.getpgid(child.pid)
        except OSError:
            pid_group = 0
        pid_start = code_workspace.process_start_identity(child.pid)
        fixture = self._create_run(
            "liveness cache fixture",
            workers=[{
                "name": "live-worker",
                "status": "working",
                "code_status": "running",
                "pid": child.pid,
                "pidStart": pid_start,
                "pidPgid": pid_group,
                "log_text": "LIVE_WORKER_LOG\n",
            }])
        self._start_fixture_bridge()
        run_id = fixture["run_id"]

        _raw1, payload1, cache1, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache1, "miss")
        live1 = payload1["workers"][0]["liveness"]
        self.assertEqual(live1.get("pid"), child.pid)
        self.assertIn(live1.get("state"), ("live", "unverifiable"))
        self.assertTrue(live1.get("pidAlive"))

        _raw2, payload2, cache2, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache2, "hit")
        self.assertEqual(payload2, payload1)

        child.terminate()
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=5)

        _raw3, payload3, cache3, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache3, "miss")
        live3 = payload3["workers"][0]["liveness"]
        self.assertEqual(live3.get("state"), "exited")
        self.assertFalse(live3.get("pidAlive"))

        _raw4, payload4, cache4, _ = self._get_transcript(
            run_id, "?light=1")
        self.assertEqual(cache4, "hit")
        self.assertEqual(payload4, payload3)

    def test_concurrent_transcript_requests_are_consistent(self):
        fixture = self._create_run(
            "concurrent cache fixture",
            workers=[{
                "name": "worker-%d" % index,
                "log_text": "CONCURRENT_WORKER_%d_LOG\n" % index,
                "diff": "diff --git a/f%d b/f%d\n+line-%d\n" % (
                    index, index, index),
            } for index in range(6)],
            messages=[{
                "type": "system",
                "subject": "CONCURRENT_MESSAGE",
                "body": "shared fixture",
            }])
        self._start_fixture_bridge()
        run_id = fixture["run_id"]
        barrier = threading.Barrier(4)
        queries = ("", "?light=1", "", "?light=1")

        def fetch(query):
            barrier.wait(timeout=10)
            return self._get_transcript(run_id, query)

        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(fetch, queries))

        default_payloads = [
            results[index][1] for index in (0, 2)]
        light_payloads = [
            results[index][1] for index in (1, 3)]
        self.assertEqual(default_payloads[0], default_payloads[1])
        self.assertEqual(light_payloads[0], light_payloads[1])
        for _raw, payload, cache, _elapsed in results:
            self.assertIn(cache, ("hit", "miss"))
            self.assertEqual(len(payload["workers"]), 6)
        self.assertIn(
            "+line-0", default_payloads[0]["workers"][0].get("diff") or "")
        self.assertEqual(
            light_payloads[0]["workers"][0].get("diff"), "")

        _raw, _payload, cache, _ = self._get_transcript(run_id, "?light=1")
        self.assertEqual(cache, "hit")
        _raw, _payload, cache, _ = self._get_transcript(run_id)
        self.assertEqual(cache, "hit")


if __name__ == "__main__":
    unittest.main()
