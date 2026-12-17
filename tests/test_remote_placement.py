#!/usr/bin/env python3
"""Placement validation, relay propagation and failure-semantics tests."""
import json
import shutil
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

try:
    from . import _bootstrap  # noqa: F401
except ImportError:  # direct test execution
    import _bootstrap  # noqa: F401

import bridge
import orchestration
import remote_hosts


class FakeClock:
    def __init__(self):
        self.value = 1_800_000_000.0

    def __call__(self):
        return self.value


class FakeCodeWorkspaces:
    def __init__(self, path="/local/repo"):
        self.path = path

    def get_workspace(self, workspace_id):
        return {
            "id": workspace_id,
            "name": "Remote Test Repo",
            "path": self.path,
            "projectMode": "git",
        }


class RemotePlacementTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-placement-test-"))
        self.clock = FakeClock()
        self.original_hosts = bridge.HOSTS
        self.original_orchestration = bridge.ORCHESTRATION
        self.original_workspaces = bridge.CODE_WORKSPACES
        self.hosts = remote_hosts.HostStore(
            self.tmp / "remote-hosts.json", now=self.clock)
        for host_id, env, name in (
                ("host-a", "env-a", "Build A"),
                ("host-b", "env-b", "Build B")):
            self.hosts.register_host({
                "hostId": host_id,
                "name": name,
                "environment": env,
                "transport": "lan",
                "endpoint": "http://127.0.0.1:8787",
                "sessionToken": "ao_sess_%s_1234567890" % host_id.replace("-", ""),
                "scope": "supervised",
            })
        self.orch = orchestration.OrchestrationStore(
            self.tmp / "orchestration.json")
        self.workspaces = FakeCodeWorkspaces()
        bridge.HOSTS = self.hosts
        bridge.ORCHESTRATION = self.orch
        bridge.CODE_WORKSPACES = self.workspaces

    def tearDown(self):
        bridge.HOSTS = self.original_hosts
        bridge.ORCHESTRATION = self.original_orchestration
        bridge.CODE_WORKSPACES = self.original_workspaces
        shutil.rmtree(self.tmp, ignore_errors=True)

    @staticmethod
    def _offline_probe(hosts, identifier, required_scope="read", probe=False):
        return remote_hosts.HostStore.resolve_host(
            hosts, identifier, required_scope=required_scope, probe=False)

    def make_run(self, workspace_id="ws-1", **extra):
        body = {
            "objective": "Remote placement test",
            "workspaceId": workspace_id,
            "workerCmd": "printf worker",
            "concurrency": 2,
            "hostId": "host-b",
            "environment": "env-b",
            "transport": "lan",
        }
        body.update(extra)
        return self.orch.create_run(body)

    def test_host_and_environment_selectors_validate_without_fallback(self):
        run = self.make_run(hostId="host-b", environment="env-b")
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            bridge._prepare_host_placement({
                "hostId": "host-a",
                "environment": "env-b",
            }, run=run)
        self.assertEqual(raised.exception.code, "conflicting_host_placement")

        with mock.patch.object(
                self.hosts, "resolve_host",
                side_effect=lambda identifier, required_scope="read", probe=False:
                self._offline_probe(
                    self.hosts, identifier, required_scope, probe)):
            body = {"on": "missing-host"}
            with self.assertRaises(orchestration.OrchestrationError) as raised:
                bridge._prepare_host_placement(body, run=run)
        self.assertEqual(raised.exception.code, "host_not_found")
        self.assertEqual(
            raised.exception.details.get("failedStage"), "host_placement")

    def test_cached_offline_host_can_recover_on_explicit_retry(self):
        self.hosts.update_host("host-a", {"offline": True})
        probes = []

        def resolve_with_probe(identifier, required_scope="read", probe=False):
            probes.append(bool(probe))
            if probe:
                self.hosts.update_host("host-a", {"offline": False})
            return self._offline_probe(
                self.hosts, identifier, required_scope, probe=False)

        with mock.patch.object(
                self.hosts, "resolve_host", side_effect=resolve_with_probe):
            body = {"hostId": "host-a", "environment": "env-a"}
            connection = bridge._prepare_host_placement(body)
        self.assertEqual(connection["id"], "host-a")
        self.assertEqual(body["hostId"], "host-a")
        self.assertEqual(body["environment"], "env-a")
        self.assertTrue(probes and probes[-1])

    def test_task_host_override_is_persisted_and_inherited_by_dispatch(self):
        run = self.make_run(hostId="host-b", environment="env-b")
        task = self.orch.add_task(run["id"], {"title": "Task"})
        with mock.patch.object(
                self.hosts, "resolve_host",
                side_effect=lambda identifier, required_scope="read", probe=False:
                self._offline_probe(
                    self.hosts, identifier, required_scope, probe)):
            body = {"hostId": "host-a"}
            bridge._prepare_host_placement(
                body, run=run, task=self.orch._task(task["id"]))
            task = bridge._persist_task_placement(task["id"], body)
            self.assertIsNotNone(task)
            self.assertEqual(task["hostId"], "host-a")
            self.assertEqual(task["environment"], "env-a")
            self.assertEqual(task["transport"], "lan")

            dispatch_body = {}
            connection = bridge._prepare_host_placement(
                dispatch_body, run=run,
                task=self.orch._task(task["id"]))
            self.assertEqual(connection["id"], "host-a")
            dispatch = self.orch.create_dispatch(task["id"], dispatch_body)
            self.assertEqual(dispatch["hostId"], "host-a")
            self.assertEqual(dispatch["environment"], "env-a")

            override_body = {"on": "env-b"}
            connection = bridge._prepare_host_placement(
                override_body, run=run,
                task=self.orch._task(task["id"]))
            self.assertEqual(connection["id"], "host-b")

    def test_run_host_placement_is_inherited_by_new_task_dispatch(self):
        run = self.make_run(hostId="host-a", environment="env-a")
        task = self.orch.add_task(run["id"], {"title": "Run default host"})
        with mock.patch.object(
                self.hosts, "resolve_host",
                side_effect=lambda identifier, required_scope="read", probe=False:
                self._offline_probe(
                    self.hosts, identifier, required_scope, probe)):
            body = {}
            connection = bridge._prepare_host_placement(
                body, run=run, task=self.orch._task(task["id"]))
            dispatch = self.orch.create_dispatch(task["id"], body)
        self.assertEqual(connection["id"], "host-a")
        self.assertEqual(dispatch["hostId"], "host-a")
        self.assertEqual(dispatch["environment"], "env-a")
        self.assertEqual(dispatch["transport"], "lan")

    def test_remote_relay_payload_carries_setup_readiness_and_maps_errors(self):
        setup = self.hosts.set_project_setup("ws-1", {
            "host": "env-a",
            "command": "npm ci",
            "mode": "run",
            "path": "/srv/remote-a",
        })
        self.assertEqual(setup["hostId"], "host-a")
        run = self.make_run(
            hostId="host-a", environment="env-a")
        task = self.orch.add_task(run["id"], {"title": "Build"})
        dispatch = self.orch.create_dispatch(task["id"], {
            "hostId": "host-a",
            "environment": "env-a",
            "transport": "lan",
            "readinessCommand":
                "curl -fsS http://127.0.0.1:3000/health",
            "readinessTimeout": 12,
        })
        captured = {}

        def fake_request(host_id, method, path, payload=None,
                         required_scope="read"):
            captured.update({
                "hostId": host_id,
                "method": method,
                "path": path,
                "payload": dict(payload or {}),
                "requiredScope": required_scope,
            })
            return {
                "ok": True,
                "jobId": "remote-job-1",
                "runId": "remote-run-1",
                "taskId": "remote-task-1",
            }

        with mock.patch.object(
                self.hosts, "resolve_host",
                side_effect=lambda identifier, required_scope="read", probe=False:
                self._offline_probe(
                    self.hosts, identifier, required_scope, probe)), \
                mock.patch.object(
                    self.hosts, "host_request", side_effect=fake_request):
            dispatch = bridge._configure_dispatch_placement(dispatch, run)
            result = bridge._start_remote_orchestration_worker(
                dispatch, run, task)

        self.assertEqual(result["remoteJobId"], "remote-job-1")
        self.assertEqual(captured["hostId"], "host-a")
        self.assertEqual(captured["path"], "/remote/relay/start")
        relay_payload = captured["payload"]
        self.assertEqual(relay_payload["projectPath"], "/srv/remote-a")
        self.assertEqual(relay_payload["setupCommand"], "npm ci")
        self.assertEqual(relay_payload["setupMode"], "run")
        self.assertEqual(
            relay_payload["readinessCommand"],
            "curl -fsS http://127.0.0.1:3000/health")
        self.assertEqual(relay_payload["readinessTimeout"], 12)
        attached = self.orch._dispatch(dispatch["id"])
        self.assertEqual(attached["remoteJobId"], "remote-job-1")
        self.assertEqual(attached["remoteHostId"], "host-a")

        failed_dispatch = self.orch.create_dispatch(
            self.orch.add_task(run["id"], {"title": "Bad project"})["id"], {
                "hostId": "host-a",
                "environment": "env-a",
                "transport": "lan",
            })
        remote_error = remote_hosts.RemoteHostError(
            "remote project is unavailable: /bad",
            "remote_project_invalid", 400, stage="remote_project",
            retryable=False, automatic_retry=False,
            details={
                "remoteFailure": {
                    "details": {
                        "setupStatus": "failed",
                        "setupExitCode": 7,
                    }
                }
            })
        with mock.patch.object(
                self.hosts, "resolve_host",
                side_effect=lambda identifier, required_scope="read", probe=False:
                self._offline_probe(
                    self.hosts, identifier, required_scope, probe)), \
                mock.patch.object(
                    self.hosts, "host_request", side_effect=remote_error):
            with self.assertRaises(orchestration.OrchestrationError) as raised:
                bridge._start_remote_orchestration_worker(
                    failed_dispatch, run,
                    self.orch._task(failed_dispatch["taskId"]))
        error = raised.exception
        self.assertEqual(error.code, "remote_project_invalid")
        self.assertEqual(error.stage, "remote_project")
        self.assertFalse(error.retryable)
        self.assertFalse(error.automatic_retry)
        self.assertEqual(error.details.get("environment"), "env-a")
        self.assertEqual(error.details.get("setupStatus"), "failed")
        setup_after = self.hosts.project_setup("ws-1", "host-a")
        self.assertEqual(setup_after["lastRun"]["status"], "failed")

    def test_remote_poll_failure_is_manual_only_and_never_retries(self):
        run = self.make_run(hostId="host-a", environment="env-a")
        task = self.orch.add_task(run["id"], {"title": "Fail remote"})
        dispatch = self.orch.create_dispatch(task["id"], {
            "hostId": "host-a",
            "environment": "env-a",
            "transport": "lan",
        })
        self.orch.attach_remote_run(dispatch["id"], {
            "remoteHostId": "host-a",
            "remoteJobId": "remote-job-fail",
            "remoteRunId": "remote-run-fail",
            "status": "running",
        })
        with mock.patch.object(
                self.hosts, "host_request",
                side_effect=remote_hosts.RemoteHostError(
                    "remote host is unreachable",
                    "remote_host_unreachable", 503,
                    stage="remote_transport", retryable=True)):
            self.assertTrue(bridge._poll_remote_dispatch(dispatch))

        failed = self.orch._dispatch(dispatch["id"])
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["failedStage"], "remote_transport")
        self.assertEqual(failed["startFailures"], 0)
        self.assertFalse(failed["errorDetails"]["automaticRetry"])
        self.assertEqual(failed["errorDetails"]["retryPolicy"], "manual_only")
        rows = [
            row for row in self.orch._all_dispatches()
            if row.get("taskId") == task["id"]]
        self.assertEqual(len(rows), 1)


class _RedirectHandler(BaseHTTPRequestHandler):
    target_url = ""
    seen = []

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        self.seen.append({
            "path": self.path,
            "authorization": self.headers.get("Authorization"),
        })
        self.send_response(302)
        self.send_header("Location", self.target_url)
        self.end_headers()


class _TargetHandler(BaseHTTPRequestHandler):
    hits = []

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        self.hits.append({
            "path": self.path,
            "authorization": self.headers.get("Authorization"),
        })
        body = json.dumps({"ok": True}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class RemoteTransportBoundaryTest(unittest.TestCase):
    def test_http_transport_does_not_follow_redirect_or_forward_token(self):
        target = ThreadingHTTPServer(("127.0.0.1", 0), _TargetHandler)
        target_thread = threading.Thread(
            target=target.serve_forever, daemon=True)
        target_thread.start()
        _TargetHandler.hits = []

        redirect_url = "http://127.0.0.1:%d/landing" % (
            target.server_address[1])
        handler = type(
            "RedirectHandler", (_RedirectHandler,),
            {"target_url": redirect_url, "seen": []})
        redirect = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        redirect_thread = threading.Thread(
            target=redirect.serve_forever, daemon=True)
        redirect_thread.start()
        self.addCleanup(redirect.server_close)
        self.addCleanup(redirect.shutdown)
        self.addCleanup(target.server_close)
        self.addCleanup(target.shutdown)

        token = "ao_sess_redirect_secret_1234567890"
        transport = remote_hosts.HostTransport({
            "id": "host-redirect",
            "transport": "lan",
            "endpoint": "http://127.0.0.1:%d" % redirect.server_address[1],
        })
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            transport.request("GET", "/remote/host", token=token)
        self.assertEqual(raised.exception.code, "remote_http_error")
        self.assertEqual(raised.exception.status, 302)
        self.assertNotIn(token, str(raised.exception))
        self.assertNotIn(token, json.dumps(raised.exception.details))
        self.assertEqual(_TargetHandler.hits, [])
        self.assertEqual(len(handler.seen), 1)
        self.assertEqual(handler.seen[0]["authorization"], "Bearer " + token)


if __name__ == "__main__":
    unittest.main()
