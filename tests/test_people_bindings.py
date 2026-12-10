#!/usr/bin/env python3
"""people_bindings 验收测试（Office 原生确认码，无 ClawChat）。

运行：python3 -m unittest -v test_people_bindings
"""
import tempfile
import unittest
from pathlib import Path

import people_bindings as pb


class PeopleBindingsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = pb.connect(Path(self.tmp.name) / "people.db")
        self.shao = pb.create_person(self.conn, "少帅", title="商务")
        self.liu = pb.create_person(self.conn, "刘洋", title="交付")
        self.b_shao = pb.create_binding(self.conn, self.shao["id"], "ext-doubao", "L2")
        self.b_liu = pb.create_binding(self.conn, self.liu["id"], "ext-workbuddy", "L1")
        pb.attach_task(self.conn, "task-1", self.b_shao["id"], role="商务")
        pb.attach_task(self.conn, "task-1", self.b_liu["id"], role="交付")

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    # --- 绑定 ---------------------------------------------------------------
    def test_01_display_name(self):
        self.assertEqual(self.b_shao["display_name"], "少帅 的助手")

    def test_02_invalid_authority(self):
        with self.assertRaises(pb.RuleViolation) as c:
            pb.create_binding(self.conn, self.liu["id"], "ext-qwen", "L9")
        self.assertEqual(c.exception.code, "invalid_authority")

    def test_03_display_name_must_mark_assistant(self):
        with self.assertRaises(pb.RuleViolation) as c:
            pb.create_binding(self.conn, self.liu["id"], "ext-qwen", display_name="刘洋")
        self.assertEqual(c.exception.code, "display_name_must_mark_assistant")

    def test_04_agent_cannot_bind_twice(self):
        with self.assertRaises(pb.RuleViolation) as c:
            pb.create_binding(self.conn, self.liu["id"], "ext-doubao")
        self.assertEqual(c.exception.code, "agent_already_bound")

    def test_05_who(self):
        who = pb.who(self.conn, "task-1")
        self.assertEqual(len(who["members"]), 2)
        self.assertEqual(who["pendingCount"], 0)
        self.assertIn("authorityMeaning", who["members"][0])

    # --- 确认码 -------------------------------------------------------------
    def test_06_pending_blocks_completion(self):
        pb.create_handoff(self.conn, self.b_shao["id"], "task-1", "quote", "最低报价？")
        self.assertEqual(pb.can_complete(self.conn, "task-1"),
                         (False, "pending_handoff:1"))

    def test_07_no_code_rejected(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1", "quote", "报价？")
        pb.issue_code(self.conn, h["id"])
        with self.assertRaises(pb.RuleViolation) as c:
            pb.resolve_handoff(self.conn, h["id"], quote="8 万")
        self.assertEqual(c.exception.code, "confirm_code_required")
        self.assertEqual(pb.list_confirmations(self.conn, "task-1"), [])

    def test_08_bad_code_rejected(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1", "quote", "报价？")
        pb.issue_code(self.conn, h["id"])
        with self.assertRaises(pb.RuleViolation) as c:
            pb.resolve_handoff(self.conn, h["id"], code="WRONG222", quote="8 万")
        self.assertEqual(c.exception.code, "bad_confirm_code")
        self.assertEqual(pb.list_confirmations(self.conn, "task-1"), [])

    def test_09_code_not_issued(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1", "quote", "报价？")
        with self.assertRaises(pb.RuleViolation) as c:
            pb.resolve_handoff(self.conn, h["id"], code="ABCDEFGH")
        self.assertEqual(c.exception.code, "confirm_code_not_issued")

    def test_10_correct_code_confirms_and_releases(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1", "quote", "报价？")
        issued = pb.issue_code(self.conn, h["id"])
        out = pb.resolve_handoff(self.conn, h["id"], code=issued["code"],
                                 quote="最低 8 万，周五前定")
        self.assertEqual(out["method"], "office_code")
        self.assertEqual(pb.can_complete(self.conn, "task-1"), (True, ""))
        confs = pb.list_confirmations(self.conn, "task-1")
        self.assertEqual(len(confs), 1)
        self.assertEqual(confs[0]["quote"], "最低 8 万，周五前定")

    def test_11_code_is_one_time(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1", "quote", "报价？")
        issued = pb.issue_code(self.conn, h["id"])
        pb.resolve_handoff(self.conn, h["id"], code=issued["code"])
        with self.assertRaises(pb.RuleViolation) as c:
            pb.resolve_handoff(self.conn, h["id"], code=issued["code"], quote="再来一次")
        self.assertEqual(c.exception.code, "handoff_not_pending")
        self.assertEqual(len(pb.list_confirmations(self.conn, "task-1")), 1)

    def test_12_code_expired(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1", "quote", "报价？")
        issued = pb.issue_code(self.conn, h["id"], ttl_minutes=-1)
        with self.assertRaises(pb.RuleViolation) as c:
            pb.resolve_handoff(self.conn, h["id"], code=issued["code"])
        self.assertEqual(c.exception.code, "confirm_code_expired")

    def test_13_relayed_requires_who(self):
        h = pb.create_handoff(self.conn, self.b_liu["id"], "task-1", "deliver", "几号能交？")
        with self.assertRaises(pb.RuleViolation) as c:
            pb.resolve_handoff(self.conn, h["id"], relayed=True)
        self.assertEqual(c.exception.code, "relayed_by_required")

    def test_14_relayed_recorded_and_downgraded(self):
        h = pb.create_handoff(self.conn, self.b_liu["id"], "task-1", "deliver", "几号能交？")
        out = pb.resolve_handoff(self.conn, h["id"], relayed=True,
                                 relayed_by="飞哥", quote="刘洋说下周三")
        self.assertEqual(out["method"], "relayed")
        confs = pb.list_confirmations(self.conn, "task-1")
        self.assertEqual(confs[0]["method"], "relayed")
        self.assertEqual(confs[0]["relayed_by"], "飞哥")

    def test_15_expired_handoff_still_blocks(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1",
                              "decide", "能接吗？", ttl_hours=-1)
        n = pb.expire_handoffs(self.conn)
        self.assertEqual(n, 1)
        self.assertEqual(pb.get_handoff(self.conn, h["id"])["status"], "expired")
        self.assertEqual(pb.can_complete(self.conn, "task-1"),
                         (False, "expired_handoff_needs_decision:1"))
        self.assertEqual(pb.who(self.conn, "task-1")["waitingOn"], ["少帅"])

    def test_15b_expired_handoff_cannot_be_confirmed(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1",
                              "decide", "还能接吗？", ttl_hours=-1)
        with self.assertRaises(pb.RuleViolation) as c:
            pb.resolve_handoff(self.conn, h["id"], relayed=True, relayed_by="测试")
        self.assertEqual(c.exception.code, "handoff_expired")
        self.assertEqual(pb.get_handoff(self.conn, h["id"])["status"], "expired")

    def test_15c_can_complete_expires_without_manual_sweep(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1",
                              "decide", "还能接吗？", ttl_hours=-1)
        self.assertEqual(pb.get_handoff(self.conn, h["id"])["status"], "pending")
        ok, reason = pb.can_complete(self.conn, "task-1")
        self.assertFalse(ok)
        self.assertIn("expired_handoff", reason)
        self.assertEqual(pb.get_handoff(self.conn, h["id"])["status"], "expired")

    def test_15d_list_handoffs_expires_without_manual_sweep(self):
        pb.create_handoff(self.conn, self.b_shao["id"], "task-1",
                          "decide", "还能接吗？", ttl_hours=-1)
        rows = pb.list_handoffs(self.conn, "task-1")
        self.assertEqual(rows[0]["status"], "expired")

    def test_16_l0_cannot_request_commitment(self):
        p = pb.create_person(self.conn, "肖东军")
        b = pb.create_binding(self.conn, p["id"], "ext-qwen", "L0")
        with self.assertRaises(pb.RuleViolation) as c:
            pb.create_handoff(self.conn, b["id"], "task-1", "quote", "报价？")
        self.assertEqual(c.exception.code, "authority_l0_cannot_request_commitment")

    def test_17_list_handoffs_hides_code_hash(self):
        h = pb.create_handoff(self.conn, self.b_shao["id"], "task-1", "quote", "报价？")
        pb.issue_code(self.conn, h["id"])
        row = pb.list_handoffs(self.conn, "task-1")[0]
        self.assertNotIn("code_hash", row)
        self.assertNotIn("code_expires", row)
        self.assertEqual(row["person_name"], "少帅")


class SchemaTest(unittest.TestCase):
    def test_18_tables(self):
        self.assertEqual(len(pb.TABLES), 5)
        tmp = tempfile.TemporaryDirectory()
        conn = pb.connect(Path(tmp.name) / "x.db")
        got = {r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        self.assertEqual(got, set(pb.TABLES))
        conn.close()
        tmp.cleanup()


if __name__ == "__main__":
    unittest.main(verbosity=2)
