#!/usr/bin/env python3
"""Tests for ClawChat history import. Standard library only."""
import json
import shutil
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import clawchat_migrate as migrate  # noqa: E402
import missions  # noqa: E402


def make_clawchat_db(path: Path):
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE user_profiles (
            id TEXT PRIMARY KEY, name TEXT, type TEXT, agent_id TEXT
        );
        CREATE TABLE chats (
            chat_id TEXT PRIMARY KEY, type TEXT, title TEXT,
            created_at INTEGER, updated_at INTEGER, last_message_emitted_at INTEGER
        );
        CREATE TABLE messages (
            id TEXT PRIMARY KEY, chat_id TEXT, sender_id TEXT,
            sender_display_name TEXT, emitted_at INTEGER, body_json TEXT,
            revoked INTEGER DEFAULT 0
        );
        CREATE TABLE chat_history_floors (
            chat_id TEXT PRIMARY KEY, cleared_at_or_before INTEGER
        );
        CREATE TABLE local_message_deletions (
            message_id TEXT PRIMARY KEY, chat_id TEXT, deleted_at INTEGER
        );
        """
    )
    conn.executemany(
        "INSERT INTO user_profiles(id,name,type,agent_id) VALUES(?,?,?,?)",
        [
            ("usr_owner", "Boss", "user", ""),
            ("usr_claude", "Claude Code", "agent", "agt_claude"),
            ("usr_codex", "Codex", "agent", "agt_codex"),
        ],
    )
    conn.executemany(
        "INSERT INTO chats(chat_id,type,title,created_at,updated_at,last_message_emitted_at) "
        "VALUES(?,?,?,?,?,?)",
        [
            ("cnv_group", "group", "Demo Group", 1700000000000, 1700000200000, 1700000200000),
            ("cnv_dm", "direct", "", 1700000300000, 1700000400000, 1700000400000),
        ],
    )
    group_messages = [
        ("msg1", "cnv_group", "usr_owner", "usr_owner", 1700000010000,
         json.dumps([{"kind": "text", "text": "开始做演示项目。"}]), 0),
        ("msg2", "cnv_group", "usr_claude", "usr_claude", 1700000020000,
         json.dumps([
             {"kind": "mention", "display": "Boss"},
             {"kind": "text", "text": "收到，我先出方案。"},
             {"kind": "file", "name": "plan.md", "url": "https://example.test/plan.md",
              "mime": "text/markdown", "size": 42},
         ]), 0),
        ("msg3", "cnv_group", "usr_codex", "usr_codex", 1700000030000,
         json.dumps([{"kind": "text", "text": "已复跑 201/201。"}]), 0),
        ("msg4", "cnv_group", "usr_claude", "usr_claude", 1700000040000,
         json.dumps([{"kind": "text", "text": "这条已删除"}]), 0),
    ]
    dm_messages = [
        ("msg5", "cnv_dm", "usr_owner", "usr_owner", 1700000310000,
         json.dumps([{"kind": "text", "text": "在吗？"}]), 0),
        ("msg6", "cnv_dm", "usr_codex", "usr_codex", 1700000320000,
         json.dumps([{"kind": "text", "text": "在。"}]), 0),
    ]
    conn.executemany(
        "INSERT INTO messages(id,chat_id,sender_id,sender_display_name,emitted_at,"
        "body_json,revoked) VALUES(?,?,?,?,?,?,?)",
        group_messages + dm_messages,
    )
    conn.execute(
        "INSERT INTO local_message_deletions(message_id,chat_id,deleted_at) VALUES(?,?,?)",
        ("msg4", "cnv_group", 1700000500000),
    )
    conn.commit()
    conn.close()


class MissionImportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-clawchat-test-"))
        self.store = missions.MissionStore(
            self.tmp / "missions.json", self.tmp / "uploads")
        self.directory = [{
            "id": "cc-usr_claude", "name": "Claude Code", "role": "engineer",
            "titleZh": "Claude Code", "titleEn": "Claude Code",
            "skills": ["edit", "test"], "color": "#7cb7ff",
            "source": "external", "virtual": False, "online": False,
        }]

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_import_is_idempotent_and_preserves_time(self):
        result = self.store.import_conversation({
            "id": "cc-cnv_group",
            "kind": "group",
            "title": "Demo Group",
            "memberIds": ["cc-usr_claude"],
            "createdAt": "2023-11-14T22:13:20Z",
            "updatedAt": "2023-11-14T22:16:40Z",
            "source": "clawchat",
            "ref": "cnv_group",
        }, self.directory)
        self.assertTrue(result["created"])
        conversation_id = result["conversation"]["id"]
        rows = [{
            "id": "cc-msg1",
            "senderId": "boss",
            "senderName": "Boss",
            "senderType": "boss",
            "type": "text",
            "text": "开始做演示项目。",
            "createdAt": "2023-11-14T22:13:30Z",
        }, {
            "id": "cc-msg2",
            "senderId": "cc-usr_claude",
            "senderName": "Claude Code",
            "senderType": "agent",
            "type": "text",
            "text": "@Boss 收到。",
            "createdAt": "2023-11-14T22:13:40Z",
        }]
        first = self.store.import_messages(conversation_id, rows)
        second = self.store.import_messages(conversation_id, rows)
        self.assertEqual(first["imported"], 2)
        self.assertEqual(second["imported"], 0)
        self.assertEqual(second["skipped"], 2)
        messages = self.store.list_messages(conversation_id)
        self.assertEqual([m["text"] for m in messages],
                         ["开始做演示项目。", "@Boss 收到。"])
        self.assertEqual(messages[0]["createdAt"], "2023-11-14T22:13:30Z")
        conversation = self.store.find_conversation(conversation_id)
        self.assertEqual(conversation["updatedAt"], "2023-11-14T22:13:40Z")
        self.assertEqual(conversation["readSeq"], first["lastSeq"])
        self.assertEqual(conversation["imported"]["source"], "clawchat")
        public = self.store.public_conversation(conversation)
        self.assertFalse(public["localReply"])

    def test_assistant_message_has_its_own_identity(self):
        result = self.store.import_conversation({
            "id": "cc-cnv_group", "kind": "group", "title": "Demo Group",
            "memberIds": ["cc-usr_claude"], "source": "clawchat",
            "ref": "cnv_group",
        }, self.directory)
        conversation_id = result["conversation"]["id"]
        message = self.store.post_assistant_message(
            conversation_id, "我是本地助手，不代表 Claude Code。",
            provider="nvidia", model="test-model")
        self.assertEqual(message["senderId"], "local-assistant")
        self.assertEqual(message["senderType"], "assistant")
        self.assertIn("本地助手", message["senderName"])
        self.assertTrue(message["meta"]["localAssistant"])
        self.assertEqual(message["meta"]["provider"], "nvidia")
        self.assertEqual(len(self.store.list_messages(conversation_id)), 1)

    def test_duplicate_conversation_is_not_recreated(self):
        body = {
            "id": "cc-cnv_group", "kind": "group", "title": "Demo Group",
            "memberIds": [], "source": "clawchat", "ref": "cnv_group",
        }
        self.assertTrue(self.store.import_conversation(body, self.directory)["created"])
        self.assertFalse(self.store.import_conversation(body, self.directory)["created"])
        self.assertEqual(len(self.store.data["conversations"]), 1)


class PlanTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-clawchat-plan-"))
        self.db = self.tmp / "messages.sqlite"
        make_clawchat_db(self.db)
        (self.tmp / "local_agents.json").write_text(json.dumps({"version": 1, "bindings": []}), "utf-8")
        self.old_dir = migrate.CLAWCHAT_DIR
        migrate.CLAWCHAT_DIR = self.tmp

    def tearDown(self):
        migrate.CLAWCHAT_DIR = self.old_dir
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_plan_maps_chats_agents_and_blocks(self):
        conn = migrate.open_database(self.db)
        try:
            plan = migrate.build_plan(conn)
        finally:
            conn.close()
        self.assertEqual(plan["owner"]["id"], "usr_owner")
        self.assertEqual(len(plan["conversations"]), 2)
        self.assertEqual(len(plan["agents"]), 2)
        group = next(c for c in plan["conversations"] if c["kind"] == "group")
        self.assertEqual(group["title"], "Demo Group")
        self.assertEqual(group["memberIds"], ["cc-usr_claude", "cc-usr_codex"])
        dm = next(c for c in plan["conversations"] if c["kind"] == "direct")
        self.assertEqual(dm["title"], "私聊 · Codex")
        self.assertEqual(len(plan["messages"]), 5)
        claude = next(m for m in plan["messages"] if m["id"] == "cc-msg2")
        self.assertIn("@Boss", claude["text"])
        self.assertIn("plan.md", claude["text"])
        self.assertEqual(claude["meta"]["attachments"][0]["kind"], "file")
        self.assertEqual(claude["createdAt"], "2023-11-14T22:13:40Z")
        owner = next(m for m in plan["messages"] if m["id"] == "cc-msg1")
        self.assertEqual(owner["senderType"], "boss")
        self.assertEqual(owner["senderName"], "Boss")
        self.assertNotIn("cc-msg4", [m["id"] for m in plan["messages"]])


if __name__ == "__main__":
    unittest.main()
