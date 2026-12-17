#!/usr/bin/env python3
"""Automations store and temporary real-bridge API tests (S6-2)."""
from __future__ import annotations

import http.client
import json
import os
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import automations  # noqa: E402

BRIDGE = ROOT / "bridge.py"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"


class FakeClock:
    def __init__(self, value=1_800_000_000.0):
        self.value = value

    def __call__(self):
        return self.value


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def sanitized_environment():
    env = {}
    for key, value in os.environ.items():
        if any(key.startswith(prefix) for prefix in (
                "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
                "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
                "ARK_", "WORKBUDDY_", "OLLAMA_")):
            continue
        env[key] = value
    return env


class AutomationStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-automations-")
        self.root = Path(self.tmp.name)
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.workflow_calls = []
        self.run_calls = []
        self.clock = FakeClock()

    def tearDown(self):
        self.tmp.cleanup()

    def start_workflow(self, workflow_id, payload, idempotency_key):
        self.workflow_calls.append(
            {"workflowId": workflow_id, "payload": payload,
             "idempotencyKey": idempotency_key})
        return {"id": "wfr-" + str(len(self.workflow_calls)),
                "workflowId": workflow_id, "status": "queued"}, True

    def create_run(self, body):
        self.run_calls.append(dict(body))
        return {"id": "run-auto-1", "status": "ready",
                "objective": body.get("objective")}

    def make_store(self, **kwargs):
        options = {
            "start_workflow": self.start_workflow,
            "create_run": self.create_run,
            "clock": self.clock,
        }
        options.update(kwargs)
        return automations.AutomationStore(self.state, **options)

    def test_webhook_automation_idempotency_rotation_and_permissions(self):
        store = self.make_store()
        created = store.create_automation({
            "name": "Issue 自动工作流",
            "description": "收到 webhook 后启动工作流",
            "trigger": {"type": "webhook"},
            "action": {"type": "start_workflow", "workflowId": "wf-1",
                       "payload": {"source": "default"}},
        })
        automation = created["automation"]
        self.assertEqual(automation["trigger"]["type"], "webhook")
        self.assertNotIn("token", json.dumps(automation))
        webhook_url = created["webhookUrl"]
        self.assertTrue(webhook_url.startswith("/automations/webhook/"))
        token = webhook_url.rsplit("/", 1)[-1]

        state_file = self.state / "automations.json"
        self.assertEqual(stat.S_IMODE(state_file.stat().st_mode), 0o600)
        raw = json.loads(state_file.read_text(encoding="utf-8"))
        self.assertNotIn(token, json.dumps(
            store.list_automations(), ensure_ascii=False))
        self.assertTrue(raw["automations"][0]["trigger"]["token"])

        first, created_flag = store.trigger_webhook(
            token, {"issue": 42, "title": "修复"}, idempotency_key="evt-1")
        self.assertTrue(created_flag)
        self.assertTrue(first["ok"])
        self.assertEqual(first["run"]["status"], "ok")
        self.assertEqual(first["run"]["result"]["workflowRunId"], "wfr-1")
        self.assertEqual(len(self.workflow_calls), 1)
        self.assertEqual(self.workflow_calls[0]["payload"]["source"],
                         "default")
        self.assertEqual(self.workflow_calls[0]["payload"]["issue"], 42)
        self.assertEqual(self.workflow_calls[0]["idempotencyKey"],
                         "evt-1")

        replay, replay_created = store.trigger_webhook(
            token, {"issue": 42, "title": "修复"}, idempotency_key="evt-1")
        self.assertFalse(replay_created)
        self.assertTrue(replay["existing"])
        self.assertEqual(replay["run"]["id"], first["run"]["id"])
        self.assertEqual(len(self.workflow_calls), 1)

        with self.assertRaises(automations.AutomationError) as ctx:
            store.trigger_webhook("wrong-token", {"x": 1})
        self.assertEqual(ctx.exception.status, 404)

        rotated = store.rotate_webhook(automation["id"])
        new_token = rotated["webhookUrl"].rsplit("/", 1)[-1]
        self.assertNotEqual(new_token, token)
        with self.assertRaises(automations.AutomationError):
            store.trigger_webhook(token, {"x": 1})
        ok, _ = store.trigger_webhook(new_token, {"x": 2})
        self.assertTrue(ok["ok"])

        store.update_automation(automation["id"], {"enabled": False})
        with self.assertRaises(automations.AutomationError) as ctx:
            store.trigger_webhook(new_token, {"x": 3})
        self.assertEqual(ctx.exception.code, "automation_disabled")

        runs = store.list_runs(automation_id=automation["id"])
        self.assertEqual(runs["total"], 2)

        reloaded = self.make_store()
        self.assertEqual(len(reloaded.list_automations()["automations"]), 1)
        replay_after = reloaded.list_runs()["runs"]
        self.assertEqual(len(replay_after), 2)

        removed = store.delete_automation(automation["id"])
        self.assertTrue(removed["ok"])
        self.assertEqual(store.list_automations()["count"], 0)

    def test_interval_tick_create_run_template_and_failure_audit(self):
        store = self.make_store()
        row = store.create_automation({
            "name": "定时巡检",
            "trigger": {"type": "interval", "everySeconds": 30},
            "action": {
                "type": "create_run",
                "workspaceId": "ws-demo",
                "baseBranch": "dev",
                "objective": "巡检 {{service}} 健康状态",
            },
        })["automation"]

        now = 1_800_000_000.0
        self.clock.value = now
        result = store.tick(now=now + 31)
        self.assertEqual(result["triggered"], 1)
        self.assertTrue(result["runs"][0]["ok"])
        self.assertEqual(self.run_calls[0]["workspaceId"], "ws-demo")
        self.assertEqual(self.run_calls[0]["baseBranch"], "dev")
        self.assertEqual(self.run_calls[0]["objective"], "巡检  健康状态")
        self.assertEqual(self.run_calls[0]["source"],
                         "automation:" + row["id"])

        # Same clock second is not due again.
        self.assertEqual(store.tick(now=now + 31)["triggered"], 0)
        self.assertEqual(store.tick(now=now + 50)["triggered"], 0)
        self.assertEqual(store.tick(now=now + 62)["triggered"], 1)

        failing = self.make_store(
            start_workflow=lambda *_: (_ for _ in ()).throw(
                RuntimeError("token=sk-secret-value-12345678 failed")))
        created = failing.create_automation({
            "name": "失败动作",
            "trigger": {"type": "webhook"},
            "action": {"type": "start_workflow", "workflowId": "wf-x"},
        })
        token = created["webhookUrl"].rsplit("/", 1)[-1]
        failed, _ = failing.trigger_webhook(
            token, {"value": "ignored", "requestId": "ignored"},
            idempotency_key="e-2")
        self.assertFalse(failed["ok"])
        self.assertEqual(failed["run"]["status"], "failed")
        self.assertIn("action_failed", failed["run"]["error"])
        self.assertNotIn("sk-secret-value-12345678",
                         failed["run"]["error"])

        with self.assertRaises(automations.AutomationError):
            store.create_automation({
                "name": "bad",
                "trigger": {"type": "interval", "everySeconds": 0},
                "action": {"type": "start_workflow", "workflowId": "wf"},
            })
        with self.assertRaises(automations.AutomationError):
            store.create_automation({
                "name": "bad",
                "trigger": {"type": "webhook"},
                "action": {"type": "create_run", "workspaceId": ""},
            })
        with self.assertRaises(automations.AutomationError):
            store.create_automation({
                "name": "bad",
                "trigger": {"type": "webhook"},
                "action": {"type": "create_run", "workspaceId": "ws",
                           "baseBranch": "bad branch"},
            })


class AutomationBridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-automations-bridge-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.session = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        self.providers = self.state / "providers.json"
        self.providers.write_text("{}", encoding="utf-8")
        self.providers.chmod(0o600)
        self.port = free_port()
        self.proc = None
        self.log = self.root / "bridge.log"
        env = sanitized_environment()
        env.update({
            "HOME": str(self.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.providers),
            "AGENT_OFFICE_BRIDGE_URL": "http://127.0.0.1:%d" % self.port,
            "AO_PR_WATCH_AUTOPOLL": "0",
            "PATH": "/usr/bin:/bin",
        })
        with self.log.open("ab") as handle:
            self.proc = subprocess.Popen(
                [sys.executable, "-B", "-I", str(BRIDGE),
                 "--port", str(self.port)],
                cwd=str(self.root), env=env,
                stdout=handle, stderr=subprocess.STDOUT)
        import time
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                status, _, _ = self.request("/health", session=False,
                                            origin=None)
                if status == 200:
                    break
            except Exception:
                pass
            time.sleep(0.05)
        else:
            self.fail("bridge did not start: " +
                      self.log.read_text(encoding="utf-8", errors="replace")[-800:])

    def tearDown(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self.tmp.cleanup()

    def request(self, path, method="GET", body=None, session=True,
                headers=None, raw_body=None, origin=DEFAULT_ORIGIN):
        data = raw_body
        if data is None and body is not None:
            data = json.dumps(body).encode("utf-8")
        req_headers = {"Content-Type": "application/json"}
        if session:
            req_headers["X-Agent-Office-Session"] = self.session
        if origin:
            req_headers["Origin"] = origin
        if headers:
            req_headers.update(headers)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            conn.request(method, path, body=data, headers=req_headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else None
            return resp.status, payload, dict(resp.getheaders())
        finally:
            conn.close()

    def test_automations_and_extensions_routes(self):
        status, payload, _ = self.request("/automations", session=False)
        self.assertEqual(status, 401)

        status, created, _ = self.request("/automations", "POST", {
            "name": "API 自动化",
            "trigger": {"type": "webhook"},
            "action": {"type": "start_workflow",
                       "workflowId": "wf-missing"},
        })
        self.assertEqual(status, 200)
        automation_id = created["automation"]["id"]
        webhook_path = created["webhookUrl"]
        self.assertNotIn("token", json.dumps(created["automation"]))

        status, listed, _ = self.request("/automations")
        self.assertEqual(status, 200)
        self.assertEqual(listed["count"], 1)

        status, result, _ = self.request(
            webhook_path, "POST", {"issue": 7},
            session=False,
            headers={"Idempotency-Key": "bridge-evt-1"})
        self.assertEqual(status, 202)
        self.assertFalse(result["ok"])
        self.assertEqual(result["run"]["status"], "failed")

        status, replay, _ = self.request(
            webhook_path, "POST", {"issue": 7},
            session=False,
            headers={"Idempotency-Key": "bridge-evt-1"})
        self.assertEqual(status, 200)
        self.assertTrue(replay["existing"])

        status, bad, _ = self.request(
            "/automations/webhook/wrong", "POST", {},
            session=False)
        self.assertEqual(status, 404)

        status, rotated, _ = self.request(
            "/automations/%s/rotate-webhook" % automation_id, "POST", {})
        self.assertEqual(status, 200)
        self.assertTrue(rotated["webhookUrl"].startswith(
            "/automations/webhook/"))

        status, updated, _ = self.request(
            "/automations/%s" % automation_id, "PATCH", {"enabled": False})
        self.assertEqual(status, 200)
        self.assertFalse(updated["automation"]["enabled"])

        status, runs, _ = self.request(
            "/automations/runs?automationId=" + automation_id)
        self.assertEqual(status, 200)
        self.assertEqual(runs["total"], 1)

        status, _removed, _ = self.request(
            "/automations/%s" % automation_id, "DELETE")
        self.assertEqual(status, 200)

        # Extension catalog, built-in skill install and MCP registry routes.
        status, catalog, _ = self.request("/extensions/catalog")
        self.assertEqual(status, 200)
        self.assertTrue(any(
            row["id"] == "agent-office-orchestration"
            for row in catalog["builtinSkills"]))
        status, created_server, _ = self.request(
            "/extensions/mcp-servers", "POST", {
                "name": "demo-http",
                "transport": "http",
                "url": "https://mcp.example.test/mcp",
                "headers": {"Authorization": "Bearer route-secret"},
            })
        self.assertEqual(status, 200)
        self.assertEqual(
            created_server["server"]["headers"]["Authorization"], "***")
        self.assertNotIn("route-secret", json.dumps(created_server))
        status, servers, _ = self.request("/extensions/mcp-servers")
        self.assertEqual(status, 200)
        self.assertEqual(servers["count"], 1)
        status, installed, _ = self.request(
            "/extensions/skills/agent-office-orchestration/install",
            "POST", {})
        self.assertEqual(status, 200)
        self.assertTrue(installed["ok"])
        status, agent_catalog, _ = self.request("/system/agent-catalog")
        self.assertEqual(status, 200)
        self.assertTrue(agent_catalog["ok"])
        self.assertTrue(agent_catalog["agents"])
        self.assertTrue(all(
            "adapter" in row for row in agent_catalog["agents"]))


if __name__ == "__main__":
    unittest.main()
