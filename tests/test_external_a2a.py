#!/usr/bin/env python3
"""Tests for the A2A-compatible endpoints on ExternalAgentServer (T200-2)."""
from __future__ import annotations

import json
import re
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from external_agents import (  # noqa: E402
    ExternalAgentServer,
    ExternalAgentStore,
    _a2a_task,
    to_a2a_task,
)

TASK_ID_RE = re.compile(r"^ext-task-[0-9a-f]{12}$")


class MutableClock:
    def __init__(self, start=1766400000.0):
        self.value = float(start)

    def __call__(self):
        return self.value

    def advance(self, seconds):
        self.value += float(seconds)


class A2AHttpBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-external-a2a-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.clock = MutableClock()
        self.store = ExternalAgentStore(self.state, now=self.clock)
        self.script = self.root / "join_script.py"
        self.script.write_text(
            'JOIN_BASE = "__AO_JOIN_BASE__"\n'
            'JOIN_CODE = "__AO_JOIN_CODE__"\n',
            encoding="utf-8")
        self.server = ExternalAgentServer(
            self.store, host="127.0.0.1", port=0,
            script_path=self.script)
        _host, port = self.server.start()
        self.port = port
        self.base = "http://127.0.0.1:%d" % port
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}))

    def tearDown(self):
        self.server.stop()
        self.tmp.cleanup()

    def restart_server(self, public_base_getter=None):
        self.server.stop()
        self.server = ExternalAgentServer(
            self.store, host="127.0.0.1", port=0,
            script_path=self.script,
            public_base_getter=public_base_getter)
        _host, port = self.server.start()
        self.port = port
        self.base = "http://127.0.0.1:%d" % port

    def request(self, method, path, body=None, token=None, raw_body=None,
                headers=None):
        req_headers = dict(headers or {})
        data = None
        if raw_body is not None:
            data = raw_body
            req_headers["Content-Type"] = "application/json"
        elif body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            req_headers["Content-Type"] = "application/json"
        elif method == "POST":
            data = b""
        if token:
            req_headers["Authorization"] = "Bearer " + token
        req = urllib.request.Request(
            self.base + path, data=data, method=method,
            headers=req_headers)
        try:
            with self.opener.open(req, timeout=5) as resp:
                return resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as exc:
            return exc.code, exc.headers, exc.read()

    @staticmethod
    def json_body(raw):
        return json.loads(raw.decode("utf-8"))

    def register(self, name="A2A 执行者"):
        code = self.store.create_invite()["invite"]["code"]
        claimed = self.store.claim_invite(code, {"name": name})
        return claimed["agent"], claimed["token"]

    def a2a(self, method, params=None, *, request_id=1, key=None,
            bearer=None, path="/a2a"):
        payload = {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
        }
        if params is not None:
            payload["params"] = params
        headers = {}
        if bearer is not None:
            headers["Authorization"] = "Bearer " + bearer
        if key is not None:
            path = path + "?key=" + key
        status, resp_headers, raw = self.request(
            "POST", path, body=payload, headers=headers)
        return status, resp_headers, self.json_body(raw)

    def key(self):
        return self.store.a2a_key()

    @staticmethod
    def send_params(prompt, *, agent_id=None, context_id=None,
                    part_kind="kind"):
        part = {"text": prompt}
        part[part_kind] = "text"
        params = {"message": {"role": "user", "parts": [part]}}
        if agent_id is not None:
            params["metadata"] = {"agentId": agent_id}
        if context_id is not None:
            params["contextId"] = context_id
        return params


class AgentCardTest(A2AHttpBase):
    def test_agent_card_no_auth_and_persistent_key(self):
        key = self.store.a2a_key()
        self.assertRegex(key, re.compile(r"^[0-9a-f]{32}$"))
        status, headers, raw = self.request(
            "GET", "/.well-known/agent-card.json")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "application/json")
        card = self.json_body(raw)
        self.assertEqual(card["name"], "Agent Office External Agent")
        self.assertEqual(
            card["url"],
            "http://127.0.0.1:%d/a2a?key=%s" % (self.port, key))
        self.assertEqual(card["version"], "1.0.0")
        self.assertEqual(card["protocolVersion"], "0.3.0")
        self.assertEqual(card["capabilities"], {
            "streaming": False,
            "pushNotifications": False,
            "stateTransitionHistory": False,
        })
        self.assertEqual(card["defaultInputModes"], ["text/plain"])
        self.assertEqual(card["defaultOutputModes"], ["text/plain"])
        self.assertEqual(len(card["skills"]), 1)
        skill = card["skills"][0]
        self.assertEqual(skill["id"], "external-agent-task")
        self.assertEqual(skill["name"], "外部 Agent 任务")
        self.assertTrue(skill["description"])
        self.assertEqual(skill["tags"], ["agent-office", "external-agent", "text"])
        self.assertTrue(card["description"])

        # Key survives a fresh store instance and is persisted in the file.
        reloaded = ExternalAgentStore(self.state, now=self.clock)
        self.assertEqual(reloaded.a2a_key(), key)
        payload = json.loads(self.store.path.read_text(encoding="utf-8"))
        self.assertEqual(payload["a2aKey"], key)

    def test_missing_key_is_generated_and_repaired(self):
        # A state file created before A2A support (no a2aKey) is repaired.
        self.store.create_invite()
        payload = json.loads(self.store.path.read_text(encoding="utf-8"))
        self.assertNotIn("a2aKey", payload)
        reloaded = ExternalAgentStore(self.state, now=self.clock)
        key = reloaded.a2a_key()
        self.assertRegex(key, re.compile(r"^[0-9a-f]{32}$"))
        payload = json.loads(self.store.path.read_text(encoding="utf-8"))
        self.assertEqual(payload["a2aKey"], key)
        self.assertEqual(
            ExternalAgentStore(self.state, now=self.clock).a2a_key(), key)

        # Fresh state (no file yet): a2a_key() generates and persists.
        fresh_dir = self.root / "fresh"
        fresh = ExternalAgentStore(fresh_dir, now=self.clock)
        fresh_key = fresh.a2a_key()
        self.assertRegex(fresh_key, re.compile(r"^[0-9a-f]{32}$"))
        self.assertEqual(
            ExternalAgentStore(fresh_dir, now=self.clock).a2a_key(),
            fresh_key)


class AgentCardPublicBaseTest(A2AHttpBase):
    def card_url(self, headers=None):
        status, _resp_headers, raw = self.request(
            "GET", "/.well-known/agent-card.json", headers=headers)
        self.assertEqual(status, 200)
        return self.json_body(raw)["url"]

    def test_forwarded_proto_https(self):
        key = self.key()
        self.assertEqual(
            self.card_url({"X-Forwarded-Proto": "https"}),
            "https://127.0.0.1:%d/a2a?key=%s" % (self.port, key))
        # Case-insensitive, first value wins.
        self.assertEqual(
            self.card_url({"X-Forwarded-Proto": " HTTPS , http"}),
            "https://127.0.0.1:%d/a2a?key=%s" % (self.port, key))

    def test_forwarded_proto_invalid_falls_back_to_http(self):
        key = self.key()
        expected = "http://127.0.0.1:%d/a2a?key=%s" % (self.port, key)
        self.assertEqual(
            self.card_url({"X-Forwarded-Proto": "ftp"}), expected)
        self.assertEqual(
            self.card_url({"X-Forwarded-Proto": "wss"}), expected)

    def test_forwarded_proto_first_value_https(self):
        key = self.key()
        self.assertEqual(
            self.card_url({"X-Forwarded-Proto": "https, http"}),
            "https://127.0.0.1:%d/a2a?key=%s" % (self.port, key))

    def test_matching_getter_uses_public_base_without_trailing_slash(self):
        key = self.key()
        self.restart_server(
            public_base_getter=lambda: "https://127.0.0.1:%d/" % self.port)
        self.assertEqual(
            self.card_url(),
            "https://127.0.0.1:%d/a2a?key=%s" % (self.port, key))

    def test_getter_other_host_falls_back(self):
        key = self.key()
        self.restart_server(
            public_base_getter=lambda: "https://other.example")
        self.assertEqual(
            self.card_url(),
            "http://127.0.0.1:%d/a2a?key=%s" % (self.port, key))
        # Forwarded proto still applies when getter host does not match.
        self.assertEqual(
            self.card_url({"X-Forwarded-Proto": "https"}),
            "https://127.0.0.1:%d/a2a?key=%s" % (self.port, key))

    def test_getter_exception_falls_back(self):
        key = self.key()
        def boom():
            raise RuntimeError("tunnel status unavailable")
        self.restart_server(public_base_getter=boom)
        self.assertEqual(
            self.card_url(),
            "http://127.0.0.1:%d/a2a?key=%s" % (self.port, key))

    def test_getter_invalid_values_fall_back(self):
        key = self.key()
        for value in ("", "ftp://127.0.0.1", 123, None, "not a url"):
            self.restart_server(public_base_getter=lambda value=value: value)
            self.assertEqual(
                self.card_url(),
                "http://127.0.0.1:%d/a2a?key=%s" % (self.port, key))

    def test_join_script_base_follows_public_base(self):
        invite1 = self.store.create_invite()["invite"]
        status, _, raw = self.request(
            "GET", "/join/" + invite1["code"],
            headers={"X-Forwarded-Proto": "https"})
        self.assertEqual(status, 200)
        self.assertIn(
            'JOIN_BASE = "https://127.0.0.1:%d"' % self.port,
            raw.decode("utf-8"))

        self.restart_server(
            public_base_getter=lambda: "https://127.0.0.1:%d/" % self.port)
        invite2 = self.store.create_invite()["invite"]
        status, _, raw = self.request("GET", "/join/" + invite2["code"])
        self.assertEqual(status, 200)
        text = raw.decode("utf-8")
        self.assertIn(
            'JOIN_BASE = "https://127.0.0.1:%d"' % self.port, text)
        self.assertNotIn("https://127.0.0.1:%d//" % self.port, text)

    def test_join_script_default_base_http(self):
        invite = self.store.create_invite()["invite"]
        status, _, raw = self.request("GET", "/join/" + invite["code"])
        self.assertEqual(status, 200)
        self.assertIn(
            'JOIN_BASE = "http://127.0.0.1:%d"' % self.port,
            raw.decode("utf-8"))


class AuthTest(A2AHttpBase):
    def test_a2a_auth_variants(self):
        params = {"id": "ext-task-000000000000"}
        status, headers, payload = self.a2a("tasks/get", params)
        self.assertEqual(status, 401)
        self.assertEqual(headers.get("Content-Type"), "application/json")
        self.assertEqual(payload["jsonrpc"], "2.0")
        self.assertIsNone(payload["id"])
        self.assertEqual(payload["error"], {
            "code": -32001,
            "message": "unauthorized: 需要有效的 A2A key",
        })

        status, _, payload = self.a2a(
            "tasks/get", params, key="0" * 32)
        self.assertEqual(status, 401)
        self.assertEqual(payload["error"]["code"], -32001)

        status, _, payload = self.a2a(
            "tasks/get", params, bearer="0" * 32)
        self.assertEqual(status, 401)

        key = self.key()
        status, _, payload = self.a2a("tasks/get", params, key=key)
        self.assertEqual(status, 200)
        self.assertEqual(payload["error"]["code"], -32001)
        self.assertEqual(payload["error"]["message"], "Task not found")

        status, _, payload = self.a2a(
            "tasks/get", params, bearer=key)
        self.assertEqual(status, 200)
        self.assertEqual(payload["error"]["code"], -32001)

        # A wrong bearer does not block a valid query key, and vice versa.
        status, _, payload = self.a2a(
            "tasks/get", params, key=key, bearer="bogus")
        self.assertEqual(status, 200)
        status, _, raw = self.request(
            "POST", "/a2a?key=" + ("0" * 32),
            body={"jsonrpc": "2.0", "id": 1, "method": "tasks/get",
                  "params": params},
            headers={"Authorization": "Bearer " + key})
        self.assertEqual(status, 200)
        self.assertEqual(self.json_body(raw)["error"]["code"], -32001)


class NoAgentAndValidationTest(A2AHttpBase):
    def setUp(self):
        super().setUp()
        self.key_value = self.key()

    def test_jsonrpc_validation_and_no_agent(self):
        key = self.key_value
        # Invalid JSON -> HTTP 200 Parse error.
        status, headers, raw = self.request(
            "POST", "/a2a?key=" + key, raw_body=b"{not json")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "application/json")
        payload = self.json_body(raw)
        self.assertEqual(payload["jsonrpc"], "2.0")
        self.assertIsNone(payload["id"])
        self.assertEqual(payload["error"]["code"], -32700)
        self.assertEqual(payload["error"]["message"], "Parse error")

        # Missing method -> -32600.
        status, _, raw = self.request(
            "POST", "/a2a?key=" + key,
            body={"jsonrpc": "2.0", "id": "req-1"})
        payload = self.json_body(raw)
        self.assertEqual(status, 200)
        self.assertEqual(payload["id"], "req-1")
        self.assertEqual(payload["error"]["code"], -32600)

        # Unknown method -> -32601 with the method name.
        for method in ("message/stream", "tasks/cancel", "nope"):
            status, _, payload = self.a2a(
                method, {}, request_id=7, key=key)
            self.assertEqual(status, 200)
            self.assertEqual(payload["id"], 7)
            self.assertEqual(payload["error"], {
                "code": -32601,
                "message": "Method not found: " + method,
            })

        # Empty / missing parts -> -32602.
        cases = [
            {},
            {"message": {}},
            {"message": {"parts": []}},
            {"message": {"parts": [{"kind": "data", "text": "x"}]}},
            {"message": {"parts": [{"kind": "text", "text": "   "}]}},
        ]
        for params in cases:
            status, _, payload = self.a2a(
                "message/send", params, request_id=2, key=key)
            self.assertEqual(status, 200)
            self.assertEqual(payload["error"], {
                "code": -32602,
                "message": "message.parts 不能为空",
            })

        # Prompt longer than 8000 chars -> -32602.
        status, _, payload = self.a2a(
            "message/send", self.send_params("p" * 8001),
            request_id=3, key=key)
        self.assertEqual(status, 200)
        self.assertEqual(payload["error"], {
            "code": -32602,
            "message": "任务说明不能超过 8000 字",
        })

        # No agents connected at all.
        status, _, payload = self.a2a(
            "message/send", self.send_params("hello"),
            request_id=4, key=key)
        self.assertEqual(status, 200)
        self.assertEqual(payload["error"], {
            "code": -32002,
            "message": "没有已接入的外部 Agent",
        })

        # tasks/get missing id -> -32602.
        status, _, payload = self.a2a(
            "tasks/get", {}, request_id=5, key=key)
        self.assertEqual(status, 200)
        self.assertEqual(payload["error"]["code"], -32602)

    def test_metadata_agent_id_unknown_or_removed(self):
        key = self.key_value
        agent, _token = self.register(name="将被移除")
        status, _, payload = self.a2a(
            "message/send",
            self.send_params("hi", agent_id="ext-agt-000000000000"),
            request_id=11, key=key)
        self.assertEqual(status, 200)
        self.assertEqual(payload["error"], {
            "code": -32002,
            "message": "外部 Agent 不存在或不可用",
        })

        self.store.remove_agent(agent["id"])
        status, _, payload = self.a2a(
            "message/send",
            self.send_params("hi", agent_id=agent["id"]),
            request_id=12, key=key)
        self.assertEqual(status, 200)
        self.assertEqual(payload["error"]["code"], -32002)
        self.assertEqual(
            payload["error"]["message"], "外部 Agent 不存在或不可用")


class FullTaskFlowTest(A2AHttpBase):
    def setUp(self):
        super().setUp()
        self.key_value = self.key()
        self.agent, self.token = self.register(name="完整流程")
        self.aid = self.agent["id"]

    def test_message_send_claim_complete_and_fail(self):
        status, _, payload = self.a2a(
            "message/send",
            self.send_params("第一行\n第二行任务", agent_id=self.aid),
            request_id="req-1", key=self.key_value)
        self.assertEqual(status, 200)
        self.assertEqual(payload["id"], "req-1")
        task = payload["result"]
        task_id = task["id"]
        self.assertRegex(task_id, TASK_ID_RE)
        self.assertEqual(task["kind"], "task")
        self.assertEqual(task["contextId"], "ctx-" + task_id[-8:])
        self.assertEqual(task["status"]["state"], "submitted")
        self.assertTrue(task["status"]["timestamp"])
        self.assertIsNone(task["status"]["message"])
        self.assertEqual(task["artifacts"], [])
        self.assertEqual(len(task["history"]), 1)
        self.assertEqual(task["history"][0]["role"], "user")
        self.assertTrue(task["history"][0]["messageId"].startswith("msg-"))
        self.assertEqual(task["history"][0]["parts"], [
            {"kind": "text", "text": "第一行\n第二行任务"}])

        # tasks/get returns the same task/context before work starts.
        status, _, payload = self.a2a(
            "tasks/get", {"id": task_id}, request_id=2, key=self.key_value)
        self.assertEqual(status, 200)
        self.assertEqual(payload["result"]["id"], task_id)
        self.assertEqual(payload["result"]["contextId"], task["contextId"])
        self.assertEqual(payload["result"]["status"]["state"], "submitted")

        # The connected external agent sees and claims the task via /api/*.
        status, _, raw = self.request(
            "GET", "/api/tasks", token=self.token)
        self.assertEqual(status, 200)
        listed = self.json_body(raw)["tasks"]
        self.assertEqual([row["id"] for row in listed], [task_id])
        status, _, raw = self.request(
            "POST", "/api/tasks/%s/claim" % task_id, token=self.token)
        self.assertEqual(status, 200)
        self.assertEqual(self.json_body(raw)["task"]["id"], task_id)

        status, _, payload = self.a2a(
            "tasks/get", {"taskId": task_id}, request_id=3,
            key=self.key_value)
        self.assertEqual(payload["result"]["status"]["state"], "working")
        claimed_row = self.store.get_task(task_id)
        self.assertEqual(
            payload["result"]["status"]["timestamp"],
            claimed_row["claimedAt"])

        status, _, raw = self.request(
            "POST", "/api/tasks/%s/result" % task_id, token=self.token,
            body={"ok": True, "output": "A2A-DONE", "exitCode": 0})
        self.assertEqual(status, 200)

        status, _, payload = self.a2a(
            "tasks/get", {"id": task_id}, request_id=4, key=self.key_value)
        result = payload["result"]
        self.assertEqual(result["status"]["state"], "completed")
        self.assertIsNone(result["status"]["message"])
        self.assertEqual(
            result["status"]["timestamp"],
            self.store.get_task(task_id)["completedAt"])
        self.assertEqual(result["artifacts"], [{
            "artifactId": task_id + "-output",
            "name": "output",
            "description": "外部 Agent 输出",
            "parts": [{"kind": "text", "text": "A2A-DONE"}],
        }])

        # Second task: failed result surfaces status.message.
        status, _, payload = self.a2a(
            "message/send",
            self.send_params("会失败的任务", agent_id=self.aid,
                             part_kind="type"),
            request_id=5, key=self.key_value)
        self.assertEqual(status, 200)
        failed_task = payload["result"]
        failed_id = failed_task["id"]
        self.assertEqual(failed_task["id"], payload["result"]["id"])
        status, _, raw = self.request(
            "POST", "/api/tasks/%s/claim" % failed_id, token=self.token)
        self.assertEqual(status, 200)
        status, _, raw = self.request(
            "POST", "/api/tasks/%s/result" % failed_id, token=self.token,
            body={"ok": False, "output": "失败原因-BOOM", "exitCode": 2})
        self.assertEqual(status, 200)
        status, _, payload = self.a2a(
            "tasks/get", {"id": failed_id}, request_id=6,
            key=self.key_value)
        failed_result = payload["result"]
        self.assertEqual(failed_result["status"]["state"], "failed")
        self.assertEqual(failed_result["status"]["message"]["role"], "agent")
        self.assertIn(
            "失败原因-BOOM",
            failed_result["status"]["message"]["parts"][0]["text"])
        self.assertEqual(
            failed_result["artifacts"][0]["parts"][0]["text"],
            "失败原因-BOOM")

        # Explicit contextId is echoed by both message/send and tasks/get.
        status, _, payload = self.a2a(
            "message/send",
            self.send_params("带上下文", agent_id=self.aid,
                             context_id="ctx-custom-123"),
            request_id=7, key=self.key_value)
        custom_id = payload["result"]["id"]
        self.assertEqual(payload["result"]["contextId"], "ctx-custom-123")
        status, _, payload = self.a2a(
            "tasks/get", {"id": custom_id}, request_id=8,
            key=self.key_value)
        self.assertEqual(payload["result"]["contextId"], "ctx-custom-123")

        # Unknown task id -> -32001 Task not found.
        status, _, payload = self.a2a(
            "tasks/get", {"id": "ext-task-000000000000"}, request_id=9,
            key=self.key_value)
        self.assertEqual(status, 200)
        self.assertEqual(payload["error"], {
            "code": -32001,
            "message": "Task not found",
        })

    def test_a2a_task_helper_shape(self):
        task = self.store.create_task(
            self.aid, {"prompt": "helper prompt"})["task"]
        as_a2a = to_a2a_task(task)
        self.assertEqual(_a2a_task(task), as_a2a)
        self.assertEqual(as_a2a["id"], task["id"])
        self.assertEqual(as_a2a["contextId"],
                         "ctx-" + task["id"].split("-")[-1])
        self.assertEqual(as_a2a["status"]["state"], "submitted")
        self.assertEqual(as_a2a["history"][0]["parts"][0]["text"],
                         "helper prompt")
        self.assertEqual(as_a2a["artifacts"], [])


class MultiAgentTest(A2AHttpBase):
    def setUp(self):
        super().setUp()
        self.key_value = self.key()

    def test_select_online_then_explicit_agent(self):
        older, older_token = self.register(name="旧 Agent")
        self.clock.advance(1)
        newer, _newer_token = self.register(name="新 Agent")
        self.clock.advance(70)
        # Both offline, then heartbeat the older one so it is online while
        # still appearing after the newer agent in list_agents() order.
        self.store.heartbeat(older["id"], older_token)
        by_id = {row["id"]: row for row in
                 self.store.list_agents()["agents"]}
        self.assertEqual(by_id[older["id"]]["status"], "online")
        self.assertEqual(by_id[newer["id"]]["status"], "offline")

        status, _, payload = self.a2a(
            "message/send", self.send_params("自动选择"),
            request_id=1, key=self.key_value)
        self.assertEqual(status, 200)
        chosen = payload["result"]["id"]
        self.assertEqual(
            self.store.get_task(chosen)["agentId"], older["id"])

        # Explicit metadata.agentId picks the specified (offline) agent.
        status, _, payload = self.a2a(
            "message/send",
            self.send_params("指定选择", agent_id=newer["id"]),
            request_id=2, key=self.key_value)
        self.assertEqual(status, 200)
        explicit = payload["result"]["id"]
        self.assertEqual(
            self.store.get_task(explicit)["agentId"], newer["id"])

        # Unknown task id -> -32001.
        status, _, payload = self.a2a(
            "tasks/get", {"id": "ext-task-ffffffffffff"},
            request_id=3, key=self.key_value)
        self.assertEqual(status, 200)
        self.assertEqual(payload["error"]["code"], -32001)
        self.assertEqual(payload["error"]["message"], "Task not found")


if __name__ == "__main__":
    unittest.main()
