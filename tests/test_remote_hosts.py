#!/usr/bin/env python3
"""Unit tests for remote host pairing, scopes and transport adapters."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import remote_hosts

ROOT = Path(__file__).resolve().parent.parent


class FakeClock:
    def __init__(self, value=1_800_000_000.0):
        self.value = value

    def __call__(self):
        return self.value

    def advance(self, seconds):
        self.value += seconds
        return self.value


class RemoteHostStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-remote-test-"))
        self.clock = FakeClock()
        self.store = remote_hosts.HostStore(
            self.tmp / "remote-hosts.json", now=self.clock)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def enable(self):
        return self.store.configure_server({
            "enabled": True,
            "name": "Loopback Host",
            "environment": "ci-loopback",
            "transport": "lan",
            "endpoint": "http://127.0.0.1:8787",
        })

    def pair_device(self, scope="supervised"):
        code = self.store.issue_pairing_code({
            "allowedScopes": ["read", "supervised", "full"],
            "expiresIn": 120,
        }, default_endpoint="http://127.0.0.1:8787")
        claim = self.store.claim_pairing_code({
            "code": code["code"],
            "deviceName": "test-device",
            "requestedScope": scope,
        })
        self.store.approve_device(claim["deviceId"], {"scope": scope})
        session = self.store.exchange_session({
            "deviceId": claim["deviceId"],
            "pollToken": claim["pollToken"],
        })
        return code, claim, session

    def test_server_is_disabled_by_default(self):
        info = self.store.server_public()
        self.assertFalse(info["enabled"])
        self.assertFalse(info["pairingEnabled"])
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.issue_pairing_code({}, default_endpoint="http://127.0.0.1:8787")
        self.assertEqual(raised.exception.code, "remote_disabled")
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.claim_pairing_code({"code": "ao_pair_invalid_123456"})
        self.assertEqual(raised.exception.code, "remote_disabled")

    def test_env_enabled_server_can_issue_code_from_request_endpoint(self):
        store = remote_hosts.HostStore(
            self.tmp / "env-remote.json", now=self.clock,
            default_enabled=True, host_name="Env Host")
        issued = store.issue_pairing_code(
            {}, default_endpoint="http://127.0.0.1:8799")
        self.assertTrue(store.server_public()["enabled"])
        self.assertEqual(issued["endpoint"], "http://127.0.0.1:8799")
        self.assertTrue(issued["qrPayload"].startswith("agent-office://pair?"))

    def test_pairing_payload_roundtrip_and_validation(self):
        enabled = self.enable()
        issued = self.store.issue_pairing_code({
            "allowedScopes": ["read", "supervised", "full"],
            "transport": "lan",
            "endpoint": "http://127.0.0.1:8787",
        })
        parsed = remote_hosts.parse_pairing_payload(issued["qrPayload"])
        self.assertTrue(issued["qrPayload"].startswith("agent-office://pair?"))
        self.assertEqual(parsed["code"], issued["code"])
        self.assertEqual(parsed["hostId"], enabled["hostId"])
        self.assertEqual(parsed["hostName"], "Loopback Host")
        self.assertEqual(parsed["transport"], "lan")
        self.assertEqual(parsed["endpoint"], "http://127.0.0.1:8787")
        self.assertEqual(parsed["scopes"],
                         ["read", "supervised", "full"])

        json_payload = remote_hosts.parse_pairing_payload(json.dumps({
            "code": "ao_pair_json_123456",
            "transport": "lan",
            "endpoint": "http://127.0.0.1:8788",
            "scopes": ["read"],
        }))
        self.assertEqual(json_payload["scopes"], ["read"])
        for bad in (
                "",
                "https://example.test/?code=ao_pair_bad_123456",
                "agent-office://pair?hostId=x"):
            with self.assertRaises(remote_hosts.RemoteHostError) as raised:
                remote_hosts.parse_pairing_payload(bad)
            self.assertIn(raised.exception.code, (
                "pairing_payload_invalid", "bad_endpoint"))

        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.issue_pairing_code({
                "endpoint": "http://example.com",
                "transport": "lan",
            })
        self.assertEqual(raised.exception.code, "insecure_endpoint")

    def test_pairing_payload_expiry_and_ssh_transport_validation(self):
        self.enable()
        issued = self.store.issue_pairing_code({
            "allowedScopes": ["read", "supervised"],
            "expiresIn": 30,
        }, default_endpoint="http://127.0.0.1:8787")
        parsed = remote_hosts.parse_pairing_payload(
            issued["qrPayload"], now=self.clock() + 5, enforce_expiry=True)
        self.assertEqual(parsed["expiresAt"], issued["expiresAt"])
        self.assertGreater(parsed["expiresAtTs"], self.clock())
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            remote_hosts.parse_pairing_payload(
                issued["qrPayload"], now=self.clock() + 31,
                enforce_expiry=True)
        self.assertEqual(raised.exception.code, "pairing_payload_expired")
        self.clock.advance(31)
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.begin_pairing({
                "qrPayload": issued["qrPayload"],
                "requestedScope": "supervised",
            })
        self.assertEqual(raised.exception.code, "pairing_payload_expired")

        ssh_payload = remote_hosts.build_pairing_payload({
            "hostId": "host-ssh",
            "hostName": "SSH Build",
            "environment": "ssh-build",
            "transport": "ssh",
            "endpoint": "build-host",
            "command": ["ssh", "build-host"],
            "code": "ao_pair_ssh_transport_1234567890",
            "scopes": ["read", "supervised"],
            "expiresAtTs": self.clock() + 60,
        })
        parsed_ssh = remote_hosts.parse_pairing_payload(ssh_payload)
        self.assertEqual(parsed_ssh["transport"], "ssh")
        self.assertEqual(parsed_ssh["command"], ["ssh", "build-host"])
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            remote_hosts.parse_pairing_payload({
                "code": "ao_pair_missing_command_123456",
                "transport": "ssh",
                "endpoint": "build-host",
            })
        self.assertEqual(raised.exception.code, "remote_transport_config")
        for bad_command in (
                ["ssh", "--token", "very-secret-token"],
                ["ssh", "host", "API_KEY=abcdef1234567890"],
                ["ssh", "host", "Authorization: Bearer abcdefghijklmnop"],
        ):
            with self.assertRaises(remote_hosts.RemoteHostError) as raised:
                remote_hosts.build_pairing_payload({
                    "code": "ao_pair_bad_command_1234567890",
                    "transport": "ssh",
                    "endpoint": "build-host",
                    "command": bad_command,
                })
            self.assertEqual(raised.exception.code, "bad_transport_config")
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            remote_hosts.parse_pairing_payload({
                "code": "ao_pair_bad_alias_1234567890",
                "transport": "ssh",
                "endpoint": "-oProxyCommand=bad",
                "command": ["ssh", "build-host"],
            })
        self.assertEqual(raised.exception.code, "bad_endpoint")
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            remote_hosts.parse_pairing_payload(
                "agent-office://pair?code=ao_pair_local_transport_1234567890"
                "&transport=local&endpoint=local://bridge")
        self.assertEqual(raised.exception.code, "bad_transport")

    def test_pairing_code_is_single_use_and_expires(self):
        self.enable()
        issued = self.store.issue_pairing_code({
            "allowedScopes": ["read", "supervised"],
            "expiresIn": 10,
        }, default_endpoint="http://127.0.0.1:8787")
        first = self.store.claim_pairing_code({
            "code": issued["code"],
            "deviceName": "once",
            "requestedScope": "supervised",
        })
        self.assertEqual(first["status"], "pending")
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.claim_pairing_code({
                "code": issued["code"],
                "deviceName": "twice",
                "requestedScope": "supervised",
            })
        self.assertEqual(raised.exception.code, "pairing_code_used")
        self.assertNotIn(issued["code"], str(first.get("error") or ""))

        expired = self.store.issue_pairing_code({
            "allowedScopes": ["read"],
            "expiresIn": 10,
        }, default_endpoint="http://127.0.0.1:8787")
        self.clock.advance(11)
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.claim_pairing_code({
                "code": expired["code"],
                "requestedScope": "read",
            })
        self.assertEqual(raised.exception.code, "pairing_code_expired")
        self.assertNotIn(expired["code"], str(raised.exception))

        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.claim_pairing_code({
                "code": "ao_pair_unknown_1234567890",
                "requestedScope": "read",
            })
        self.assertEqual(raised.exception.code, "pairing_code_invalid")
        self.assertNotIn("ao_pair_unknown_1234567890", str(raised.exception))

    def test_device_pending_approval_scope_expiry_and_revocation(self):
        self.enable()
        limited = self.store.issue_pairing_code({
            "allowedScopes": ["read"],
        }, default_endpoint="http://127.0.0.1:8787")
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.claim_pairing_code({
                "code": limited["code"],
                "requestedScope": "supervised",
            })
        self.assertEqual(raised.exception.code, "remote_scope_denied")

        reader = self.pair_device(scope="read")
        reader_token = reader[2]["sessionToken"]
        self.assertTrue(reader_token.startswith("ao_sess_"))
        self.assertEqual(reader[2]["expiresInSeconds"], 30 * 24 * 3600)
        self.assertEqual(
            self.store.authenticate_session(reader_token, "read")["scope"],
            "read")
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.authenticate_session(reader_token, "supervised")
        self.assertEqual(raised.exception.code, "remote_scope_denied")
        details = raised.exception.details
        self.assertEqual(details["requiredScope"], "supervised")
        self.assertEqual(details["grantedScope"], "read")

        # Raw credentials and pairing codes are never persisted in state.
        state_text = (self.tmp / "remote-hosts.json").read_text("utf-8")
        for secret in (reader[0]["code"], reader[1]["pollToken"],
                       reader_token):
            self.assertNotIn(secret, state_text)
        self.assertIn("codeHash", state_text)
        self.assertIn("tokenHash", state_text)

        self.clock.advance(remote_hosts.SESSION_TTL_SECONDS + 1)
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.authenticate_session(reader_token, "read")
        self.assertEqual(raised.exception.code, "remote_session_expired")

        # A fresh approved device can be revoked at any time; revocation
        # invalidates all sessions immediately.
        _, _, full_session = self.pair_device(scope="full")
        self.assertEqual(
            self.store.authenticate_session(
                full_session["sessionToken"], "full")["scope"],
            "full")
        _, _, session = self.pair_device(scope="supervised")
        token = session["sessionToken"]
        self.store.authenticate_session(token, "supervised")
        device_id = session["device"]["id"]
        revoked = self.store.revoke_device(device_id, "lost device")
        self.assertEqual(revoked["status"], "revoked")
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.authenticate_session(token, "read")
        self.assertEqual(raised.exception.code, "remote_session_revoked")

    def test_pending_and_expired_claim_states(self):
        self.enable()
        issued = self.store.issue_pairing_code({
            "allowedScopes": ["supervised"],
        }, default_endpoint="http://127.0.0.1:8787")
        claim = self.store.claim_pairing_code({
            "code": issued["code"],
            "requestedScope": "supervised",
            "deviceName": "waiting",
        })
        body = {"deviceId": claim["deviceId"], "pollToken": claim["pollToken"]}
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.exchange_session(body)
        self.assertEqual(raised.exception.code, "device_pending")
        self.assertEqual(self.store.claim_status(body)["status"], "pending")

        self.clock.advance(remote_hosts.CLAIM_TTL_SECONDS + 1)
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.claim_status(body)
        self.assertEqual(raised.exception.code, "claim_expired")
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.approve_device(claim["deviceId"], {"scope": "supervised"})
        self.assertEqual(raised.exception.code, "claim_expired")

    def test_scope_cannot_escalate_during_approval(self):
        self.enable()
        issued = self.store.issue_pairing_code({
            "allowedScopes": ["read", "supervised", "full"],
        }, default_endpoint="http://127.0.0.1:8787")
        claim = self.store.claim_pairing_code({
            "code": issued["code"],
            "requestedScope": "read",
        })
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.approve_device(claim["deviceId"], {"scope": "full"})
        self.assertEqual(raised.exception.code, "remote_scope_denied")

    def test_host_resolution_is_explicit_and_never_falls_back(self):
        local = self.store.resolve_host("", required_scope="supervised")
        self.assertEqual(local["id"], "local")
        self.assertEqual(self.store.list_hosts()[0]["id"], "local")
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.resolve_host("missing-host", required_scope="supervised")
        self.assertEqual(raised.exception.code, "host_not_found")

        host = self.store.register_host({
            "hostId": "host-read",
            "name": "Read Only",
            "environment": "staging-read",
            "transport": "lan",
            "endpoint": "http://127.0.0.1:9999",
            "sessionToken": "ao_sess_readonly_1234567890",
            "scope": "read",
        })
        self.assertNotIn("token", host)
        self.assertNotIn("ao_sess_", json.dumps(host))
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.resolve_host("staging-read",
                                    required_scope="supervised")
        self.assertEqual(raised.exception.code, "remote_scope_denied")

        self.store.update_host("host-read", {"offline": True})
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.resolve_host("host-read", required_scope="read")
        self.assertEqual(raised.exception.code, "remote_host_offline")
        listed = {row["id"]: row for row in self.store.list_hosts()}
        self.assertEqual(listed["local"]["transport"], "local")
        self.assertEqual(listed["host-read"]["transport"], "lan")

        self.store.register_host({
            "hostId": "host-name-a",
            "name": "Duplicate Name",
            "environment": "dup-a",
            "transport": "lan",
            "endpoint": "http://127.0.0.1:9998",
            "sessionToken": "ao_sess_namedupe_a_1234567890",
            "scope": "supervised",
        })
        self.store.register_host({
            "hostId": "host-name-b",
            "name": "Duplicate Name",
            "environment": "dup-b",
            "transport": "lan",
            "endpoint": "http://127.0.0.1:9997",
            "sessionToken": "ao_sess_namedupe_b_1234567890",
            "scope": "supervised",
        })
        with self.assertRaises(remote_hosts.RemoteHostError) as raised:
            self.store.resolve_host(
                "Duplicate Name", required_scope="read", probe=False)
        self.assertEqual(raised.exception.code, "host_ambiguous")

    def test_project_setups_are_host_scoped_and_record_runs(self):
        self.enable()
        self.store.register_host({
            "hostId": "host-a",
            "environment": "env-a",
            "transport": "lan",
            "endpoint": "http://127.0.0.1:9901",
            "sessionToken": "ao_sess_hosta_1234567890",
            "scope": "supervised",
        })
        row = self.store.set_project_setup("ws-1", {
            "host": "env-a",
            "command": "printf setup-a",
            "mode": "run",
            "path": "/srv/repo-a",
        })
        self.assertEqual(row["hostId"], "host-a")
        self.assertEqual(row["environment"], "env-a")
        self.assertEqual(row["path"], "/srv/repo-a")
        self.store.record_project_setup_run("host-a", "ws-1", {
            "dispatchId": "disp-1",
            "status": "succeeded",
            "executed": True,
            "exitCode": 0,
        })
        detail = self.store.host_detail("env-a")
        self.assertEqual(len(detail["setups"]), 1)
        self.assertEqual(detail["setups"][0]["lastRun"]["dispatchId"], "disp-1")
        self.assertEqual(self.store.list_project_setups(project_id="ws-1")[0]
                         ["command"], "printf setup-a")

    def test_recursive_secret_redaction(self):
        values = {
            "ao_pair_nested_123456789": [
                "token=ao_sess_nested_secret_123456789",
                {"Authorization": "Bearer abcdefghijklmnopqrstuvwxyz123456"},
                {"ao_poll_nested_key_123456789": "safe"},
            ],
            "plain": "known-secret-value",
        }
        redacted = remote_hosts.redact_secrets(
            values, ["known-secret-value"])
        serialized = json.dumps(redacted, ensure_ascii=False)
        for secret in (
                "ao_pair_nested_123456789",
                "ao_sess_nested_secret_123456789",
                "abcdefghijklmnopqrstuvwxyz123456",
                "ao_poll_nested_key_123456789",
                "known-secret-value"):
            self.assertNotIn(secret, serialized)
        self.assertIn("[redacted]", serialized)
        self.assertIn("safe", serialized)
        extra = remote_hosts.redact_text(
            'api_key="super-secret-value-123"; --token abcdef123456; '
            'password: "another-secret-456"')
        self.assertNotIn("super-secret-value-123", extra)
        self.assertNotIn("abcdef123456", extra)
        self.assertNotIn("another-secret-456", extra)

        err = remote_hosts.RemoteHostError(
            "failed with ao_sess_leaked_error_123456789 and Bearer "
            "supersecrettoken1234567890",
            "remote_error", 400, stage="test")
        self.assertNotIn("ao_sess_leaked_error_123456789", str(err))
        self.assertNotIn("supersecrettoken1234567890", str(err))

    def test_ssh_transport_adapter_uses_configured_command_and_stdin(self):
        adapter = self.tmp / "ssh-adapter.py"
        adapter.write_text(
            "#!/usr/bin/env python3\n"
            "import json, sys\n"
            "request = json.load(sys.stdin)\n"
            "body = {\n"
            "  'ok': True,\n"
            "  'receivedToken': bool(request.get('token')),\n"
            "  'tokenInArgv': any(request.get('token', 'x') in arg for arg in sys.argv),\n"
            "  'path': request.get('path'),\n"
            "  'payload': request.get('payload'),\n"
            "}\n"
            "print(json.dumps({'status': 200, 'body': body}))\n",
            encoding="utf-8")
        adapter.chmod(0o755)
        token = "ao_sess_ssh_adapter_1234567890"
        host = self.store.register_host({
            "hostId": "ssh-mock",
            "name": "SSH Mock",
            "transport": "ssh",
            "endpoint": "mock-host",
            "command": [sys.executable, str(adapter)],
            "sessionToken": token,
            "scope": "supervised",
        })
        self.assertEqual(host["transport"], "ssh")
        result = self.store.host_request(
            "ssh-mock", "POST", "/remote/relay/start",
            payload={"probe": 1}, required_scope="supervised")
        self.assertTrue(result["ok"])
        self.assertTrue(result["receivedToken"])
        self.assertFalse(result["tokenInArgv"])
        self.assertEqual(result["path"], "/remote/relay/start")
        self.assertEqual(result["payload"], {"probe": 1})


def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _http(base, path, method="GET", body=None, headers=None, timeout=30):
    data = None
    request_headers = dict(headers or {})
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        request_headers.setdefault("Content-Type", "application/json")
    request = urllib.request.Request(
        base.rstrip("/") + path, data=data, method=method,
        headers=request_headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode("utf-8")
            return response.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            payload = json.loads(raw) if raw else {}
        except ValueError:
            payload = {"error": raw[:1000]}
        return exc.code, payload


def _browser_headers(session):
    return {
        "Origin": "http://127.0.0.1:5173",
        "X-Agent-Office-Session": session,
    }


class RemoteHostBridgeE2ETest(unittest.TestCase):
    def test_orchctl_remote_placement_and_host_help(self):
        cli = ROOT / "scripts" / "orchctl.py"
        root = subprocess.run(
            [sys.executable, "-I", str(cli), "--help"],
            capture_output=True, text=True, timeout=10)
        self.assertEqual(root.returncode, 0, root.stderr)
        self.assertIn("host", root.stdout)
        self.assertIn("project", root.stdout)
        dispatch = subprocess.run(
            [sys.executable, "-I", str(cli), "dispatch", "--help"],
            capture_output=True, text=True, timeout=10)
        self.assertEqual(dispatch.returncode, 0, dispatch.stderr)
        for needle in ("--environment", "--on", "--host",
                       "defaults to"):
            self.assertIn(needle, dispatch.stdout)
        host_help = subprocess.run(
            [sys.executable, "-I", str(cli), "host", "--help"],
            capture_output=True, text=True, timeout=10)
        self.assertEqual(host_help.returncode, 0, host_help.stderr)
        for needle in ("list", "show", "config", "pairing-code",
                       "pair", "pair-status", "devices", "approve",
                       "revoke"):
            self.assertIn(needle, host_help.stdout)
        project_help = subprocess.run(
            [sys.executable, "-I", str(cli), "project", "setup", "--help"],
            capture_output=True, text=True, timeout=10)
        self.assertEqual(project_help.returncode, 0, project_help.stderr)
        for needle in ("--project", "--host", "--command", "--mode",
                       "--path"):
            self.assertIn(needle, project_help.stdout)

    def test_loopback_pairing_relay_setup_and_failure_boundaries(self):
        tmp = Path(tempfile.mkdtemp(prefix="ao-remote-e2e-"))

        def cleanup_tmp():
            # Coordinator session-host daemons can briefly outlive a killed
            # bridge and touch session files during cleanup under load.
            for _ in range(30):
                shutil.rmtree(str(tmp), ignore_errors=True)
                if not tmp.exists():
                    return
                time.sleep(0.25)

        self.addCleanup(cleanup_tmp)
        processes = []
        log_handles = []

        def start_bridge(label):
            port = _free_port()
            base = "http://127.0.0.1:%d" % port
            state = tmp / label
            state.mkdir()
            session = os.urandom(32).hex()
            token_file = state / "browser-session.token"
            token_file.write_text(session + "\n", encoding="utf-8")
            token_file.chmod(0o600)
            (state / "providers.json").write_text("{}", encoding="utf-8")
            log_path = tmp / (label + ".log")
            log_handle = log_path.open("wb")
            log_handles.append(log_handle)
            env = dict(os.environ)
            env.update({
                "BRIDGE_STATE_DIR": str(state),
                "BRIDGE_STATE": str(state / "bridge-state.json"),
                "BRIDGE_PROVIDERS": str(state / "providers.json"),
                "AGENT_OFFICE_REMOTE_ENABLED": "0",
                "AO_SESSION_HOST_IDLE_EXIT": "1",
            })
            proc = subprocess.Popen(
                [sys.executable, "-I", str(ROOT / "bridge.py"),
                 "--port", str(port)],
                cwd=str(tmp), env=env, stdout=log_handle,
                stderr=subprocess.STDOUT)
            processes.append(proc)
            deadline = time.time() + 30
            while time.time() < deadline:
                try:
                    status, _ = _http(base, "/health", timeout=2)
                    if status == 200:
                        return proc, base, session, state, log_path
                except Exception:
                    pass
                time.sleep(0.1)
            self.fail("bridge %s did not start" % label)

        server_proc, server_base, server_session, server_state, server_log = \
            start_bridge("server")
        client_proc, client_base, client_session, client_state, client_log = \
            start_bridge("client")

        def cleanup_processes():
            for proc in processes:
                if proc.poll() is None:
                    proc.kill()
                try:
                    proc.wait(timeout=5)
                except Exception:
                    pass
            for handle in log_handles:
                try:
                    handle.close()
                except Exception:
                    pass

        self.addCleanup(cleanup_processes)
        server_browser = _browser_headers(server_session)
        client_browser = _browser_headers(client_session)

        # Pairing server is explicitly off until configured.
        status, cfg = _http(
            server_base, "/remote/config", headers=server_browser)
        self.assertEqual(status, 200, cfg)
        self.assertFalse(cfg["server"]["enabled"])
        status, disabled = _http(
            server_base, "/remote/pairing-codes", "POST", {},
            headers=server_browser)
        self.assertEqual(status, 503, disabled)
        self.assertEqual(disabled["code"], "remote_disabled")

        status, cfg = _http(
            server_base, "/remote/config", "POST", {
                "enabled": True,
                "name": "Loopback Remote",
                "environment": "loopback-env",
                "transport": "lan",
                "endpoint": server_base,
            }, headers=server_browser)
        self.assertEqual(status, 200, cfg)
        self.assertTrue(cfg["server"]["enabled"])

        status, issued = _http(
            server_base, "/remote/pairing-codes", "POST", {
                "allowedScopes": ["read", "supervised", "full"],
                "expiresIn": 120,
            }, headers=server_browser)
        self.assertEqual(status, 200, issued)
        code = issued["code"]
        qr_payload = issued["qrPayload"]
        self.assertTrue(code.startswith("ao_pair_"))
        self.assertTrue(qr_payload.startswith("agent-office://pair?"))
        status, log_probe = _http(
            server_base, "/remote/pairing-codes", "POST", {
                "allowedScopes": ["read"], "expiresIn": 300,
            }, headers=server_browser)
        self.assertEqual(status, 200, log_probe)
        log_probe_code = log_probe["code"]

        # Client claims through the one-time QR payload; poll secret stays in
        # the local 0600 state and never appears in the response.
        status, paired = _http(
            client_base, "/hosts/pair", "POST", {
                "qrPayload": qr_payload,
                "deviceName": "loopback-client",
                "requestedScope": "supervised",
            }, headers=client_browser)
        self.assertEqual(status, 202, paired)
        self.assertEqual(paired["status"], "pending")
        self.assertNotIn(code, json.dumps(paired))
        self.assertNotIn("pollToken", paired)
        pairing_id = paired["pairing"]["id"]
        device_id = paired["pairing"]["deviceId"]
        pending_client_state = json.loads(
            (client_state / "remote-hosts.json").read_text("utf-8"))
        primary_poll_token = next(
            row["pollToken"] for row in pending_client_state["pendingPairings"]
            if row["id"] == pairing_id)

        status, again = _http(
            server_base, "/remote/pair/claim", "POST", {
                "code": code,
                "deviceName": "duplicate",
                "requestedScope": "supervised",
            })
        self.assertEqual(status, 410, again)
        self.assertEqual(again["code"], "pairing_code_used")
        self.assertNotIn(code, json.dumps(again))

        status, devices = _http(
            server_base, "/remote/devices", headers=server_browser)
        self.assertEqual(status, 200, devices)
        pending = next(row for row in devices["devices"]
                       if row["id"] == device_id)
        self.assertEqual(pending["status"], "pending")
        status, approved = _http(
            server_base, "/remote/devices/%s/approve" % device_id,
            "POST", {"scope": "supervised"}, headers=server_browser)
        self.assertEqual(status, 200, approved)
        self.assertEqual(approved["device"]["status"], "approved")

        status, exchanged = _http(
            client_base, "/hosts/pair-status", "POST", {
                "pairingId": pairing_id,
            }, headers=client_browser)
        self.assertEqual(status, 200, exchanged)
        self.assertEqual(exchanged["status"], "approved")
        host = exchanged["host"]
        host_id = host["id"]
        self.assertEqual(host["environment"], "loopback-env")
        self.assertEqual(host["transport"], "lan")
        self.assertEqual(host["scope"], "supervised")
        self.assertNotIn("token", host)
        self.assertNotIn("ao_sess_", json.dumps(exchanged))

        status, listing = _http(
            client_base, "/hosts", headers=client_browser)
        self.assertEqual(status, 200, listing)
        hosts = {row["id"]: row for row in listing["hosts"]}
        self.assertEqual(hosts["local"]["transport"], "local")
        self.assertEqual(hosts[host_id]["environment"], "loopback-env")

        client_state_data = json.loads(
            (client_state / "remote-hosts.json").read_text("utf-8"))
        host_token = next(
            row["token"] for row in client_state_data["hosts"]
            if row["id"] == host_id)
        server_state_text = (
            server_state / "remote-hosts.json").read_text("utf-8")
        self.assertNotIn(code, server_state_text)
        self.assertNotIn(host_token, server_state_text)
        self.assertNotIn(primary_poll_token, server_state_text)
        self.assertIn("tokenHash", server_state_text)

        # Create a temporary git repo, register it and configure the setup
        # only for the paired host via the real CLI.
        repo = tmp / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.email",
             "remote@example.test"], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.name", "Remote Test"],
            check=True)
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
        subprocess.run(["git", "-C", str(repo), "commit", "-qm", "base"],
                       check=True)
        status, workspace = _http(
            client_base, "/code/workspaces", "POST", {
                "path": str(repo), "name": "Remote Loopback Repo",
            }, headers=client_browser)
        self.assertEqual(status, 201, workspace)
        workspace_id = workspace["workspace"]["id"]

        worker_cmd = (
            "printf 'remote worker output\\n'; "
            "printf remote-ok > remote.txt")
        status, created_run = _http(
            client_base, "/orchestration/runs", "POST", {
                "objective": "run on paired loopback host",
                "workspaceId": workspace_id,
                "coordinatorCmd": "printf '%s\\n' " + log_probe_code,
                "workerCmd": worker_cmd,
                "agentName": "loopback-worker",
                "concurrency": 2,
            }, headers=client_browser)
        self.assertEqual(status, 201, created_run)
        run_id = created_run["run"]["id"]
        time.sleep(0.2)
        client_orchestration = json.loads(
            (client_state / "orchestration.json").read_text("utf-8"))
        coord_token = next(
            row["coordinatorToken"] for row in client_orchestration["runs"]
            if row["id"] == run_id)
        self.assertTrue(coord_token)

        cli = ROOT / "scripts" / "orchctl.py"

        def orchctl(*args):
            proc = subprocess.run(
                [sys.executable, "-I", str(cli),
                 "--url", client_base, "--run", run_id,
                 "--token", coord_token, *args],
                capture_output=True, text=True, timeout=60)
            self.assertEqual(proc.returncode, 0, proc.stderr or proc.stdout)
            return json.loads(proc.stdout) if proc.stdout.strip() else {}

        host_list = orchctl("host", "list")
        self.assertTrue(any(row["id"] == host_id
                            for row in host_list["hosts"]))
        setup = orchctl(
            "project", "setup", "--project", workspace_id,
            "--on", "loopback-env",
            "--command", "printf host-setup > host-setup.txt",
            "--mode", "run", "--path", str(repo))
        self.assertEqual(setup["setup"]["hostId"], host_id)
        task = orchctl(
            "task-add", "--title", "Remote worker change",
            "--spec", "Write remote.txt; host setup writes host-setup.txt")
        task_id = task["task"]["id"]
        started = orchctl(
            "dispatch", "--task", task_id, "--on", "loopback-env",
            "--agent-cmd", worker_cmd)
        dispatch = started["dispatch"]
        local_dispatch_id = dispatch["id"]
        self.assertEqual(dispatch["hostId"], host_id)
        self.assertEqual(dispatch["environment"], "loopback-env")
        self.assertTrue(dispatch.get("remoteJobId"))

        deadline = time.time() + 45
        done = None
        while time.time() < deadline:
            status, snap = _http(
                client_base, "/orchestration/runs/%s?diff=1" % run_id,
                headers=client_browser)
            self.assertEqual(status, 200, snap)
            row = next(
                (item for item in snap["dispatches"]
                 if item["id"] == local_dispatch_id), None)
            if row and row["status"] in (
                    "completed", "failed", "stopped"):
                done = row
                break
            time.sleep(0.2)
        self.assertIsNotNone(done, "remote dispatch did not settle")
        self.assertEqual(done["status"], "completed", done)
        self.assertEqual(done["hostId"], host_id)
        self.assertEqual(done["environment"], "loopback-env")
        self.assertTrue(done.get("remoteJobId"))
        self.assertTrue(done.get("remoteCodeRunId"))
        self.assertEqual(done.get("setupStatus"), "succeeded", done)
        self.assertTrue(done.get("setupExecuted"))
        self.assertTrue(done.get("hostSetupApplied"))
        self.assertIn("remote.txt", done.get("diff") or "")
        self.assertIn("host-setup.txt", done.get("diff") or "")
        self.assertEqual(done.get("codeRunId"), "")
        self.assertTrue(done.get("remoteEvents"), done)

        status, client_runs = _http(
            client_base, "/code/runs?workspaceId=%s" % workspace_id,
            headers=client_browser)
        self.assertEqual(status, 200, client_runs)
        self.assertEqual(client_runs.get("runs"), [])
        status, server_runs = _http(
            server_base, "/code/runs", headers=server_browser)
        self.assertEqual(status, 200, server_runs)
        self.assertTrue(server_runs.get("runs"))

        status, host_detail = _http(
            client_base, "/hosts/%s" % host_id, headers=client_browser)
        self.assertEqual(status, 200, host_detail)
        setup_rows = host_detail["host"]["setups"]
        self.assertEqual(setup_rows[0]["hostId"], host_id)
        self.assertEqual(setup_rows[0]["lastRun"]["dispatchId"],
                         local_dispatch_id)
        self.assertEqual(setup_rows[0]["lastRun"]["status"], "succeeded")

        # A long-running remote worker can be stopped through the relay with
        # a verified remote proof.
        stop_task = orchctl(
            "task-add", "--title", "Remote stop proof",
            "--spec", "Sleep on the remote host until stopped")
        status, stop_started = _http(
            client_base, "/orchestration/tasks/%s/dispatch" %
            stop_task["task"]["id"], "POST", {
                "on": "loopback-env",
                "agentCmd": "printf 'sleeping\\n'; sleep 30",
            }, headers=client_browser)
        self.assertEqual(status, 201, stop_started)
        stop_dispatch_id = stop_started["dispatch"]["id"]
        self.assertTrue(stop_started["dispatch"].get("remoteJobId"))
        time.sleep(0.4)
        status, stopped = _http(
            client_base, "/orchestration/dispatches/%s/stop" %
            stop_dispatch_id, "POST", {}, headers=client_browser)
        self.assertEqual(status, 200, stopped)
        self.assertEqual(stopped["dispatch"]["status"], "stopped")
        self.assertTrue((stopped.get("stopProof") or {}).get("confirmed"))
        self.assertTrue((stopped.get("stopProof") or {}).get("remote"))

        # A remote worker that exits non-zero is returned as a structured
        # runtime failure (distinct stage/code, no automatic retry/fallback).
        runtime_fail_task = orchctl(
            "task-add", "--title", "Remote runtime failure",
            "--spec", "Exit non-zero on the remote host")
        status, runtime_started = _http(
            client_base, "/orchestration/tasks/%s/dispatch" %
            runtime_fail_task["task"]["id"], "POST", {
                "on": "loopback-env",
                "agentCmd": "printf 'remote failure output\\n'; exit 1",
            }, headers=client_browser)
        self.assertEqual(status, 201, runtime_started)
        runtime_dispatch_id = runtime_started["dispatch"]["id"]
        deadline = time.time() + 30
        runtime_failed = None
        while time.time() < deadline:
            status, snap = _http(
                client_base, "/orchestration/runs/%s?diff=1" % run_id,
                headers=client_browser)
            self.assertEqual(status, 200, snap)
            row = next(
                (item for item in snap["dispatches"]
                 if item["id"] == runtime_dispatch_id), None)
            if row and row["status"] in (
                    "completed", "failed", "stopped"):
                runtime_failed = row
                break
            time.sleep(0.2)
        self.assertIsNotNone(runtime_failed)
        self.assertEqual(runtime_failed["status"], "failed", runtime_failed)
        self.assertEqual(runtime_failed.get("failedStage"), "remote_worker")
        self.assertEqual(
            (runtime_failed.get("errorDetails") or {}).get("code"),
            "remote_worker_failed")
        self.assertFalse((runtime_failed.get("errorDetails") or {}).get(
            "automaticRetry"))
        self.assertEqual(runtime_failed.get("startFailures"), 0)
        status, no_local = _http(
            client_base, "/code/runs?workspaceId=%s" % workspace_id,
            headers=client_browser)
        self.assertEqual(no_local.get("runs"), [])

        # Remote start failure (bad host-side project path) is persisted as a
        # failed dispatch with non-retry metadata and never falls back local.
        bad_path = str(tmp / "missing-remote-project")
        orchctl(
            "project", "setup", "--project", workspace_id,
            "--on", "loopback-env",
            "--command", "printf bad-setup > bad.txt",
            "--mode", "run", "--path", bad_path)
        task2 = orchctl(
            "task-add", "--title", "Remote missing project",
            "--spec", "Must fail on remote, never run locally")
        status, failed_start = _http(
            client_base, "/orchestration/tasks/%s/dispatch" %
            task2["task"]["id"], "POST", {
                "on": "loopback-env", "environment": "loopback-env",
                "agentCmd": "printf should-not-run-local > local.txt",
            }, headers=client_browser)
        self.assertGreaterEqual(status, 400, failed_start)
        self.assertIn(failed_start["code"], (
            "remote_project_invalid", "remote_worker_start_failed"))
        self.assertFalse(failed_start.get("automaticRetry"))
        self.assertTrue(failed_start.get("failedStage", "").startswith(
            "remote_"))
        status, after_fail = _http(
            client_base, "/orchestration/runs/%s?diff=1" % run_id,
            headers=client_browser)
        self.assertEqual(status, 200, after_fail)
        failed_rows = [row for row in after_fail["dispatches"]
                       if row["taskId"] == task2["task"]["id"]]
        self.assertEqual(len(failed_rows), 1, failed_rows)
        self.assertEqual(failed_rows[0]["status"], "failed")
        self.assertFalse(failed_rows[0].get("circuitBroken"))
        self.assertFalse((failed_rows[0].get("errorDetails") or {}).get(
            "automaticRetry"))
        time.sleep(1.2)
        status, after_wait = _http(
            client_base, "/orchestration/runs/%s" % run_id,
            headers=client_browser)
        self.assertEqual(
            len([row for row in after_wait["dispatches"]
                 if row["taskId"] == task2["task"]["id"]]), 1)
        status, local_after_failure = _http(
            client_base, "/code/runs?workspaceId=%s" % workspace_id,
            headers=client_browser)
        self.assertEqual(local_after_failure.get("runs"), [])

        # A failing host setup hook is executed on the remote worktree and
        # recorded as a failed setup/dispatch (not as a local success).
        orchctl(
            "project", "setup", "--project", workspace_id,
            "--on", "loopback-env",
            "--command", "printf 'setup boom' >&2; exit 7",
            "--mode", "run", "--path", str(repo))
        setup_fail_task = orchctl(
            "task-add", "--title", "Remote setup failure",
            "--spec", "Host setup must fail")
        status, setup_failed = _http(
            client_base, "/orchestration/tasks/%s/dispatch" %
            setup_fail_task["task"]["id"], "POST", {
                "on": "loopback-env",
                "agentCmd": "printf should-not-run > setup-fail.txt",
            }, headers=client_browser)
        self.assertEqual(status, 502, setup_failed)
        self.assertEqual(setup_failed["code"], "remote_worker_start_failed")
        self.assertEqual(setup_failed["failedStage"], "remote_worktree_setup")
        status, after_setup_fail = _http(
            client_base, "/orchestration/runs/%s?diff=1" % run_id,
            headers=client_browser)
        setup_failed_rows = [row for row in after_setup_fail["dispatches"]
                             if row["taskId"] == setup_fail_task["task"]["id"]]
        self.assertEqual(len(setup_failed_rows), 1)
        self.assertEqual(setup_failed_rows[0]["status"], "failed")
        self.assertEqual(setup_failed_rows[0].get("setupStatus"), "failed")
        self.assertEqual(setup_failed_rows[0].get("failedStage"),
                         "remote_worktree_setup")
        self.assertEqual(
            (setup_failed_rows[0].get("errorDetails") or {}).get(
                "setupExitCode"), 7)
        status, failed_host_detail = _http(
            client_base, "/hosts/%s" % host_id, headers=client_browser)
        self.assertEqual(status, 200)
        self.assertEqual(
            failed_host_detail["host"]["setups"][0]["lastRun"]["status"],
            "failed")
        status, still_no_local = _http(
            client_base, "/code/runs?workspaceId=%s" % workspace_id,
            headers=client_browser)
        self.assertEqual(still_no_local.get("runs"), [])

        # Client-side scope precheck rejects a read token for supervised work.
        status, _ = _http(
            client_base, "/hosts", "POST", {
                "hostId": "host-read-only",
                "name": "Read Only",
                "environment": "read-only-env",
                "transport": "lan",
                "endpoint": server_base,
                "sessionToken": "ao_sess_readonly_1234567890",
                "scope": "read",
            }, headers=client_browser)
        self.assertEqual(status, 201)
        task3 = orchctl(
            "task-add", "--title", "Unauthorized remote",
            "--spec", "Must reject read scope")
        status, denied = _http(
            client_base, "/orchestration/tasks/%s/dispatch" %
            task3["task"]["id"], "POST", {
                "environment": "read-only-env",
                "agentCmd": "printf denied > denied.txt",
            }, headers=client_browser)
        self.assertEqual(status, 403, denied)
        self.assertEqual(denied["code"], "remote_scope_denied")
        self.assertEqual(denied.get("failedStage"), "remote_auth")

        # Unknown/offline addresses fail explicitly and never fall back local.
        unused_port = _free_port()
        status, _ = _http(
            client_base, "/hosts", "POST", {
                "hostId": "host-unreachable",
                "name": "Unreachable",
                "environment": "offline-env",
                "transport": "lan",
                "endpoint": "http://127.0.0.1:%d" % unused_port,
                "sessionToken": "ao_sess_unreachable_1234567890",
                "scope": "supervised",
            }, headers=client_browser)
        self.assertEqual(status, 201)
        task4 = orchctl(
            "task-add", "--title", "Offline remote",
            "--spec", "Must fail as unreachable")
        status, offline = _http(
            client_base, "/orchestration/tasks/%s/dispatch" %
            task4["task"]["id"], "POST", {
                "on": "offline-env",
                "agentCmd": "printf offline > offline.txt",
            }, headers=client_browser)
        self.assertGreaterEqual(status, 500, offline)
        self.assertEqual(offline["code"], "remote_host_unreachable")
        self.assertEqual(offline.get("failedStage"), "remote_transport")
        self.assertFalse(offline.get("automaticRetry"))
        status, unknown = _http(
            client_base, "/orchestration/tasks/%s/dispatch" %
            task4["task"]["id"], "POST", {
                "on": "host-that-does-not-exist",
                "agentCmd": "printf unknown > unknown.txt",
            }, headers=client_browser)
        self.assertEqual(status, 404, unknown)
        self.assertEqual(unknown["code"], "host_not_found")

        # Server-side scope checks and revocation use the direct relay API.
        status, second_code = _http(
            server_base, "/remote/pairing-codes", "POST", {
                "allowedScopes": ["read", "supervised", "full"],
            }, headers=server_browser)
        self.assertEqual(status, 200, second_code)
        status, claim = _http(
            server_base, "/remote/pair/claim", "POST", {
                "code": second_code["code"],
                "deviceName": "reader",
                "requestedScope": "read",
            })
        self.assertEqual(status, 200, claim)
        status, _ = _http(
            server_base, "/remote/devices/%s/approve" % claim["deviceId"],
            "POST", {"scope": "read"}, headers=server_browser)
        self.assertEqual(status, 200)
        status, reader_session = _http(
            server_base, "/remote/session/exchange", "POST", {
                "deviceId": claim["deviceId"],
                "pollToken": claim["pollToken"],
            })
        self.assertEqual(status, 200, reader_session)
        reader_token = reader_session["sessionToken"]
        auth = {"Authorization": "Bearer " + reader_token}
        status, scope_denied = _http(
            server_base, "/remote/relay/start", "POST", {
                "externalDispatchId": "disp-scope-test",
            }, headers=auth)
        self.assertEqual(status, 403, scope_denied)
        self.assertEqual(scope_denied["code"], "remote_scope_denied")
        self.assertNotIn(reader_token, json.dumps(scope_denied))
        status, invalid = _http(
            server_base, "/remote/host", headers={
                "Authorization": "Bearer ao_sess_invalid_1234567890"})
        self.assertEqual(status, 401, invalid)
        self.assertEqual(invalid["code"], "remote_unauthorized")
        self.assertNotIn("ao_sess_invalid_1234567890", json.dumps(invalid))
        status, revoked = _http(
            server_base, "/remote/devices/%s/revoke" % claim["deviceId"],
            "POST", {"reason": "test revoke"}, headers=server_browser)
        self.assertEqual(status, 200, revoked)
        status, revoked_call = _http(
            server_base, "/remote/host", headers=auth)
        self.assertEqual(status, 403, revoked_call)
        self.assertEqual(revoked_call["code"], "remote_session_revoked")

        # Full scope has a distinct server-checked maintenance capability;
        # supervised/read tokens are explicitly denied.
        status, full_code = _http(
            server_base, "/remote/pairing-codes", "POST", {
                "allowedScopes": ["read", "supervised", "full"],
            }, headers=server_browser)
        self.assertEqual(status, 200, full_code)
        status, full_claim = _http(
            server_base, "/remote/pair/claim", "POST", {
                "code": full_code["code"],
                "deviceName": "maintainer",
                "requestedScope": "full",
            })
        self.assertEqual(status, 200, full_claim)
        status, _ = _http(
            server_base, "/remote/devices/%s/approve" %
            full_claim["deviceId"], "POST", {"scope": "full"},
            headers=server_browser)
        self.assertEqual(status, 200)
        status, full_session = _http(
            server_base, "/remote/session/exchange", "POST", {
                "deviceId": full_claim["deviceId"],
                "pollToken": full_claim["pollToken"],
            })
        self.assertEqual(status, 200, full_session)
        full_token = full_session["sessionToken"]
        status, admin_denied = _http(
            server_base, "/remote/admin/status", headers={
                "Authorization": "Bearer " + host_token})
        self.assertEqual(status, 403, admin_denied)
        self.assertEqual(admin_denied["code"], "remote_scope_denied")
        self.assertEqual(
            (admin_denied.get("details") or {}).get("requiredScope"), "full")
        status, admin = _http(
            server_base, "/remote/admin/status", headers={
                "Authorization": "Bearer " + full_token})
        self.assertEqual(status, 200, admin)
        self.assertEqual(admin["session"]["scope"], "full")
        self.assertTrue(admin["server"]["enabled"])
        self.assertTrue(admin["devices"])
        self.assertNotIn(full_token, json.dumps(admin))

        # Expired pairing code (real clock, 1 second) is explicitly rejected.
        status, expiring = _http(
            server_base, "/remote/pairing-codes", "POST", {
                "allowedScopes": ["read"], "expiresIn": 1,
            }, headers=server_browser)
        self.assertEqual(status, 200, expiring)
        time.sleep(1.15)
        status, expired = _http(
            server_base, "/remote/pair/claim", "POST", {
                "code": expiring["code"], "requestedScope": "read",
                "deviceName": "late",
            })
        self.assertEqual(status, 410, expired)
        self.assertEqual(expired["code"], "pairing_code_expired")
        self.assertNotIn(expiring["code"], json.dumps(expired))

        # Revoking the paired host's device makes the next placement fail
        # explicitly instead of silently running locally.
        status, _ = _http(
            server_base, "/remote/devices/%s/revoke" % device_id,
            "POST", {"reason": "rotation"}, headers=server_browser)
        self.assertEqual(status, 200)
        status, _ = _http(
            server_base, "/remote/devices/%s/revoke" %
            full_claim["deviceId"], "POST", {"reason": "test cleanup"},
            headers=server_browser)
        self.assertEqual(status, 200)
        task5 = orchctl(
            "task-add", "--title", "Revoked host",
            "--spec", "Must reject revoked session")
        status, revoked_dispatch = _http(
            client_base, "/orchestration/tasks/%s/dispatch" %
            task5["task"]["id"], "POST", {
                "on": "loopback-env",
                "agentCmd": "printf revoked > revoked.txt",
            }, headers=client_browser)
        self.assertIn(status, (401, 403), revoked_dispatch)
        self.assertIn(revoked_dispatch["code"], (
            "remote_session_revoked", "remote_unauthorized",
            "remote_scope_denied"))
        self.assertEqual(revoked_dispatch.get("failedStage"), "remote_auth")

        # Host token never appears in orchestration snapshots, transcripts or
        # bridge logs. Pairing code and poll secret never appear in either log.
        status, transcript = _http(
            client_base, "/orchestration/runs/%s/transcript" % run_id,
            headers=client_browser)
        self.assertEqual(status, 200, transcript)
        combined_public = json.dumps(transcript, ensure_ascii=False)
        for secret in (host_token, reader_token, full_token):
            self.assertNotIn(secret, combined_public)
        self.assertNotIn(log_probe_code, combined_public)
        status, snapshot = _http(
            client_base, "/orchestration/runs/%s?diff=1" % run_id,
            headers=client_browser)
        self.assertEqual(status, 200, snapshot)
        for secret in (host_token, reader_token, full_token):
            self.assertNotIn(secret, json.dumps(snapshot, ensure_ascii=False))
        for handle in log_handles:
            handle.flush()
        log_text = (server_log.read_text("utf-8", "replace") + "\n" +
                    client_log.read_text("utf-8", "replace"))
        for secret in (code, primary_poll_token, reader_token, host_token,
                       full_token):
            self.assertNotIn(secret, log_text)
        self.assertNotIn(log_probe_code, log_text)
        coord_dir = client_state / "orchestration-coordinator"
        if coord_dir.exists():
            for path in coord_dir.glob("*"):
                if path.is_file():
                    self.assertNotIn(
                        log_probe_code,
                        path.read_text("utf-8", "replace"), str(path))
        final_server_state = (
            server_state / "remote-hosts.json").read_text("utf-8")
        for secret in (code, primary_poll_token, reader_token, host_token,
                       full_token):
            self.assertNotIn(secret, final_server_state)


if __name__ == "__main__":
    unittest.main()
