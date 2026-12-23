#!/usr/bin/env python3
"""Tests for AI colleagues (bots.py) and its workbench routes."""
from __future__ import annotations

import datetime
import json
import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import bots  # noqa: E402
import extension_runtime  # noqa: E402
import extensions  # noqa: E402
import mcp_runtime  # noqa: E402


def file_mode(path):
    return stat.S_IMODE(os.stat(str(path)).st_mode)


class Clock:
    def __init__(self):
        self.current = datetime.datetime(
            2026, 12, 23, 0, 0, 0, tzinfo=datetime.timezone.utc)

    def __call__(self):
        self.current += datetime.timedelta(seconds=1)
        return self.current.strftime("%Y-%m-%dT%H:%M:%SZ")


class FakeAutomations:
    def __init__(self):
        self.automations = {}
        self.runs = {}
        self.fail_runs = set()
        self.calls = []
        self.delete_calls = 0

    def add_automation(self, automation_id, name=None, runs=None):
        self.automations[automation_id] = {
            "id": automation_id,
            "name": name or automation_id,
        }
        self.runs[automation_id] = list(runs or [])

    def get_automation(self, automation_id):
        self.calls.append(("get_automation", automation_id))
        if automation_id not in self.automations:
            raise RuntimeError("automation not found")
        return {"automation": dict(self.automations[automation_id])}

    def list_runs(self, automation_id="", limit=50):
        self.calls.append(("list_runs", automation_id, limit))
        if automation_id in self.fail_runs:
            raise RuntimeError("boom")
        rows = sorted(
            self.runs.get(automation_id, []),
            key=lambda row: row.get("createdAt") or "",
            reverse=True)
        return {"runs": rows[:limit], "total": len(rows)}

    def delete_automation(self, automation_id):
        self.delete_calls += 1
        raise AssertionError("delete_automation must never be called")


def make_run(run_id, automation_id, created_at, **extra):
    row = {
        "id": run_id,
        "automationId": automation_id,
        "automationName": automation_id,
        "trigger": "interval",
        "status": "succeeded",
        "actionType": "create_run",
        "result": {"ok": True},
        "error": "",
        "createdAt": created_at,
        "finishedAt": created_at,
    }
    row.update(extra)
    return row


class BotStoreTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-bots-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.clock = Clock()
        self.store = bots.BotStore(self.state, now=self.clock)

    def tearDown(self):
        self.tmp.cleanup()

    def create(self, **overrides):
        body = {"name": "修 CI 的同事", "purpose": "负责修复 CI 流水线"}
        body.update(overrides)
        return self.store.create_bot(body)["bot"]


class TemplateTest(unittest.TestCase):
    def test_templates_shape_and_order(self):
        rows = bots.BOT_TEMPLATES
        self.assertEqual(len(rows), 8)
        self.assertEqual(
            [row["id"] for row in rows],
            ["fix-ci", "release", "watch", "research", "daily-brief",
             "review", "tests", "docs"])
        self.assertEqual(
            [row["name"] for row in rows],
            ["修 CI", "发布", "巡检", "调研", "每日简报", "审阅",
             "补测试", "文档"])
        for row in rows:
            self.assertEqual(
                set(row.keys()), {"id", "name", "description", "purpose",
                                  "soul"})
            self.assertTrue(row["description"].strip())
            self.assertNotIn("\n", row["description"])
            self.assertGreaterEqual(len(row["purpose"]), 1)
            self.assertLessEqual(len(row["purpose"]), 500)
            self.assertTrue(row["soul"].startswith("# SOUL"))
            self.assertIn("\n", row["soul"])
            self.assertIn("职责", row["soul"])
            self.assertIn("原则", row["soul"])
            self.assertIn("边界", row["soul"])
            self.assertGreaterEqual(len(row["soul"].strip()), 40)
        self.assertEqual(len({row["id"] for row in rows}), 8)

    def test_templates_returns_deep_copy(self):
        copy_one = bots.BotStore.templates()
        copy_one[0]["name"] = "被篡改"
        copy_one.append({"id": "fake"})
        again = bots.BotStore.templates()
        self.assertEqual(again[0]["name"], "修 CI")
        self.assertEqual(len(again), 8)


class BotStoreCreateTest(BotStoreTestBase):
    def test_create_defaults_and_files(self):
        bot = self.create()
        self.assertRegex(bot["id"], bots.BOT_ID_RE)
        self.assertEqual(bot["name"], "修 CI 的同事")
        self.assertEqual(bot["purpose"], "负责修复 CI 流水线")
        self.assertEqual(bot["avatar"], "")
        self.assertEqual(bot["templateId"], "")
        self.assertEqual(bot["workspaceId"], "")
        self.assertEqual(bot["agentKind"], "claude")
        self.assertEqual(bot["model"], "")
        self.assertEqual(bot["permissionMode"], "auto-edits")
        self.assertEqual(bot["automationIds"], [])
        self.assertEqual(bot["soul"], "")
        self.assertEqual(bot["memory"], "")
        self.assertEqual(bot["soulFile"], "bots/%s/SOUL.md" % bot["id"])
        self.assertEqual(bot["memoryFile"], "bots/%s/MEMORY.md" % bot["id"])
        self.assertTrue(bot["enabled"])
        self.assertEqual(bot["disabledAt"], "")
        self.assertTrue(bot["createdAt"])
        self.assertEqual(bot["createdAt"], bot["updatedAt"])

        bot_dir = self.state / "bots" / bot["id"]
        soul_path = bot_dir / "SOUL.md"
        memory_path = bot_dir / "MEMORY.md"
        self.assertTrue(soul_path.exists())
        self.assertTrue(memory_path.exists())
        self.assertEqual(file_mode(soul_path), 0o600)
        self.assertEqual(file_mode(memory_path), 0o600)
        self.assertEqual(file_mode(bot_dir), 0o700)
        self.assertEqual(file_mode(self.state / "bots"), 0o700)

        json_path = self.state / "bots.json"
        self.assertEqual(file_mode(json_path), 0o600)
        raw = json_path.read_text(encoding="utf-8")
        self.assertNotIn("soul", raw)
        self.assertNotIn("memory", raw)
        parsed = json.loads(raw)
        self.assertEqual(parsed["version"], 1)
        self.assertEqual(len(parsed["bots"]), 1)
        record = parsed["bots"][0]
        self.assertEqual(
            set(record.keys()),
            {"id", "name", "avatar", "purpose", "templateId", "workspaceId",
             "agentKind", "model", "permissionMode", "automationIds",
             "createdAt", "updatedAt", "disabledAt"})

    def test_create_from_template_soul_and_custom_soul(self):
        bot = self.create(templateId="review")
        template = next(
            row for row in bots.BOT_TEMPLATES if row["id"] == "review")
        self.assertEqual(bot["templateId"], "review")
        self.assertEqual(bot["soul"], template["soul"])
        soul_path = self.state / "bots" / bot["id"] / "SOUL.md"
        self.assertEqual(
            soul_path.read_text(encoding="utf-8"), template["soul"])
        self.assertEqual(file_mode(soul_path), 0o600)
        self.assertEqual(bot["memory"], "")

        custom = self.create(templateId="review", soul="# SOUL\n自定义")
        self.assertEqual(custom["soul"], "# SOUL\n自定义")
        self.assertEqual(
            (self.state / "bots" / custom["id"] / "SOUL.md")
            .read_text(encoding="utf-8"), "# SOUL\n自定义")

        empty_template = self.create(templateId="")
        self.assertEqual(empty_template["templateId"], "")
        self.assertEqual(empty_template["soul"], "")

    def test_create_validation_errors(self):
        cases = [
            ({"purpose": "p"}, "bad_name"),
            ({"name": "", "purpose": "p"}, "bad_name"),
            ({"name": "   ", "purpose": "p"}, "bad_name"),
            ({"name": "x" * 41, "purpose": "p"}, "bad_name"),
            ({"name": 123, "purpose": "p"}, "bad_name"),
            ({"name": "n"}, "bad_purpose"),
            ({"name": "n", "purpose": ""}, "bad_purpose"),
            ({"name": "n", "purpose": "x" * 501}, "bad_purpose"),
            ({"name": "n", "purpose": "p", "avatar": "x" * 9},
             "bad_avatar"),
            ({"name": "n", "purpose": "p", "templateId": "nope"},
             "bad_template"),
            ({"name": "n", "purpose": "p", "agentKind": "gpt"},
             "bad_agent"),
            ({"name": "n", "purpose": "p", "permissionMode": "yolo"},
             "bad_permission_mode"),
            ({"name": "n", "purpose": "p", "model": "m" * 61},
             "bad_model"),
            ({"name": "n", "purpose": "p", "workspaceId": "w" * 121},
             "bad_workspace"),
            ({"name": "n", "purpose": "p", "soul": "s" * 20001},
             "soul_too_large"),
        ]
        for body, code in cases:
            with self.subTest(code=code, body=body):
                with self.assertRaises(bots.BotError) as ctx:
                    self.store.create_bot(body)
                self.assertEqual(ctx.exception.code, code)
                self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(self.store.list_bots()["count"], 0)

    def test_create_too_many_bots(self):
        with mock.patch.object(bots, "MAX_BOTS", 1):
            self.create()
            with self.assertRaises(bots.BotError) as ctx:
                self.create()
        self.assertEqual(ctx.exception.code, "too_many_bots")
        self.assertEqual(ctx.exception.status, 400)

    def test_list_order_and_deep_copy(self):
        first = self.create(name="A", purpose="a")
        second = self.create(name="B", purpose="b")
        third = self.create(name="C", purpose="c")
        listed = self.store.list_bots()
        self.assertEqual(listed["count"], 3)
        self.assertEqual(len(listed["templates"]), 8)
        self.assertEqual(
            [row["id"] for row in listed["bots"]],
            [third["id"], second["id"], first["id"]])
        listed["bots"][0]["automationIds"].append("mutated")
        listed["bots"][0]["name"] = "mutated"
        listed["templates"][0]["name"] = "mutated"
        again = self.store.list_bots()
        self.assertEqual(again["bots"][0]["automationIds"], [])
        self.assertEqual(again["bots"][0]["name"], "C")
        self.assertEqual(again["templates"][0]["name"], "修 CI")
        first_again = self.store.get_bot(first["id"])["bot"]
        first_again["automationIds"].append("mutated")
        self.assertEqual(
            self.store.get_bot(first["id"])["bot"]["automationIds"], [])
        self.assertEqual(listed["bots"][0]["soulFile"],
                         "bots/%s/SOUL.md" % third["id"])

    def test_get_bot_and_ids(self):
        bot = self.create()
        self.assertEqual(self.store.get_bot(bot["id"])["bot"]["id"], bot["id"])
        for bad_id in ("../x", "bot-123", "bot-" + "g" * 12, "", None,
                       "bot-" + "a" * 13, "bots/" + bot["id"]):
            with self.subTest(bad_id=bad_id):
                with self.assertRaises(bots.BotError) as ctx:
                    self.store.get_bot(bad_id)
                self.assertEqual(ctx.exception.code, "not_found")
                self.assertEqual(ctx.exception.status, 404)
        with self.assertRaises(bots.BotError) as ctx:
            self.store.get_bot("bot-000000000000")
        self.assertEqual(ctx.exception.status, 404)

    def test_files_are_source_of_truth(self):
        bot = self.create(templateId="docs")
        bot_dir = self.state / "bots" / bot["id"]
        (bot_dir / "SOUL.md").write_text("# SOUL\n磁盘上的新 SOUL",
                                         encoding="utf-8")
        (bot_dir / "MEMORY.md").write_text("磁盘上的记忆", encoding="utf-8")
        loaded = self.store.get_bot(bot["id"])["bot"]
        self.assertEqual(loaded["soul"], "# SOUL\n磁盘上的新 SOUL")
        self.assertEqual(loaded["memory"], "磁盘上的记忆")
        (bot_dir / "SOUL.md").unlink()
        (bot_dir / "MEMORY.md").unlink()
        missing = self.store.get_bot(bot["id"])["bot"]
        self.assertEqual(missing["soul"], "")
        self.assertEqual(missing["memory"], "")


class BotStoreUpdateTest(BotStoreTestBase):
    def test_update_fields_soul_and_updated_at(self):
        bot = self.create(templateId="docs")
        old_updated = bot["updatedAt"]
        fake = FakeAutomations()
        fake.add_automation("auto-1")
        self.store.automations = fake
        self.store.bind_automation(bot["id"], {"automationId": "auto-1"})

        updated = self.store.update_bot(bot["id"], {
            "name": "新名字",
            "avatar": "🤖",
            "purpose": "新的用途说明",
            "workspaceId": "ws-1",
            "agentKind": "codex",
            "model": "gpt-5",
            "permissionMode": "auto",
            "soul": "# SOUL\n更新后的灵魂",
            "templateId": "fix-ci",
            "automationIds": ["auto-hack"],
        })["bot"]
        self.assertEqual(updated["name"], "新名字")
        self.assertEqual(updated["avatar"], "🤖")
        self.assertEqual(updated["purpose"], "新的用途说明")
        self.assertEqual(updated["workspaceId"], "ws-1")
        self.assertEqual(updated["agentKind"], "codex")
        self.assertEqual(updated["model"], "gpt-5")
        self.assertEqual(updated["permissionMode"], "auto")
        self.assertEqual(updated["soul"], "# SOUL\n更新后的灵魂")
        self.assertEqual(updated["templateId"], "docs")
        self.assertEqual(updated["automationIds"], ["auto-1"])
        self.assertEqual(updated["createdAt"], bot["createdAt"])
        self.assertNotEqual(updated["updatedAt"], old_updated)
        self.assertEqual(updated["updatedAt"], self.clock.current.strftime(
            "%Y-%m-%dT%H:%M:%SZ"))
        soul_path = self.state / "bots" / bot["id"] / "SOUL.md"
        self.assertEqual(
            soul_path.read_text(encoding="utf-8"), "# SOUL\n更新后的灵魂")
        self.assertEqual(file_mode(soul_path), 0o600)

    def test_update_validation_and_missing(self):
        bot = self.create()
        soul_path = self.state / "bots" / bot["id"] / "SOUL.md"
        soul_path.write_text("orig", encoding="utf-8")
        cases = [
            ({"name": ""}, "bad_name"),
            ({"purpose": "p" * 501}, "bad_purpose"),
            ({"avatar": "x" * 9}, "bad_avatar"),
            ({"agentKind": "bad"}, "bad_agent"),
            ({"permissionMode": "bad"}, "bad_permission_mode"),
            ({"model": "m" * 61}, "bad_model"),
            ({"workspaceId": "w" * 121}, "bad_workspace"),
            ({"soul": "s" * 20001}, "soul_too_large"),
        ]
        for body, code in cases:
            with self.subTest(code=code):
                with self.assertRaises(bots.BotError) as ctx:
                    self.store.update_bot(bot["id"], body)
                self.assertEqual(ctx.exception.code, code)
        self.assertEqual(soul_path.read_text(encoding="utf-8"), "orig")
        with self.assertRaises(bots.BotError) as ctx:
            self.store.update_bot("bot-000000000000", {"name": "x"})
        self.assertEqual(ctx.exception.code, "not_found")
        with self.assertRaises(bots.BotError) as ctx:
            self.store.update_bot("../x", {"name": "x"})
        self.assertEqual(ctx.exception.status, 404)

    def test_disable_enable_idempotent(self):
        bot = self.create()
        disabled = self.store.disable_bot(bot["id"])["bot"]
        self.assertFalse(disabled["enabled"])
        self.assertTrue(disabled["disabledAt"])
        first_disabled_at = disabled["disabledAt"]
        again = self.store.disable_bot(bot["id"])["bot"]
        self.assertFalse(again["enabled"])
        self.assertEqual(again["disabledAt"], first_disabled_at)
        self.assertEqual(again["updatedAt"], disabled["updatedAt"])

        enabled = self.store.enable_bot(bot["id"])["bot"]
        self.assertTrue(enabled["enabled"])
        self.assertEqual(enabled["disabledAt"], "")
        enabled_again = self.store.enable_bot(bot["id"])["bot"]
        self.assertTrue(enabled_again["enabled"])
        self.assertEqual(enabled_again["updatedAt"], enabled["updatedAt"])
        self.assertEqual(enabled_again["disabledAt"], "")

        with self.assertRaises(bots.BotError) as ctx:
            self.store.disable_bot("bot-000000000000")
        self.assertEqual(ctx.exception.status, 404)


class BotStoreMemoryTest(BotStoreTestBase):
    def test_memory_append_overwrite_and_modes(self):
        bot = self.create()
        memory_path = self.state / "bots" / bot["id"] / "MEMORY.md"

        result = self.store.write_memory(
            bot["id"], {"mode": "append", "content": "第一条"})["bot"]
        self.assertEqual(result["memory"], "第一条")
        self.assertEqual(file_mode(memory_path), 0o600)

        result = self.store.write_memory(
            bot["id"], {"mode": "append", "content": "第二条"})["bot"]
        self.assertEqual(result["memory"], "第一条\n第二条")

        result = self.store.write_memory(
            bot["id"], {"mode": "append", "content": ""})["bot"]
        self.assertEqual(result["memory"], "第一条\n第二条")

        result = self.store.write_memory(
            bot["id"], {"mode": "append", "content": None})["bot"]
        self.assertEqual(result["memory"], "第一条\n第二条")

        result = self.store.write_memory(
            bot["id"], {"mode": "overwrite", "content": "全新"})["bot"]
        self.assertEqual(result["memory"], "全新")
        self.assertEqual(memory_path.read_text(encoding="utf-8"), "全新")

        result = self.store.write_memory(
            bot["id"], {"mode": "overwrite", "content": ""})["bot"]
        self.assertEqual(result["memory"], "")

        result = self.store.write_memory(
            bot["id"], {"mode": "append", "content": "回归"})["bot"]
        self.assertEqual(result["memory"], "回归")

        for mode in ("bad", "", None, 123):
            with self.subTest(mode=mode):
                with self.assertRaises(bots.BotError) as ctx:
                    self.store.write_memory(
                        bot["id"], {"mode": mode, "content": "x"})
                self.assertEqual(ctx.exception.code, "bad_memory_mode")

        with self.assertRaises(bots.BotError) as ctx:
            self.store.write_memory(
                "bot-000000000000", {"mode": "append", "content": "x"})
        self.assertEqual(ctx.exception.status, 404)

    def test_memory_too_large_does_not_write(self):
        bot = self.create()
        self.store.write_memory(
            bot["id"], {"mode": "overwrite", "content": "base"})["bot"]
        memory_path = self.state / "bots" / bot["id"] / "MEMORY.md"
        with self.assertRaises(bots.BotError) as ctx:
            self.store.write_memory(
                bot["id"], {"mode": "append", "content": "x" * 20000})
        self.assertEqual(ctx.exception.code, "memory_too_large")
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(memory_path.read_text(encoding="utf-8"), "base")
        self.assertEqual(self.store.get_bot(bot["id"])["bot"]["memory"], "base")

        exact = "x" * 20000
        result = self.store.write_memory(
            bot["id"], {"mode": "overwrite", "content": exact})["bot"]
        self.assertEqual(len(result["memory"]), 20000)
        self.assertEqual(file_mode(memory_path), 0o600)


class BotStoreAutomationTest(BotStoreTestBase):
    def setUp(self):
        super().setUp()
        self.fake = FakeAutomations()
        self.store = bots.BotStore(
            self.state, automations=self.fake, now=self.clock)

    def test_bind_dedupes_and_validates(self):
        bot = self.create()
        self.fake.add_automation("auto-1")
        self.store.bind_automation(bot["id"], {"automationId": "auto-1"})
        self.fake.add_automation("auto-2")
        bound = self.store.bind_automation(
            bot["id"], {"automationId": "auto-2"})["bot"]
        self.assertEqual(bound["automationIds"], ["auto-1", "auto-2"])
        again = self.store.bind_automation(
            bot["id"], {"automationId": "auto-1"})["bot"]
        self.assertEqual(again["automationIds"], ["auto-1", "auto-2"])

        with self.assertRaises(bots.BotError) as ctx:
            self.store.bind_automation(bot["id"], {"automationId": "missing"})
        self.assertEqual(ctx.exception.code, "automation_not_found")
        self.assertEqual(ctx.exception.status, 404)

        for body in ({}, {"automationId": ""}, {"automationId": "  "},
                     {"automationId": 123}, {"automationId": None}):
            with self.subTest(body=body):
                with self.assertRaises(bots.BotError) as ctx:
                    self.store.bind_automation(bot["id"], body)
                self.assertEqual(ctx.exception.code, "bad_automation")
                self.assertEqual(ctx.exception.status, 400)

        with self.assertRaises(bots.BotError) as ctx:
            self.store.bind_automation("bot-000000000000",
                                       {"automationId": "auto-1"})
        self.assertEqual(ctx.exception.status, 404)

    def test_bind_unavailable_and_unbind_idempotent(self):
        bot = self.create()
        no_auto = bots.BotStore(self.state, automations=None, now=self.clock)
        with self.assertRaises(bots.BotError) as ctx:
            no_auto.bind_automation(bot["id"], {"automationId": "auto-1"})
        self.assertEqual(ctx.exception.code, "automations_unavailable")
        self.assertEqual(ctx.exception.status, 503)

        self.fake.add_automation("auto-1")
        self.store.bind_automation(bot["id"], {"automationId": "auto-1"})
        self.fake.calls.clear()
        unbound = no_auto.unbind_automation(
            bot["id"], {"automationId": "auto-1"})["bot"]
        self.assertEqual(unbound["automationIds"], [])
        self.assertEqual(self.fake.calls, [])
        again = no_auto.unbind_automation(
            bot["id"], {"automationId": "auto-1"})["bot"]
        self.assertEqual(again["automationIds"], [])
        with self.assertRaises(bots.BotError) as ctx:
            no_auto.unbind_automation(bot["id"], {"automationId": ""})
        self.assertEqual(ctx.exception.code, "bad_automation")

    def test_list_runs_aggregates_sorted_deduped(self):
        bot = self.create()
        self.fake.add_automation("auto-a")
        self.fake.add_automation("auto-b")
        self.store.bind_automation(bot["id"], {"automationId": "auto-a"})
        self.store.bind_automation(bot["id"], {"automationId": "auto-b"})
        runs_a = [
            make_run("run-a-%02d" % i, "auto-a",
                     "2026-01-01T00:%02d:00Z" % i)
            for i in range(15)
        ]
        runs_b = [
            make_run("run-b-%02d" % i, "auto-b",
                     "2026-01-01T01:%02d:00Z" % i)
            for i in range(15)
        ]
        runs_b.append(make_run("run-dup", "auto-b",
                               "2026-01-01T00:05:00Z"))
        runs_a.append(make_run("run-dup", "auto-a",
                               "2026-01-01T00:05:00Z"))
        self.fake.runs["auto-a"] = runs_a
        self.fake.runs["auto-b"] = runs_b

        result = self.store.list_runs(bot["id"])
        self.assertEqual(result["count"], 20)
        self.assertEqual(len(result["runs"]), 20)
        created = [run["createdAt"] for run in result["runs"]]
        self.assertEqual(created, sorted(created, reverse=True))
        self.assertEqual(result["runs"][0]["id"], "run-b-14")
        ids = [run["id"] for run in result["runs"]]
        self.assertEqual(len(ids), len(set(ids)))

        small = self.store.list_runs(bot["id"], limit=5)
        self.assertEqual(small["count"], 5)
        self.assertEqual(small["runs"][0]["id"], "run-b-14")
        self.assertEqual(len(small["runs"]), 5)

        big = self.store.list_runs(bot["id"], limit=50)
        self.assertEqual(big["count"], 20)
        one = self.store.list_runs(bot["id"], limit=0)
        self.assertEqual(one["count"], 1)
        self.assertEqual(one["runs"][0]["id"], "run-b-14")
        invalid = self.store.list_runs(bot["id"], limit="abc")
        self.assertEqual(invalid["count"], 20)

        # A failing automation is skipped; the other still contributes.
        self.fake.fail_runs.add("auto-a")
        partial = self.store.list_runs(bot["id"], limit=20)
        self.assertEqual(partial["count"], 16)
        self.assertTrue(all(run["automationId"] == "auto-b"
                            for run in partial["runs"]))

    def test_list_runs_empty_missing_and_unavailable(self):
        bot = self.create()
        empty = self.store.list_runs(bot["id"])
        self.assertEqual(empty, {"runs": [], "count": 0})
        with self.assertRaises(bots.BotError) as ctx:
            self.store.list_runs("bot-000000000000")
        self.assertEqual(ctx.exception.status, 404)
        with self.assertRaises(bots.BotError) as ctx:
            self.store.list_runs("../x")
        self.assertEqual(ctx.exception.status, 404)
        no_auto = bots.BotStore(self.state, automations=None, now=self.clock)
        with self.assertRaises(bots.BotError) as ctx:
            no_auto.list_runs(bot["id"])
        self.assertEqual(ctx.exception.code, "automations_unavailable")
        self.assertEqual(ctx.exception.status, 503)

    def test_delete_confirm_files_and_automations_untouched(self):
        bot = self.create(templateId="tests")
        self.fake.add_automation("auto-1")
        self.store.bind_automation(bot["id"], {"automationId": "auto-1"})
        bot_dir = self.state / "bots" / bot["id"]
        self.assertTrue(bot_dir.exists())
        sentinel = self.state / "sentinel.txt"
        sentinel.write_text("keep", encoding="utf-8")

        for body in ({}, {"confirm": False}, {"confirm": 1},
                     {"confirm": "true"}, None):
            with self.subTest(body=body):
                with self.assertRaises(bots.BotError) as ctx:
                    self.store.delete_bot(bot["id"], body)
                self.assertEqual(ctx.exception.code, "confirm_required")
                self.assertEqual(ctx.exception.status, 400)
        self.assertTrue(bot_dir.exists())
        self.assertEqual(self.store.get_bot(bot["id"])["bot"]["id"], bot["id"])

        result = self.store.delete_bot(
            bot["id"], {"confirm": True, "automationIds": ["auto-1"]})
        self.assertEqual(result, {"ok": True, "deleted": bot["id"]})
        self.assertFalse(bot_dir.exists())
        self.assertTrue(sentinel.exists())
        self.assertEqual(self.fake.delete_calls, 0)
        self.assertNotIn("delete_automation",
                         [call[0] for call in self.fake.calls])
        self.assertEqual(self.fake.automations["auto-1"]["id"], "auto-1")
        with self.assertRaises(bots.BotError) as ctx:
            self.store.get_bot(bot["id"])
        self.assertEqual(ctx.exception.status, 404)
        with self.assertRaises(bots.BotError) as ctx:
            self.store.delete_bot(bot["id"], {"confirm": True})
        self.assertEqual(ctx.exception.status, 404)
        with self.assertRaises(bots.BotError) as ctx:
            self.store.delete_bot("../x", {"confirm": True})
        self.assertEqual(ctx.exception.status, 404)
        self.assertTrue(sentinel.exists())

    def test_corrupt_backup_and_reload(self):
        bot = self.create(templateId="watch")
        self.store.write_memory(
            bot["id"], {"mode": "append", "content": "记住这一点"})
        self.fake.add_automation("auto-1")
        self.store.bind_automation(bot["id"], {"automationId": "auto-1"})

        reloaded = bots.BotStore(
            self.state, automations=self.fake, now=self.clock)
        got = reloaded.get_bot(bot["id"])["bot"]
        self.assertEqual(got["templateId"], "watch")
        self.assertEqual(got["memory"], "记住这一点")
        self.assertEqual(got["automationIds"], ["auto-1"])
        self.assertTrue(got["soul"].startswith("# SOUL"))

        json_path = self.state / "bots.json"
        json_path.write_text("{broken json", encoding="utf-8")
        broken = bots.BotStore(self.state, now=self.clock)
        self.assertEqual(broken.list_bots()["bots"], [])
        backups = list(self.state.glob("bots.json.corrupt-*"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(encoding="utf-8"),
                         "{broken json")
        # The store still works after quarantining the corrupt file.
        fresh = broken.create_bot({"name": "新同事", "purpose": "重建"})["bot"]
        self.assertEqual(broken.list_bots()["count"], 1)
        self.assertEqual(
            json.loads(json_path.read_text(encoding="utf-8"))["bots"][0]
            ["id"], fresh["id"])


class FakeHandler:
    def __init__(self):
        self.browser = True
        self.response = None

    def send_json(self, payload, status=200):
        self.response = (payload, status)


class BotRoutesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-bots-routes-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.clock = Clock()
        self.fake = FakeAutomations()
        self.store = extensions.ExtensionStore(self.state,
                                               home_dir=self.home)
        self.runtime = mcp_runtime.McpRuntime(self.state)
        self.ext = extension_runtime.ExtensionRuntime(
            self.state, self.store, runtime=self.runtime,
            automations=self.fake)
        self.ext.bots = bots.BotStore(
            self.state, automations=self.fake, now=self.clock)

    def tearDown(self):
        server = getattr(self.ext, "external_agent_server", None)
        if server is not None:
            try:
                server.stop()
            except Exception:
                pass
        self.tmp.cleanup()

    def call(self, method, path, qs=None, body=None):
        handler = FakeHandler()
        self.ext.handle(
            handler, method, path, qs or {}, body,
            redact=lambda value, _secrets: value)
        return handler.response

    def test_route_crud_memory_bind_runs_delete_flow(self):
        self.fake.add_automation("auto-1")
        self.fake.runs["auto-1"] = [
            make_run("run-1", "auto-1", "2026-01-01T00:01:00Z"),
            make_run("run-2", "auto-1", "2026-01-01T00:02:00Z"),
        ]

        payload, status = self.call("GET", "/extensions/workbench/bots")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["bots"], [])
        self.assertEqual(payload["count"], 0)
        self.assertEqual(len(payload["templates"]), 8)
        self.assertEqual(self.fake.calls, [])

        payload, status = self.call(
            "POST", "/extensions/workbench/bots",
            body={"name": "Review 同事", "purpose": "负责审阅改动",
                  "templateId": "review"})
        self.assertEqual(status, 201)
        self.assertTrue(payload["ok"])
        bot = payload["bot"]
        self.assertEqual(bot["templateId"], "review")
        self.assertTrue(bot["soul"].startswith("# SOUL"))
        self.assertEqual(
            [call[0] for call in self.fake.calls], [])
        bot_id = bot["id"]

        payload, status = self.call(
            "GET", "/extensions/workbench/bots/%s" % bot_id)
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["bot"]["id"], bot_id)

        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/update" % bot_id,
            body={"name": "新 Review 同事", "soul": "# SOUL\n路由更新"})
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["bot"]["name"], "新 Review 同事")
        self.assertEqual(payload["bot"]["soul"], "# SOUL\n路由更新")

        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/memory" % bot_id,
            body={"mode": "append", "content": "记住运行时"})
        self.assertEqual(status, 200)
        self.assertEqual(payload["bot"]["memory"], "记住运行时")

        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/bind-automation" % bot_id,
            body={"automationId": "auto-1"})
        self.assertEqual(status, 200)
        self.assertEqual(payload["bot"]["automationIds"], ["auto-1"])

        payload, status = self.call(
            "GET", "/extensions/workbench/bots/%s/runs" % bot_id,
            qs={"limit": ["1"]})
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["count"], 1)
        self.assertEqual(payload["runs"][0]["id"], "run-2")
        self.assertIn(("list_runs", "auto-1", 1), self.fake.calls)

        payload, status = self.call(
            "GET", "/extensions/workbench/bots/%s/runs" % bot_id,
            qs={"limit": ["abc"]})
        self.assertEqual(status, 200)
        self.assertEqual(payload["count"], 2)
        self.assertIn(("list_runs", "auto-1", 20), self.fake.calls)

        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/disable" % bot_id)
        self.assertEqual(status, 200)
        self.assertFalse(payload["bot"]["enabled"])
        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/enable" % bot_id)
        self.assertEqual(status, 200)
        self.assertTrue(payload["bot"]["enabled"])

        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/unbind-automation" % bot_id,
            body={"automationId": "auto-1"})
        self.assertEqual(status, 200)
        self.assertEqual(payload["bot"]["automationIds"], [])
        payload, status = self.call(
            "GET", "/extensions/workbench/bots/%s/runs" % bot_id)
        self.assertEqual(status, 200)
        self.assertEqual(payload, {"ok": True, "runs": [], "count": 0})

        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/delete" % bot_id,
            body={})
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "confirm_required")
        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/delete" % bot_id,
            body={"confirm": True})
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["deleted"], bot_id)
        self.assertFalse((self.state / "bots" / bot_id).exists())
        payload, status = self.call(
            "GET", "/extensions/workbench/bots/%s" % bot_id)
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "not_found")
        self.assertEqual(self.fake.delete_calls, 0)

    def test_route_405_404_and_invalid_ids(self):
        bot = self.ext.bots.create_bot(
            {"name": "同事", "purpose": "测试"})["bot"]
        bot_id = bot["id"]

        cases_405 = [
            ("PATCH", "/extensions/workbench/bots", None),
            ("DELETE", "/extensions/workbench/bots", None),
            ("POST", "/extensions/workbench/bots/%s" % bot_id, None),
            ("GET", "/extensions/workbench/bots/%s/update" % bot_id, None),
            ("GET", "/extensions/workbench/bots/%s/disable" % bot_id, None),
            ("GET", "/extensions/workbench/bots/%s/memory" % bot_id, None),
            ("GET", "/extensions/workbench/bots/%s/bind-automation" % bot_id,
             None),
            ("POST", "/extensions/workbench/bots/%s/runs" % bot_id, None),
        ]
        for method, path, body in cases_405:
            with self.subTest(method=method, path=path):
                payload, status = self.call(method, path, body=body)
                self.assertEqual(status, 405)
                self.assertEqual(payload["code"], "method_not_allowed")

        cases_404 = [
            ("GET", "/extensions/workbench/bots/not-a-bot", None),
            ("GET", "/extensions/workbench/bots/bot-000000000000", None),
            ("GET", "/extensions/workbench/bots/../x", None),
            ("GET", "/extensions/workbench/bots/%s/unknown" % bot_id, None),
            ("GET", "/extensions/workbench/bots/%s/runs/extra" % bot_id,
             None),
            ("POST", "/extensions/workbench/bots/%s/unknown" % bot_id, None),
            ("POST", "/extensions/workbench/bots/%2e%2e%2fx/update",
             {"name": "x"}),
            ("GET", "/extensions/workbench/bots/" + "a" * 200, None),
        ]
        for method, path, body in cases_404:
            with self.subTest(method=method, path=path):
                payload, status = self.call(method, path, body=body)
                self.assertEqual(status, 404)
                self.assertEqual(payload["code"], "not_found")
        self.assertFalse((self.root / "x").exists())

        # Error codes flow through the BotError handler.
        payload, status = self.call(
            "POST", "/extensions/workbench/bots",
            body={"name": "", "purpose": "p"})
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "bad_name")
        self.assertTrue(payload["error"])

        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/memory" % bot_id,
            body={"mode": "nope", "content": "x"})
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "bad_memory_mode")

    def test_route_bots_unavailable_and_bind_503(self):
        bot = self.ext.bots.create_bot(
            {"name": "同事", "purpose": "测试"})["bot"]
        self.ext.bots.automations = None
        payload, status = self.call(
            "POST", "/extensions/workbench/bots/%s/bind-automation"
            % bot["id"], body={"automationId": "auto-1"})
        self.assertEqual(status, 503)
        self.assertEqual(payload["code"], "automations_unavailable")
        payload, status = self.call(
            "GET", "/extensions/workbench/bots/%s/runs" % bot["id"])
        self.assertEqual(status, 503)
        self.assertEqual(payload["code"], "automations_unavailable")

        self.ext.bots = None
        payload, status = self.call("GET", "/extensions/workbench/bots")
        self.assertEqual(status, 503)
        self.assertEqual(payload["code"], "bots_unavailable")
        self.assertIn("AI 同事", payload["error"])

    def test_route_handles_and_bots_unavailable_on_init_failure(self):
        self.assertTrue(self.ext.handles(
            "GET", "/extensions/workbench/bots"))
        self.assertTrue(self.ext.handles(
            "POST", "/extensions/workbench/bots/bot-0123456789ab/update"))
        with mock.patch.object(
                bots, "BotStore", side_effect=RuntimeError("init boom")):
            ext = extension_runtime.ExtensionRuntime(
                self.state, self.store, runtime=self.runtime)
        try:
            self.assertIsNone(ext.bots)
            handler = FakeHandler()
            ext.handle(handler, "GET", "/extensions/workbench/bots",
                       {}, None, redact=lambda value, _secrets: value)
            payload, status = handler.response
            self.assertEqual(status, 503)
            self.assertEqual(payload["code"], "bots_unavailable")
        finally:
            server = getattr(ext, "external_agent_server", None)
            if server is not None:
                try:
                    server.stop()
                except Exception:
                    pass


if __name__ == "__main__":
    unittest.main()
