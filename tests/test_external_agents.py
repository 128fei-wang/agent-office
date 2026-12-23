#!/usr/bin/env python3
"""Tests for the external agent backend (T96-1)."""
from __future__ import annotations

import hashlib
import json
import re
import stat
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import external_agents  # noqa: E402
from external_agents import (  # noqa: E402
    CODE_ALPHABET,
    ExternalAgentError,
    ExternalAgentServer,
    ExternalAgentStore,
)

INVITE_ID_RE = re.compile(r"^ext-inv-[0-9a-f]{12}$")
AGENT_ID_RE = re.compile(r"^ext-agt-[0-9a-f]{12}$")
TASK_ID_RE = re.compile(r"^ext-task-[0-9a-f]{12}$")
TOKEN_RE = re.compile(r"^ext-tok-[0-9a-f]{32}$")
CODE_RE = re.compile(r"^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$")


class MutableClock:
    def __init__(self, start=1766400000.0):
        self.value = float(start)

    def __call__(self):
        return self.value

    def advance(self, seconds):
        self.value += float(seconds)


class ExternalAgentStoreBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-external-agents-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.clock = MutableClock()
        self.store = ExternalAgentStore(self.state, now=self.clock)

    def tearDown(self):
        self.tmp.cleanup()

    def claim(self, code=None, name="朋友Agent", **extra):
        if code is None:
            code = self.store.create_invite()["invite"]["code"]
        body = {"name": name}
        body.update(extra)
        return self.store.claim_invite(code, body)

    def register(self, name="朋友Agent"):
        result = self.claim(name=name)
        return result["agent"], result["token"], result["token"]

    def assert_error(self, code, status, fn, *args, **kwargs):
        with self.assertRaises(ExternalAgentError) as raised:
            fn(*args, **kwargs)
        self.assertEqual(raised.exception.code, code)
        self.assertEqual(raised.exception.status, status)
        return raised.exception


class InviteTest(ExternalAgentStoreBase):
    def test_create_invite_shape_and_expiry(self):
        result = self.store.create_invite()
        self.assertTrue(result["ok"])
        invite = result["invite"]
        self.assertRegex(invite["id"], INVITE_ID_RE)
        self.assertRegex(invite["code"], CODE_RE)
        self.assertEqual(len(invite["code"]), 8)
        self.assertTrue(set(invite["code"]).issubset(set(CODE_ALPHABET)))
        self.assertEqual(invite["status"], "pending")
        self.assertEqual(invite["usedAt"], "")
        self.assertEqual(invite["agentId"], "")
        self.assertEqual(invite["revokedAt"], "")
        from external_agents import _parse_iso
        created = _parse_iso(invite["createdAt"])
        expires = _parse_iso(invite["expiresAt"])
        self.assertIsNotNone(created)
        self.assertIsNotNone(expires)
        self.assertAlmostEqual(expires - created, 1800.0, places=3)

        mode = stat.S_IMODE(self.store.path.stat().st_mode)
        self.assertEqual(mode, 0o600)
        raw = json.loads(self.store.path.read_text(encoding="utf-8"))
        self.assertEqual(raw["version"], 1)
        self.assertEqual(len(raw["invites"]), 1)
        self.assertEqual(raw["invites"][0]["code"], invite["code"])

    def test_claim_once_token_only_returned_once(self):
        invite = self.store.create_invite()["invite"]
        result = self.store.claim_invite(invite["code"], {
            "name": " 外部助手 ",
            "note": "备注",
            "runtime": "python-connector",
            "skills": ["claude", "code-review"],
        })
        self.assertTrue(result["ok"])
        self.assertEqual(result["pollInterval"], 2)
        self.assertEqual(result["heartbeatInterval"], 15)
        token = result["token"]
        self.assertRegex(token, TOKEN_RE)
        agent = result["agent"]
        self.assertRegex(agent["id"], AGENT_ID_RE)
        self.assertEqual(set(agent.keys()), {
            "id", "name", "note", "status", "capabilities",
            "lastSeenAt", "createdAt",
        })
        self.assertEqual(agent["name"], "外部助手")
        self.assertEqual(agent["note"], "备注")
        self.assertEqual(agent["status"], "online")
        self.assertEqual(agent["capabilities"], ["claude", "code-review"])
        self.assertTrue(agent["lastSeenAt"])

        raw_text = self.store.path.read_text(encoding="utf-8")
        self.assertNotIn(token, raw_text)
        raw = json.loads(raw_text)
        stored_agent = raw["agents"][0]
        self.assertEqual(
            stored_agent["tokenHash"],
            hashlib.sha256(token.encode("utf-8")).hexdigest())
        self.assertEqual(raw["invites"][0]["usedAt"], agent["createdAt"])
        self.assertEqual(raw["invites"][0]["agentId"], agent["id"])

        err = self.assert_error(
            "invite_unavailable", 410,
            self.store.claim_invite, invite["code"], {"name": "另一个"})
        self.assertIn("接入码", str(err))
        self.assertTrue(any("\u4e00" <= ch <= "\u9fff" for ch in str(err)))

        listed = self.store.list_invites()["invites"]
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["status"], "claimed")
        self.assertNotIn("code", listed[0])
        self.assertEqual(listed[0]["agentId"], agent["id"])

    def test_claim_name_note_and_skills_limits(self):
        code = self.store.create_invite()["invite"]["code"]
        for bad_name in ("", "   ", "x" * 61, None, 123):
            err = self.assert_error(
                "invalid_name", 400,
                self.store.claim_invite, code, {"name": bad_name})
            self.assertIn("名称", str(err))
        # Consumes the invite with a valid 60-char name.
        result = self.store.claim_invite(code, {
            "name": "n" * 60,
            "note": "z" * 250,
            "skills": ["s" * 50] + ["k%d" % i for i in range(12)],
        })
        agent = result["agent"]
        self.assertEqual(len(agent["name"]), 60)
        self.assertEqual(len(agent["note"]), 200)
        self.assertEqual(len(agent["capabilities"]), 10)
        self.assertTrue(all(len(item) <= 40 for item in agent["capabilities"]))
        code2 = self.store.create_invite()["invite"]["code"]
        odd = self.store.claim_invite(code2, {
            "name": "简单", "skills": "not-a-list"})
        self.assertEqual(odd["agent"]["capabilities"], [])

    def test_expired_invite(self):
        invite = self.store.create_invite()["invite"]
        self.clock.advance(60)
        self.assertEqual(
            self.store.list_invites()["invites"][0]["status"], "pending")
        self.clock.advance(1740)
        listed = self.store.list_invites()["invites"]
        self.assertEqual(listed[0]["status"], "expired")
        self.assert_error(
            "invite_unavailable", 410,
            self.store.claim_invite, invite["code"], {"name": "迟到的"})

    def test_revoke_invite_states(self):
        invite = self.store.create_invite()["invite"]
        revoked = self.store.revoke_invite(invite["id"])["invite"]
        self.assertEqual(revoked["status"], "revoked")
        self.assertTrue(revoked["revokedAt"])
        self.assertNotIn("code", revoked)
        self.assert_error(
            "invite_unavailable", 410,
            self.store.claim_invite, invite["code"], {"name": "被撤销"})
        # Revoking again is idempotent and keeps the original timestamp.
        again = self.store.revoke_invite(invite["id"])["invite"]
        self.assertEqual(again["revokedAt"], revoked["revokedAt"])
        self.assert_error(
            "invite_not_found", 404,
            self.store.revoke_invite, "ext-inv-000000000000")

        claimed_invite = self.store.create_invite()["invite"]
        self.store.claim_invite(claimed_invite["code"], {"name": "已接入"})
        self.assert_error(
            "invite_used", 409,
            self.store.revoke_invite, claimed_invite["id"])

    def test_list_invites_recent_20_desc_without_code(self):
        created_ids = []
        for _ in range(22):
            created_ids.append(self.store.create_invite()["invite"]["id"])
            self.clock.advance(1)
        invites = self.store.list_invites()["invites"]
        self.assertEqual(len(invites), 20)
        self.assertEqual(
            [row["id"] for row in invites],
            list(reversed(created_ids))[:20])
        stamps = [row["createdAt"] for row in invites]
        self.assertEqual(stamps, sorted(stamps, reverse=True))
        self.assertTrue(all("code" not in row for row in invites))
        self.assertTrue(all(row["status"] == "pending" for row in invites))


class AccessTest(ExternalAgentStoreBase):
    def test_authenticate_and_online_window(self):
        first = self.claim(name="甲")
        second = self.claim(name="乙")
        agent = self.store.authenticate(first["token"])
        self.assertEqual(agent["id"], first["agent"]["id"])
        self.assertEqual(agent["status"], "online")

        self.assert_error(
            "unauthorized", 401, self.store.authenticate, "ext-tok-bad")
        self.assert_error("unauthorized", 401, self.store.authenticate, "")
        err = self.assert_error(
            "unauthorized", 401, self.store.authenticate, None)
        self.assertIn("令牌", str(err))

        self.clock.advance(60)
        agents = self.store.list_agents()["agents"]
        self.assertTrue(all(row["status"] == "online" for row in agents))
        self.clock.advance(1)
        agents = self.store.list_agents()["agents"]
        self.assertTrue(all(row["status"] == "offline" for row in agents))

        beat = self.store.heartbeat(first["agent"]["id"], first["token"])
        self.assertTrue(beat["ok"])
        self.assertEqual(beat["agent"]["status"], "online")
        by_id = {row["id"]: row for row in self.store.list_agents()["agents"]}
        self.assertEqual(by_id[first["agent"]["id"]]["status"], "online")
        self.assertEqual(by_id[second["agent"]["id"]]["status"], "offline")

    def test_heartbeat_checks_token_ownership(self):
        first = self.claim(name="甲")
        second = self.claim(name="乙")
        self.assert_error(
            "unauthorized", 401,
            self.store.heartbeat, first["agent"]["id"], second["token"])
        self.assert_error(
            "unauthorized", 401,
            self.store.heartbeat, first["agent"]["id"], "ext-tok-bad")
        self.assert_error(
            "unauthorized", 401,
            self.store.heartbeat, "ext-agt-000000000000", first["token"])

    def test_list_agents_excludes_removed_and_counts_pending(self):
        first = self.claim(name="甲")
        second = self.claim(name="乙")
        aid1 = first["agent"]["id"]
        aid2 = second["agent"]["id"]
        t1 = self.store.create_task(aid1, {"prompt": "one"})["task"]
        self.store.create_task(aid1, {"prompt": "two"})
        self.store.create_task(aid2, {"prompt": "three"})
        self.store.claim_task(aid1, first["token"], t1["id"])
        agents = {row["id"]: row for row in
                  self.store.list_agents()["agents"]}
        self.assertEqual(agents[aid1]["pendingTasks"], 2)
        self.assertEqual(agents[aid2]["pendingTasks"], 1)
        self.assertIn("lastSeenAt", agents[aid1])
        self.assertEqual(agents[aid1]["status"], "online")

        self.store.remove_agent(aid1)
        agents = self.store.list_agents()["agents"]
        self.assertEqual([row["id"] for row in agents], [aid2])
        self.assert_error(
            "unauthorized", 401, self.store.authenticate, first["token"])
        self.assert_error(
            "unauthorized", 401,
            self.store.heartbeat, aid1, first["token"])


class TaskLifecycleTest(ExternalAgentStoreBase):
    def setUp(self):
        super().setUp()
        claimed = self.claim(name="执行者")
        self.agent = claimed["agent"]
        self.token = claimed["token"]
        self.aid = self.agent["id"]

    def test_create_task_validation_and_title_fallback(self):
        fallback = self.store.create_task(self.aid, {
            "title": "   ",
            "prompt": " 第一行标题\n第二行内容 ",
        })["task"]
        self.assertRegex(fallback["id"], TASK_ID_RE)
        self.assertEqual(fallback["title"], "第一行标题")
        self.assertEqual(fallback["prompt"], "第一行标题\n第二行内容")
        self.assertEqual(fallback["status"], "queued")
        self.assertEqual(fallback["claimedAt"], "")
        self.assertEqual(fallback["completedAt"], "")
        self.assertIsNone(fallback["result"])
        self.assertEqual(fallback["acknowledgedAt"], "")

        long_line = "L" * 100
        fallback2 = self.store.create_task(
            self.aid, {"prompt": long_line + "\nmore"})["task"]
        self.assertEqual(fallback2["title"], "L" * 60)

        explicit = self.store.create_task(self.aid, {
            "title": "  自定义标题 ", "prompt": "正文"})["task"]
        self.assertEqual(explicit["title"], "自定义标题")

        self.assert_error(
            "agent_not_found", 404,
            self.store.create_task, "ext-agt-000000000000",
            {"prompt": "hello"})
        the_errors = [
            ("invalid_prompt", 400, {"prompt": "   "}),
            ("invalid_prompt", 400, {}),
            ("prompt_too_long", 400, {"prompt": "p" * 8001}),
            ("invalid_title", 400, {"title": "t" * 121, "prompt": "hi"}),
        ]
        for code, status, body in the_errors:
            self.assert_error(
                code, status, self.store.create_task, self.aid, body)
        self.store.create_task(
            self.aid, {"title": "t" * 120, "prompt": "p" * 8000})

        self.store.remove_agent(self.aid)
        self.assert_error(
            "agent_not_found", 404,
            self.store.create_task, self.aid, {"prompt": "after remove"})

    def test_task_limit_blocks_dispatch_until_slot_frees(self):
        created = [
            self.store.create_task(self.aid, {"prompt": "task %d" % i})["task"]
            for i in range(50)
        ]
        err = self.assert_error(
            "task_limit", 409,
            self.store.create_task, self.aid, {"prompt": "overflow"})
        self.assertIn("上限", str(err))
        first = created[0]
        self.store.claim_task(self.aid, self.token, first["id"])
        self.store.submit_result(
            self.aid, self.token, first["id"],
            {"ok": True, "output": "done", "exitCode": 0, "durationMs": 1})
        self.store.create_task(self.aid, {"prompt": "after free"})

    def test_poll_and_claim_idempotent(self):
        other = self.claim(name="另一个人")
        tasks = [
            self.store.create_task(self.aid, {"prompt": "p%d" % i})["task"]
            for i in range(7)
        ]
        polled = self.store.poll_tasks(self.aid, self.token)
        self.assertTrue(polled["ok"])
        self.assertEqual(len(polled["tasks"]), 5)
        self.assertEqual(
            [row["id"] for row in polled["tasks"]],
            [row["id"] for row in tasks[:5]])
        self.assertEqual(set(polled["tasks"][0].keys()), {
            "id", "title", "prompt", "createdAt"})
        # Another agent cannot see these queued tasks.
        other_poll = self.store.poll_tasks(
            other["agent"]["id"], other["token"])
        self.assertEqual(other_poll["tasks"], [])
        # Wrong token or mismatched agent id is rejected.
        self.assert_error(
            "unauthorized", 401,
            self.store.poll_tasks, self.aid, other["token"])
        self.assert_error(
            "unauthorized", 401,
            self.store.poll_tasks, self.aid, "bogus")

        task_id = tasks[0]["id"]
        claimed = self.store.claim_task(self.aid, self.token, task_id)
        self.assertTrue(claimed["ok"])
        self.assertEqual(set(claimed["task"].keys()),
                         {"id", "title", "prompt"})
        self.assertEqual(claimed["task"]["id"], task_id)
        listed = {row["id"]: row for row in
                  self.store.list_tasks(self.aid, limit=100)["tasks"]}
        self.assertEqual(listed[task_id]["status"], "running")
        claimed_at = listed[task_id]["claimedAt"]
        self.assertTrue(claimed_at)

        self.clock.advance(5)
        again = self.store.claim_task(self.aid, self.token, task_id)
        self.assertEqual(again["task"]["id"], task_id)
        listed = {row["id"]: row for row in
                  self.store.list_tasks(self.aid, limit=100)["tasks"]}
        self.assertEqual(listed[task_id]["claimedAt"], claimed_at)

        # Second poll only returns remaining queued tasks.
        polled2 = self.store.poll_tasks(self.aid, self.token)
        self.assertEqual(len(polled2["tasks"]), 5)
        self.assertNotIn(task_id, [row["id"] for row in polled2["tasks"]])
        self.assertEqual(polled2["tasks"][0]["id"], tasks[1]["id"])

        self.assert_error(
            "task_not_found", 404,
            self.store.claim_task, other["agent"]["id"], other["token"],
            task_id)
        self.assert_error(
            "task_not_found", 404,
            self.store.claim_task, self.aid, self.token,
            "ext-task-000000000000")

        self.store.submit_result(
            self.aid, self.token, task_id,
            {"ok": True, "output": "ok", "exitCode": 0, "durationMs": 1})
        self.assert_error(
            "task_not_queued", 409,
            self.store.claim_task, self.aid, self.token, task_id)

    def test_submit_result_status_truncation_and_errors(self):
        queued = self.store.create_task(
            self.aid, {"prompt": "never claimed"})["task"]
        self.assert_error(
            "task_not_running", 409,
            self.store.submit_result, self.aid, self.token, queued["id"],
            {"ok": True, "output": "", "exitCode": 0, "durationMs": 0})

        task = self.store.create_task(
            self.aid, {"title": "跑任务", "prompt": "do it"})["task"]
        self.store.claim_task(self.aid, self.token, task["id"])
        big_output = "start-" + ("x" * 25000) + "-end"
        result = self.store.submit_result(self.aid, self.token, task["id"], {
            "ok": True,
            "output": big_output,
            "exitCode": 0,
            "durationMs": 12,
        })
        self.assertTrue(result["ok"])
        done = result["task"]
        self.assertEqual(done["status"], "completed")
        self.assertTrue(done["completedAt"])
        self.assertEqual(len(done["result"]["output"]), 20000)
        self.assertTrue(done["result"]["output"].endswith("-end"))
        self.assertFalse(done["result"]["output"].startswith("start-"))
        self.assertEqual(done["result"]["ok"], True)
        self.assertEqual(done["result"]["exitCode"], 0)
        self.assertEqual(done["result"]["durationMs"], 12)

        self.assert_error(
            "task_not_running", 409,
            self.store.submit_result, self.aid, self.token, task["id"],
            {"ok": True, "output": "again", "exitCode": 0, "durationMs": 0})

        failed_task = self.store.create_task(
            self.aid, {"prompt": "fail"})["task"]
        self.store.claim_task(self.aid, self.token, failed_task["id"])
        failed = self.store.submit_result(
            self.aid, self.token, failed_task["id"], {
                "ok": False, "output": "boom", "exitCode": 3,
                "durationMs": 7})
        self.assertEqual(failed["task"]["status"], "failed")
        self.assertEqual(failed["task"]["result"], {
            "ok": False, "output": "boom", "exitCode": 3, "durationMs": 7})

        other = self.claim(name="别人")
        other_task = self.store.create_task(
            other["agent"]["id"], {"prompt": "theirs"})["task"]
        self.store.claim_task(
            other["agent"]["id"], other["token"], other_task["id"])
        self.assert_error(
            "task_not_found", 404,
            self.store.submit_result, self.aid, self.token, other_task["id"],
            {"ok": True, "output": "x", "exitCode": 0, "durationMs": 0})
        self.assert_error(
            "unauthorized", 401,
            self.store.submit_result, self.aid, other["token"],
            failed_task["id"],
            {"ok": True, "output": "x", "exitCode": 0, "durationMs": 0})

    def test_list_tasks_order_filter_and_limit(self):
        other = self.claim(name="别人")
        first = self.store.create_task(
            self.aid, {"title": "一", "prompt": "1"})["task"]
        self.clock.advance(1)
        second = self.store.create_task(
            self.aid, {"title": "二", "prompt": "2"})["task"]
        self.clock.advance(1)
        third = self.store.create_task(
            other["agent"]["id"], {"title": "三", "prompt": "3"})["task"]
        self.clock.advance(1)
        fourth = self.store.create_task(
            self.aid, {"title": "四", "prompt": "4"})["task"]

        all_tasks = self.store.list_tasks()["tasks"]
        self.assertEqual(
            [row["id"] for row in all_tasks],
            [fourth["id"], third["id"], second["id"], first["id"]])
        mine = self.store.list_tasks(self.aid)["tasks"]
        self.assertEqual(
            [row["id"] for row in mine],
            [fourth["id"], second["id"], first["id"]])
        limited = self.store.list_tasks(limit=2)["tasks"]
        self.assertEqual(
            [row["id"] for row in limited],
            [fourth["id"], third["id"]])
        self.assertEqual(len(self.store.list_tasks(limit=0)["tasks"]), 1)
        self.assertEqual(len(self.store.list_tasks(limit=500)["tasks"]), 4)

    def test_ack_task(self):
        task = self.store.create_task(
            self.aid, {"prompt": "ack me"})["task"]
        self.store.claim_task(self.aid, self.token, task["id"])
        self.store.submit_result(self.aid, self.token, task["id"], {
            "ok": True, "output": "done", "exitCode": 0, "durationMs": 1})
        acked = self.store.ack_task(task["id"])["task"]
        self.assertTrue(acked["acknowledgedAt"])
        again = self.store.ack_task(task["id"])["task"]
        self.assertEqual(again["acknowledgedAt"], acked["acknowledgedAt"])
        self.assert_error(
            "task_not_found", 404, self.store.ack_task,
            "ext-task-000000000000")


class RemoveAndPendingResultsTest(ExternalAgentStoreBase):
    def test_remove_agent_fails_active_tasks_and_blocks_auth(self):
        claimed = self.claim(name="将被移除")
        aid, token = claimed["agent"]["id"], claimed["token"]
        queued = self.store.create_task(aid, {"prompt": "queued"})["task"]
        running = self.store.create_task(aid, {"prompt": "running"})["task"]
        finished = self.store.create_task(aid, {"prompt": "finished"})["task"]
        self.store.claim_task(aid, token, running["id"])
        self.store.claim_task(aid, token, finished["id"])
        self.store.submit_result(aid, token, finished["id"], {
            "ok": True, "output": "kept", "exitCode": 0, "durationMs": 3})
        self.clock.advance(10)
        removed = self.store.remove_agent(aid)
        self.assertEqual(removed, {"ok": True, "removed": aid})

        tasks = {row["id"]: row for row in
                 self.store.list_tasks(limit=10)["tasks"]}
        for task_id in (queued["id"], running["id"]):
            row = tasks[task_id]
            self.assertEqual(row["status"], "failed")
            self.assertEqual(row["result"], {
                "ok": False,
                "output": "外部 Agent 已被移除",
                "exitCode": -1,
                "durationMs": 0,
            })
            self.assertTrue(row["completedAt"])
        self.assertEqual(tasks[finished["id"]]["status"], "completed")
        self.assertEqual(tasks[finished["id"]]["result"]["output"], "kept")

        self.assertEqual(self.store.list_agents()["agents"], [])
        self.assert_error(
            "unauthorized", 401, self.store.authenticate, token)
        self.assert_error(
            "unauthorized", 401, self.store.heartbeat, aid, token)
        self.assert_error(
            "unauthorized", 401, self.store.poll_tasks, aid, token)
        self.assert_error(
            "agent_not_found", 404, self.store.remove_agent, aid)
        self.assert_error(
            "agent_not_found", 404, self.store.remove_agent,
            "ext-agt-000000000000")

    def test_pending_results_only_unacked_terminal_tasks(self):
        claimed = self.claim(name="执行者")
        aid, token = claimed["agent"]["id"], claimed["token"]

        def finish(output, ok):
            task = self.store.create_task(
                aid, {"title": output, "prompt": output})["task"]
            self.store.claim_task(aid, token, task["id"])
            self.clock.advance(1)
            self.store.submit_result(aid, token, task["id"], {
                "ok": ok, "output": output, "exitCode": 0, "durationMs": 1})
            return task

        completed = finish("已完成", True)
        failed = finish("已失败", False)
        acked = finish("已确认", True)
        self.store.ack_task(acked["id"])
        self.store.create_task(aid, {"prompt": "still queued"})
        running = self.store.create_task(aid, {"prompt": "still running"})["task"]
        self.store.claim_task(aid, token, running["id"])

        pending = self.store.pending_results()
        self.assertEqual(
            [row["id"] for row in pending],
            [failed["id"], completed["id"]])
        self.assertEqual(
            {row["status"] for row in pending}, {"completed", "failed"})
        self.assertTrue(all(row["acknowledgedAt"] == "" for row in pending))

        self.store.ack_task(failed["id"])
        self.assertEqual(
            [row["id"] for row in self.store.pending_results()],
            [completed["id"]])
        self.store.ack_task(completed["id"])
        self.assertEqual(self.store.pending_results(), [])

        status = self.store.status()
        self.assertTrue(status["ok"])
        self.assertEqual(status["pendingResults"], 0)
        self.assertEqual(status["queuedTasks"], 1)
        self.assertEqual(status["runningTasks"], 1)


class StorageSafetyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-external-store-")
        self.root = Path(self.tmp.name).resolve()

    def tearDown(self):
        self.tmp.cleanup()

    def test_empty_state_is_safe_and_creates_private_files(self):
        missing = self.root / "nested" / "state"
        store = ExternalAgentStore(missing)
        self.assertEqual(store.list_invites(), {"ok": True, "invites": []})
        self.assertEqual(store.list_agents(), {"ok": True, "agents": []})
        self.assertEqual(store.list_tasks(), {"ok": True, "tasks": []})
        self.assertEqual(store.pending_results(), [])
        self.assertEqual(store.status()["agents"], 0)

        store.create_invite()
        self.assertTrue(store.path.exists())
        self.assertEqual(stat.S_IMODE(store.path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(missing.stat().st_mode), 0o700)
        payload = json.loads(store.path.read_text(encoding="utf-8"))
        self.assertEqual(set(payload.keys()),
                         {"version", "invites", "agents", "tasks"})
        self.assertEqual(payload["version"], 1)

    def test_corrupt_json_is_backed_up_and_treated_as_empty(self):
        state = self.root / "state"
        state.mkdir(mode=0o700)
        path = state / "external-agents.json"
        corrupt = "{ this is not json"
        path.write_text(corrupt, encoding="utf-8")
        path.chmod(0o600)
        clock = MutableClock()
        store = ExternalAgentStore(state, now=clock)

        self.assertEqual(store.list_agents()["agents"], [])
        backups = list(state.glob("external-agents.json.corrupt-*"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(encoding="utf-8"), corrupt)
        self.assertEqual(stat.S_IMODE(backups[0].stat().st_mode), 0o600)
        self.assertFalse(path.exists())

        invite = store.create_invite()["invite"]
        self.assertRegex(invite["code"], CODE_RE)
        payload = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(payload["version"], 1)
        self.assertEqual(len(payload["invites"]), 1)

    def test_corrupt_non_dict_json_is_quarantined(self):
        state = self.root / "state"
        state.mkdir(mode=0o700)
        path = state / "external-agents.json"
        path.write_text("[]", encoding="utf-8")
        store = ExternalAgentStore(state, now=MutableClock())
        self.assertEqual(store.list_invites()["invites"], [])
        self.assertEqual(
            len(list(state.glob("external-agents.json.corrupt-*"))), 1)

    def test_clock_and_online_window_accept_datetime(self):
        from datetime import datetime, timezone
        state = self.root / "state"
        state.mkdir(mode=0o700)
        store = ExternalAgentStore(
            state,
            now=lambda: datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc))
        invite = store.create_invite()["invite"]
        self.assertEqual(invite["createdAt"], "2026-01-02T03:04:05Z")
        self.assertEqual(invite["expiresAt"], "2026-01-02T03:34:05Z")


class HttpServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-external-http-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.clock = MutableClock()
        self.store = ExternalAgentStore(self.state, now=self.clock)
        self.script = self.root / "join_script.py"
        self.script.write_text(
            '#!/usr/bin/env python3\n'
            'JOIN_BASE = "__AO_JOIN_BASE__"\n'
            'JOIN_CODE = "__AO_JOIN_CODE__"\n',
            encoding="utf-8")
        self.server = ExternalAgentServer(
            self.store, host="127.0.0.1", port=0,
            script_path=self.script)
        host, port = self.server.start()
        self.assertEqual(host, "127.0.0.1")
        self.assertGreater(port, 0)
        self.port = port
        self.base = "http://127.0.0.1:%d" % port
        self.assertEqual(self.server.start(), ("127.0.0.1", port))
        status = self.server.status()
        self.assertTrue(status["running"])
        self.assertEqual(status["port"], port)
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}))

    def tearDown(self):
        self.server.stop()
        self.assertFalse(self.server.running)
        self.tmp.cleanup()

    def request(self, method, path, body=None, token=None, raw_body=None):
        headers = {}
        data = None
        if raw_body is not None:
            data = raw_body
            headers["Content-Type"] = "application/json"
        elif body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif method == "POST":
            data = b""
        if token:
            headers["Authorization"] = "Bearer " + token
        req = urllib.request.Request(
            self.base + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(req, timeout=5) as resp:
                return resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as exc:
            return exc.code, exc.headers, exc.read()

    @staticmethod
    def json_body(raw):
        return json.loads(raw.decode("utf-8"))

    def test_join_script_served_with_base_and_code(self):
        invite = self.store.create_invite()["invite"]
        status, headers, raw = self.request("GET", "/join/" + invite["code"])
        self.assertEqual(status, 200)
        self.assertEqual(
            headers.get("Content-Type"), "text/x-python; charset=utf-8")
        text = raw.decode("utf-8")
        self.assertIn(
            'JOIN_BASE = "http://127.0.0.1:%d"' % self.port, text)
        self.assertIn('JOIN_CODE = "%s"' % invite["code"], text)
        self.assertNotIn("__AO_JOIN_BASE__", text)
        self.assertNotIn("__AO_JOIN_CODE__", text)

    def test_join_error_responses(self):
        status, headers, raw = self.request("GET", "/join/AAAAAAAA")
        self.assertEqual(status, 404)
        self.assertTrue(headers.get("Content-Type").startswith("text/plain"))
        self.assertIn("接入码", raw.decode("utf-8"))

        invite = self.store.create_invite()["invite"]
        self.store.claim_invite(invite["code"], {"name": "已用"})
        status, headers, raw = self.request("GET", "/join/" + invite["code"])
        self.assertEqual(status, 410)
        self.assertTrue(headers.get("Content-Type").startswith("text/plain"))
        self.assertEqual(
            raw.decode("utf-8"),
            "接入码已使用或已过期，请在 Agent Office 重新生成")

        revoked = self.store.create_invite()["invite"]
        self.store.revoke_invite(revoked["id"])
        status, _, raw = self.request("GET", "/join/" + revoked["code"])
        self.assertEqual(status, 410)
        self.assertIn("接入码已使用或已过期", raw.decode("utf-8"))

        expired = self.store.create_invite()["invite"]
        self.clock.advance(1801)
        status, _, raw = self.request("GET", "/join/" + expired["code"])
        self.assertEqual(status, 410)

        fresh = self.store.create_invite()["invite"]
        original = self.server._server.script_path
        self.server._server.script_path = self.root / "missing.py"
        status, _, raw = self.request("GET", "/join/" + fresh["code"])
        self.assertEqual(status, 404)
        self.server._server.script_path = original

    def test_full_http_chain(self):
        invite = self.store.create_invite()["invite"]
        status, headers, raw = self.request("POST", "/api/claim", body={
            "code": invite["code"],
            "name": "HTTP 外部 Agent",
            "note": "来自测试",
            "runtime": "python-connector",
            "skills": ["python"],
        })
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "application/json")
        claimed = self.json_body(raw)
        token = claimed["token"]
        agent_id = claimed["agent"]["id"]
        self.assertRegex(token, TOKEN_RE)
        self.assertEqual(claimed["pollInterval"], 2)
        self.assertEqual(claimed["heartbeatInterval"], 15)
        self.assertEqual(claimed["agent"]["capabilities"], ["python"])

        status, headers, raw = self.request(
            "POST", "/api/heartbeat", token=token)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "application/json")
        beat = self.json_body(raw)
        self.assertEqual(beat["agent"]["id"], agent_id)
        self.assertEqual(beat["agent"]["status"], "online")

        task = self.store.create_task(agent_id, {
            "title": "HTTP 任务", "prompt": "请回复 done"})["task"]

        status, _, raw = self.request("GET", "/api/tasks", token=token)
        self.assertEqual(status, 200)
        listed = self.json_body(raw)
        self.assertEqual(len(listed["tasks"]), 1)
        self.assertEqual(listed["tasks"][0]["id"], task["id"])
        self.assertEqual(
            set(listed["tasks"][0].keys()),
            {"id", "title", "prompt", "createdAt"})

        status, _, raw = self.request(
            "POST", "/api/tasks/%s/claim" % task["id"], token=token)
        self.assertEqual(status, 200)
        claimed_task = self.json_body(raw)
        self.assertEqual(claimed_task["task"], {
            "id": task["id"],
            "title": "HTTP 任务",
            "prompt": "请回复 done",
        })
        status, _, raw = self.request(
            "POST", "/api/tasks/%s/claim" % task["id"], token=token)
        self.assertEqual(status, 200)
        self.assertEqual(self.json_body(raw)["task"]["id"], task["id"])

        self.assertEqual(self.store.poll_tasks(agent_id, token)["tasks"], [])

        status, _, raw = self.request(
            "POST", "/api/tasks/%s/result" % task["id"], token=token,
            body={"ok": True, "output": "done", "exitCode": 0,
                  "durationMs": 9})
        self.assertEqual(status, 200)
        result = self.json_body(raw)
        self.assertEqual(result["task"]["status"], "completed")
        self.assertEqual(result["task"]["result"], {
            "ok": True, "output": "done", "exitCode": 0, "durationMs": 9})

        pending = self.store.pending_results()
        self.assertEqual([row["id"] for row in pending], [task["id"]])
        acked = self.store.ack_task(task["id"])
        self.assertEqual(acked["task"]["id"], task["id"])
        self.assertEqual(self.store.pending_results(), [])

    def test_http_auth_and_error_responses(self):
        status, headers, raw = self.request("GET", "/api/tasks")
        self.assertEqual(status, 401)
        self.assertEqual(headers.get("Content-Type"), "application/json")
        payload = self.json_body(raw)
        self.assertEqual(payload["code"], "unauthorized")
        self.assertIn("error", payload)

        status, _, raw = self.request(
            "GET", "/api/tasks", token="ext-tok-" + "0" * 32)
        self.assertEqual(status, 401)
        self.assertEqual(self.json_body(raw)["code"], "unauthorized")

        status, _, raw = self.request(
            "POST", "/api/heartbeat", token="ext-tok-" + "0" * 32)
        self.assertEqual(status, 401)

        # Invalid JSON on the unauthenticated claim endpoint.
        status, headers, raw = self.request(
            "POST", "/api/claim", raw_body=b"{not json")
        self.assertEqual(status, 400)
        self.assertEqual(headers.get("Content-Type"), "application/json")
        self.assertEqual(self.json_body(raw)["code"], "invalid_json")
        status, _, raw = self.request(
            "POST", "/api/claim", raw_body=b"[]")
        self.assertEqual(status, 400)
        status, _, raw = self.request("POST", "/api/claim", raw_body=b"")
        self.assertEqual(status, 400)

        # Invalid JSON on an authenticated result endpoint.
        claimed = self.store.claim_invite(
            self.store.create_invite()["invite"]["code"],
            {"name": "错误测试"})
        token = claimed["token"]
        status, _, raw = self.request(
            "POST", "/api/tasks/ext-task-000000000000/result",
            token=token, raw_body=b"{broken")
        self.assertEqual(status, 400)
        self.assertEqual(self.json_body(raw)["code"], "invalid_json")

        # Claim errors propagate JSON status/code.
        status, _, raw = self.request(
            "POST", "/api/claim", body={"code": "AAAAAAAA", "name": "x"})
        self.assertEqual(status, 404)
        self.assertEqual(self.json_body(raw)["code"], "invite_not_found")
        status, _, raw = self.request(
            "POST", "/api/claim", body={"code": "AAAAAAAA", "name": ""})
        self.assertEqual(status, 400)
        self.assertEqual(self.json_body(raw)["code"], "invalid_name")

        # Routes outside the contract are JSON 404.
        for method, path in (
            ("GET", "/"),
            ("GET", "/api/claim"),
            ("POST", "/join/AAAAAAAA"),
            ("GET", "/api/tasks/x/other"),
            ("POST", "/api/unknown"),
        ):
            status, headers, raw = self.request(method, path)
            self.assertEqual(status, 404, (method, path))
            self.assertEqual(
                headers.get("Content-Type"), "application/json")
            self.assertEqual(self.json_body(raw)["code"], "not_found")


if __name__ == "__main__":
    unittest.main()
