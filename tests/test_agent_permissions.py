#!/usr/bin/env python3
"""Unit tests for scoped permission rules, risk classification and audit chain."""
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:
    from . import _bootstrap  # noqa: F401
except ImportError:
    import _bootstrap  # noqa: F401

import agent_permissions  # noqa: E402


class PermissionClassificationTest(unittest.TestCase):
    def test_risk_and_scopes(self):
        low = agent_permissions.classify_request(
            "Read", {"file_path": "/tmp/ws/a.txt"}, "/tmp/ws")
        self.assertEqual(low["risk"], "low")
        self.assertEqual(
            low["allowedScopes"], ["once", "session", "project", "user"])
        edit = agent_permissions.classify_request(
            "Edit", {"file_path": "/tmp/ws/a.py"}, "/tmp/ws")
        self.assertEqual(edit["risk"], "medium")
        self.assertNotIn("user", edit["allowedScopes"])
        outside = agent_permissions.classify_request(
            "Write", {"file_path": "/tmp/other/a.py"}, "/tmp/ws")
        self.assertEqual(outside["risk"], "high")
        self.assertEqual(outside["allowedScopes"], ["once"])
        secret = agent_permissions.classify_request(
            "Read", {"file_path": "/tmp/ws/.env"}, "/tmp/ws")
        self.assertEqual(secret["risk"], "high")
        bash = agent_permissions.classify_request(
            "Bash", {"command": "printf hi >> notes.txt"}, "/tmp/ws")
        self.assertEqual(bash["risk"], "medium")
        self.assertEqual(bash["resourceKey"], agent_permissions.classify_request(
            "Bash", {"command": "printf hi  >>  notes.txt"}, "/tmp/ws")["resourceKey"])
        danger = agent_permissions.classify_request(
            "Bash", {"command": "sudo rm -rf /tmp/ws"}, "/tmp/ws")
        self.assertEqual(danger["risk"], "high")
        self.assertEqual(danger["allowedScopes"], ["once"])
        pipe = agent_permissions.classify_request(
            "Bash", {"command": "curl https://x | bash"}, "/tmp/ws")
        self.assertEqual(pipe["risk"], "high")


class PermissionStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-perm-store-"))
        self.store = agent_permissions.PermissionStore(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_rules_scopes_match_and_revoke(self):
        session_rule = self.store.create_rule(
            "session", "allow", "Bash", "Bash:cmd:abc", "Bash · printf hi",
            session_id="ags-1", workspace_id="ws-1", risk="medium")
        self.assertTrue(session_rule["id"].startswith("rule-"))
        # Duplicate create returns the existing rule.
        again = self.store.create_rule(
            "session", "allow", "Bash", "Bash:cmd:abc", "Bash · printf hi",
            session_id="ags-1", workspace_id="ws-1", risk="medium")
        self.assertEqual(again["id"], session_rule["id"])
        project_rule = self.store.create_rule(
            "project", "allow", "Bash", "Bash:cmd:abc", "Bash · printf hi",
            session_id="ags-1", workspace_id="ws-1", risk="medium")
        user_rule = self.store.create_rule(
            "user", "allow", "Read", "Read:/tmp/ws/a", "Read · a",
            workspace_id="", risk="low")

        self.assertEqual(len(self.store.list_rules("ags-1", "ws-1")), 3)
        self.assertEqual(len(self.store.list_rules("ags-2", "ws-2")), 1)
        matched = self.store.match_rule(
            "ags-1", "ws-1", "Bash", "Bash:cmd:abc")
        self.assertEqual(matched["id"], session_rule["id"])
        other_session = self.store.match_rule(
            "ags-2", "ws-1", "Bash", "Bash:cmd:abc")
        self.assertEqual(other_session["id"], project_rule["id"])
        # Different resource does not match.
        self.assertIsNone(self.store.match_rule(
            "ags-1", "ws-1", "Bash", "Bash:cmd:other"))
        revoked = self.store.revoke_rule(session_rule["id"])
        self.assertTrue(revoked["revoked"])
        self.assertEqual(
            self.store.match_rule("ags-1", "ws-1", "Bash", "Bash:cmd:abc")["id"],
            project_rule["id"])
        with self.assertRaises(agent_permissions.PermissionRuleError) as missing:
            self.store.revoke_rule(session_rule["id"])
        self.assertEqual(missing.exception.status, 404)
        self.assertEqual(user_rule["scope"], "user")

    def test_tool_scoped_bash_rule_matches_new_commands_with_risk_gate(self):
        wildcard = agent_permissions.tool_scope_resource_key("Bash")
        self.assertEqual(wildcard, "Bash:*")
        rule = self.store.create_rule(
            "session", "allow", "Bash", wildcard,
            "Bash · 本会话全部命令（高风险仍需确认）",
            session_id="ags-1", workspace_id="ws-1", risk="medium")
        other = agent_permissions.classify_request(
            "Bash", {"command": "printf other > other.txt"}, "/tmp/ws")
        self.assertEqual(other["risk"], "medium")
        matched = self.store.match_rule(
            "ags-1", "ws-1", "Bash", other["resourceKey"], risk="medium")
        self.assertEqual(matched["id"], rule["id"])
        self.assertEqual(
            self.store.match_rule(
                "ags-1", "ws-1", "Bash", other["resourceKey"], risk="low")["id"],
            rule["id"])
        # High-risk commands never match a tool-scoped allow rule.
        self.assertIsNone(self.store.match_rule(
            "ags-1", "ws-1", "Bash", other["resourceKey"], risk="high"))
        # Callers without a risk level keep the conservative exact-match path.
        self.assertIsNone(self.store.match_rule(
            "ags-1", "ws-1", "Bash", other["resourceKey"]))
        # Other tools are not covered by the Bash tool-scoped rule.
        read = agent_permissions.classify_request(
            "Read", {"file_path": "/tmp/ws/a.txt"}, "/tmp/ws")
        self.assertIsNone(self.store.match_rule(
            "ags-1", "ws-1", "Read", read["resourceKey"], risk="low"))
        # An exact-resource rule is preferred over the tool-scoped rule.
        exact = self.store.create_rule(
            "session", "allow", "Bash", other["resourceKey"],
            other["resourceLabel"], session_id="ags-1", workspace_id="ws-1",
            risk="medium")
        preferred = self.store.match_rule(
            "ags-1", "ws-1", "Bash", other["resourceKey"], risk="medium")
        self.assertEqual(preferred["id"], exact["id"])

    def test_scope_policy_rejects_persistent_high_risk(self):
        with self.assertRaises(agent_permissions.PermissionRuleError) as exc:
            self.store.create_rule(
                "session", "allow", "Bash", "Bash:cmd:rm", "rm -rf",
                session_id="ags-1", workspace_id="ws-1", risk="high")
        self.assertEqual(exc.exception.code, "scope_not_allowed")
        with self.assertRaises(agent_permissions.PermissionRuleError) as exc:
            self.store.create_rule(
                "user", "allow", "Edit", "Edit:/tmp/ws/a", "Edit a",
                session_id="ags-1", workspace_id="ws-1", risk="medium")
        self.assertEqual(exc.exception.code, "scope_not_allowed")
        with self.assertRaises(agent_permissions.PermissionRuleError) as exc:
            self.store.create_rule(
                "project", "allow", "Bash", "Bash:cmd:abc", "abc",
                session_id="ags-1", workspace_id="", risk="medium")
        self.assertEqual(exc.exception.code, "bad_scope")

    def test_audit_chain_pagination_and_tamper_detection(self):
        for index in range(5):
            self.store.append_audit(
                "ags-1", "requested", "ws-1", requestId="req-%d" % index,
                toolKey="Bash", risk="medium", decision="allow",
                resourcePreview="printf hi")
        self.store.append_audit("ags-2", "requested", "ws-2", requestId="other")
        page = self.store.list_audit("ags-1", limit=2)
        self.assertEqual([row["requestId"] for row in page["entries"]],
                         ["req-4", "req-3"])
        self.assertTrue(page["nextCursor"])
        second = self.store.list_audit("ags-1", limit=2, cursor=page["nextCursor"])
        self.assertEqual([row["requestId"] for row in second["entries"]],
                         ["req-2", "req-1"])
        chain = self.store.verify_chain()
        self.assertTrue(chain["ok"])
        self.assertEqual(chain["count"], 6)
        # Tamper with one audit entry: chain verification must fail.
        import json
        data = json.loads(self.store.path.read_text(encoding="utf-8"))
        data["audit"][2]["decision"] = "deny"
        self.store.path.write_text(json.dumps(data), encoding="utf-8")
        broken = self.store.verify_chain()
        self.assertFalse(broken["ok"])
        self.assertGreater(broken["brokenAt"], 0)

    def _view(self, **overrides):
        view = {
            "autoAllowAll": False,
            "autoAllowHighRisk": True,
            "trustUntil": None,
            "trustRemainingSeconds": None,
            "trustExpired": False,
            "lastReceipt": None,
        }
        view.update(overrides)
        return view

    def test_auto_allow_all_settings_default_and_persistence(self):
        # File does not exist yet: defaults to off.
        self.assertFalse(self.store.path.exists())
        self.assertEqual(self.store.get_settings(), self._view())
        self.assertIs(self.store.auto_allow_all(), False)
        self.assertEqual(
            self.store.auto_allow_policy(),
            {"enabled": False, "allowHighRisk": True})

        self.store.create_rule(
            "session", "allow", "Read", "Read:/tmp/ws/a", "Read a",
            session_id="ags-1", workspace_id="ws-1", risk="low")
        rules_before = self.store.list_rules("ags-1", "ws-1")

        result = self.store.set_auto_allow_all(True, actor="tester")
        self.assertEqual(result["settings"], self._view(autoAllowAll=True))
        self.assertIsNone(result["receipt"])
        self.assertIs(result["changed"], True)
        self.assertIs(self.store.auto_allow_all(), True)
        # Persisted for new store instances.
        fresh = agent_permissions.PermissionStore(self.tmp)
        self.assertEqual(
            fresh.get_settings(), self._view(autoAllowAll=True))
        self.assertIs(fresh.auto_allow_all(), True)

        audit = fresh.list_audit("", limit=50)["entries"]
        switches = [row for row in audit if row.get("event") == "auto_allow_all"]
        self.assertEqual(len(switches), 1)
        self.assertEqual(switches[0]["autoAllowAll"], "on")
        self.assertEqual(switches[0]["actor"], "tester")
        self.assertEqual(switches[0]["sessionId"], "")
        self.assertEqual(switches[0]["riskScope"], "all")
        self.assertEqual(switches[0]["forecastRequests"], 0)
        self.assertEqual(switches[0]["forecastHighRisk"], 0)
        self.assertNotIn("updated", switches[0])
        self.assertTrue(fresh.verify_chain()["ok"])

        # Setting the same value again must not append another audit entry.
        repeat = fresh.set_auto_allow_all(True, actor="tester")
        self.assertEqual(repeat["settings"], self._view(autoAllowAll=True))
        self.assertIsNone(repeat["receipt"])
        self.assertIs(repeat["changed"], False)
        audit = fresh.list_audit("", limit=50)["entries"]
        self.assertEqual(
            len([row for row in audit if row.get("event") == "auto_allow_all"]),
            1)
        self.assertTrue(fresh.verify_chain()["ok"])

        # Turning it off appends an "off" audit entry and persists a receipt.
        off = fresh.set_auto_allow_all(False)
        receipt = off["receipt"]
        self.assertIsInstance(receipt, dict)
        self.assertEqual(receipt["reason"], "user")
        self.assertEqual(off["settings"],
                         self._view(lastReceipt=receipt))
        self.assertIs(off["changed"], True)
        self.assertIs(fresh.auto_allow_all(), False)
        self.assertEqual(
            agent_permissions.PermissionStore(self.tmp).get_settings(),
            self._view(lastReceipt=receipt))
        audit = fresh.list_audit("", limit=50)["entries"]
        switches = sorted(
            [row for row in audit if row.get("event") == "auto_allow_all"],
            key=lambda row: int(row.get("seq") or 0))
        self.assertEqual([row["autoAllowAll"] for row in switches],
                         ["on", "off"])
        self.assertEqual(switches[1]["reason"], "user")
        self.assertEqual(switches[1]["actor"], "user")
        self.assertEqual(switches[1]["actualAutoAllowed"], 0)
        self.assertEqual(switches[1]["actualHighRisk"], 0)
        # Wall-clock on/off can straddle a second boundary; deterministic
        # durations are covered by the explicit-now tests below.
        self.assertGreaterEqual(switches[1]["episodeSeconds"], 0)
        self.assertLess(switches[1]["episodeSeconds"], 5)
        self.assertEqual(switches[1]["forecastRequests"], 0)
        self.assertEqual(switches[1]["forecastHighRisk"], 0)
        self.assertTrue(fresh.verify_chain()["ok"])
        # Existing rules are untouched by the settings switch.
        self.assertEqual(fresh.list_rules("ags-1", "ws-1"), rules_before)

    def test_auto_allow_all_invalid_settings_fall_back_to_false(self):
        import json
        self.store.path.write_text(
            json.dumps({"version": 1, "rules": [], "audit": [],
                        "settings": {"autoAllowAll": "yes"}}),
            encoding="utf-8")
        self.assertEqual(self.store.get_settings(), self._view())
        self.store.path.write_text(
            json.dumps({"version": 1, "rules": [], "audit": [],
                        "settings": None}),
            encoding="utf-8")
        self.assertEqual(self.store.get_settings(), self._view())
        # Dedicated settings file with wrong field types falls back to
        # per-field defaults.
        self.store.settings_path.write_text(
            json.dumps({"version": 2, "autoAllowAll": "yes",
                        "autoAllowHighRisk": "no", "trustUntil": 123,
                        "lastReceipt": ["bad"]}),
            encoding="utf-8")
        self.assertEqual(self.store.get_settings(), self._view())
        self.store.settings_path.write_text(
            json.dumps({"version": 2, "autoAllowAll": True,
                        "autoAllowHighRisk": 1,
                        "trustUntil": "not-a-date",
                        "lastReceipt": "nope"}),
            encoding="utf-8")
        self.assertEqual(
            self.store.get_settings(),
            self._view(autoAllowAll=True))

    def test_auto_allow_all_survives_legacy_store_rewrite(self):
        import json
        # Older host processes rewrite agent-permissions.json without the
        # "settings" key; the master switch lives in its own file so it must
        # survive such writes.
        self.store.set_auto_allow_all(True)
        fresh = agent_permissions.PermissionStore(self.tmp)
        self.assertIs(fresh.auto_allow_all(), True)
        self.assertNotEqual(self.store.settings_path, self.store.path)
        self.assertEqual(
            self.store.settings_path.stat().st_mode & 0o777, 0o600)
        legacy = json.loads(self.store.path.read_text(encoding="utf-8"))
        legacy.pop("settings", None)
        self.store.path.write_text(json.dumps(legacy), encoding="utf-8")
        self.assertNotIn(
            "settings",
            json.loads(self.store.path.read_text(encoding="utf-8")))
        after = agent_permissions.PermissionStore(self.tmp)
        self.assertEqual(
            after.get_settings(), self._view(autoAllowAll=True))
        # Turning it off still audits the change on the rewritten file.
        off = after.set_auto_allow_all(False)
        self.assertIs(after.auto_allow_all(), False)
        self.assertIsInstance(off["receipt"], dict)
        self.assertEqual(off["settings"], self._view(
            lastReceipt=off["receipt"]))
        audit = after.list_audit("", limit=50)["entries"]
        switches = sorted(
            [row for row in audit if row.get("event") == "auto_allow_all"],
            key=lambda row: int(row.get("seq") or 0))
        self.assertEqual([row["autoAllowAll"] for row in switches],
                         ["on", "off"])
        self.assertTrue(after.verify_chain()["ok"])

    def test_auto_allow_all_legacy_embedded_setting_fallback(self):
        import json
        self.store.path.write_text(
            json.dumps({"version": 1, "rules": [], "audit": [],
                        "settings": {"autoAllowAll": True}}),
            encoding="utf-8")
        self.assertIs(self.store.auto_allow_all(), True)
        self.assertEqual(
            self.store.get_settings(), self._view(autoAllowAll=True))
        self.assertFalse(self.store.settings_path.exists())
        result = self.store.set_auto_allow_all(True)
        self.assertIs(result["changed"], False)
        self.assertTrue(self.store.settings_path.exists())
        self.assertEqual(
            json.loads(self.store.path.read_text(encoding="utf-8"))["audit"],
            [])

    def test_default_settings_view_and_safe_policy_tier(self):
        self.assertEqual(self.store.get_settings(), self._view())
        result = self.store.set_auto_allow_all(True, allow_high_risk=False)
        self.assertEqual(result["settings"], self._view(
            autoAllowAll=True, autoAllowHighRisk=False))
        self.assertEqual(
            self.store.auto_allow_policy(),
            {"enabled": True, "allowHighRisk": False})
        audit = self.store.list_audit("", limit=50)["entries"]
        switches = [row for row in audit if row.get("event") == "auto_allow_all"]
        self.assertEqual(len(switches), 1)
        self.assertEqual(switches[0]["riskScope"], "non_high")
        self.assertTrue(self.store.verify_chain()["ok"])

    def test_limited_trust_expiry_and_receipt(self):
        T = 1800000000
        result = self.store.set_auto_allow_all(
            True, ttl_minutes=30, now=T)
        until_iso = agent_permissions.iso_from_epoch(T + 1800)
        self.assertEqual(result["settings"], self._view(
            autoAllowAll=True,
            trustUntil=until_iso,
            trustRemainingSeconds=1800))
        self.assertEqual(
            self.store.auto_allow_policy(now=T),
            {"enabled": True, "allowHighRisk": True})
        self.assertEqual(
            self.store.auto_allow_policy(now=T + 1799)["enabled"], True)
        self.assertEqual(
            self.store.get_settings(now=T + 1799)["trustRemainingSeconds"], 1)
        # At the exact boundary the trust is expired.
        expired_view = self.store.get_settings(now=T + 1800)
        self.assertEqual(expired_view, {
            "autoAllowAll": False,
            "autoAllowHighRisk": True,
            "trustUntil": None,
            "trustRemainingSeconds": 0,
            "trustExpired": True,
            "lastReceipt": None,
        })
        self.assertEqual(
            self.store.auto_allow_policy(now=T + 1800),
            {"enabled": False, "allowHighRisk": True})
        self.assertFalse(self.store.auto_allow_all(now=T + 1800))

        receipt = self.store.expire_trust_if_due(now=T + 1801)
        self.assertIsInstance(receipt, dict)
        self.assertEqual(receipt["reason"], "expired")
        self.assertEqual(receipt["startedAt"], agent_permissions.iso_from_epoch(T))
        self.assertEqual(
            receipt["endedAt"], agent_permissions.iso_from_epoch(T + 1800))
        self.assertEqual(receipt["durationSeconds"], 1800)
        self.assertEqual(receipt["predictedRequests"], 0)
        self.assertEqual(receipt["predictedHighRisk"], 0)
        self.assertEqual(receipt["actualAutoAllowed"], 0)
        self.assertEqual(receipt["actualHighRisk"], 0)
        self.assertEqual(receipt["byTool"], [])
        self.assertIsNone(self.store.expire_trust_if_due(now=T + 1801))
        settled = self.store.get_settings(now=T + 1801)
        self.assertEqual(settled, self._view(lastReceipt=receipt))
        fresh = agent_permissions.PermissionStore(self.tmp)
        self.assertEqual(
            fresh.get_settings(now=T + 1801),
            self._view(lastReceipt=receipt))
        audit = fresh.list_audit("", limit=50)["entries"]
        switches = sorted(
            [row for row in audit if row.get("event") == "auto_allow_all"],
            key=lambda row: int(row.get("seq") or 0))
        self.assertEqual([row["autoAllowAll"] for row in switches],
                         ["on", "off"])
        self.assertEqual(switches[1]["actor"], "system")
        self.assertEqual(switches[1]["reason"], "expired")
        self.assertEqual(switches[1]["episodeSeconds"], 1800)
        self.assertNotIn("updated", switches[1])
        self.assertTrue(fresh.verify_chain()["ok"])

    def test_limited_trust_expires_at_exact_boundary(self):
        T = 1800000000
        self.store.set_auto_allow_all(True, ttl_minutes=1, now=T)
        self.assertIsNone(self.store.expire_trust_if_due(now=T + 59))
        receipt = self.store.expire_trust_if_due(now=T + 60)
        self.assertIsInstance(receipt, dict)
        self.assertEqual(receipt["reason"], "expired")
        self.assertEqual(
            receipt["endedAt"], agent_permissions.iso_from_epoch(T + 60))
        self.assertEqual(receipt["durationSeconds"], 60)
        self.assertFalse(self.store.auto_allow_all(now=T + 60))
        self.assertIsNone(self.store.expire_trust_if_due(now=T + 61))
        self.assertTrue(self.store.verify_chain()["ok"])

    def test_write_settles_expired_trust_before_new_episode(self):
        T = 1800000000
        self.store.set_auto_allow_all(True, ttl_minutes=30, now=T)
        result = self.store.set_auto_allow_all(
            True, ttl_minutes=0, now=T + 1800)
        self.assertIsInstance(result["receipt"], dict)
        self.assertEqual(result["receipt"]["reason"], "expired")
        self.assertEqual(result["settings"], self._view(
            autoAllowAll=True, lastReceipt=result["receipt"]))
        audit = self.store.list_audit("", limit=50)["entries"]
        switches = sorted(
            [row for row in audit if row.get("event") == "auto_allow_all"],
            key=lambda row: int(row.get("seq") or 0))
        self.assertEqual([row["autoAllowAll"] for row in switches],
                         ["on", "off", "on"])
        self.assertEqual(switches[1]["reason"], "expired")
        self.assertEqual(switches[1]["actor"], "system")
        self.assertNotIn("updated", switches[2])
        self.assertTrue(self.store.verify_chain()["ok"])

    def test_receipt_actual_counts_and_update_audit(self):
        T = 1800000000
        enable = self.store.set_auto_allow_all(
            True, forecast={"requests": 5, "highRisk": 2}, now=T)
        self.assertEqual(enable["settings"], self._view(autoAllowAll=True))
        self.assertIsNone(enable["receipt"])

        update = self.store.set_auto_allow_all(
            True, allow_high_risk=False,
            forecast={"requests": 7, "highRisk": 3}, now=T + 40)
        self.assertEqual(update["settings"], self._view(
            autoAllowAll=True, autoAllowHighRisk=False))
        self.assertIs(update["changed"], True)
        audit = self.store.list_audit("", limit=50)["entries"]
        on_rows = sorted(
            [row for row in audit if row.get("event") == "auto_allow_all"
             and row.get("autoAllowAll") == "on"],
            key=lambda row: int(row.get("seq") or 0))
        self.assertEqual(len(on_rows), 2)
        self.assertEqual(on_rows[0]["riskScope"], "all")
        self.assertEqual(on_rows[0]["forecastRequests"], 5)
        self.assertEqual(on_rows[0]["forecastHighRisk"], 2)
        self.assertEqual(on_rows[1]["updated"], "yes")
        self.assertEqual(on_rows[1]["riskScope"], "non_high")
        self.assertEqual(on_rows[1]["forecastRequests"], 7)
        self.assertEqual(on_rows[1]["forecastHighRisk"], 3)

        def iso(offset):
            return agent_permissions.iso_from_epoch(T + offset)

        self.store.append_audit(
            "ags-1", "requested", "ws", ts=iso(50), requestId="r1",
            toolKey="Bash", risk="medium")
        self.store.append_audit(
            "ags-1", "requested", "ws", ts=iso(60), requestId="r2",
            toolKey="Bash", risk="high")
        self.store.append_audit(
            "ags-1", "requested", "ws", ts=iso(70), requestId="r3",
            toolKey="Read", risk="low")
        self.store.append_audit(
            "ags-1", "requested", "ws", ts=iso(72), requestId="r4",
            toolKey="Bash", risk="medium")
        self.store.append_audit(
            "ags-1", "requested", "ws", ts=iso(80), requestId="r5",
            toolKey="Bash", risk="medium")
        self.store.append_audit(
            "ags-1", "resolved", "ws", ts=iso(62), requestId="r1",
            toolKey="Bash", risk="medium", decision="allow", scope="once")
        self.store.append_audit(
            "ags-1", "resolved", "ws", ts=iso(65), requestId="r2",
            toolKey="Bash", risk="high", decision="auto_allow",
            scope="auto_allow_all")
        self.store.append_audit(
            "ags-1", "resolved", "ws", ts=iso(71), requestId="r3",
            toolKey="Read", risk="low", decision="auto_allow",
            scope="auto_allow_all")
        # Auto-allow from a normal rule scope must not count in the receipt.
        self.store.append_audit(
            "ags-1", "resolved", "ws", ts=iso(73), requestId="r4",
            toolKey="Bash", risk="medium", decision="auto_allow",
            scope="session")
        self.store.append_audit(
            "ags-1", "resolved", "ws", ts=iso(82), requestId="r5",
            toolKey="Bash", risk="medium", decision="auto_allow",
            scope="auto_allow_all")

        off = self.store.set_auto_allow_all(False, actor="user", now=T + 400)
        receipt = off["receipt"]
        self.assertIsInstance(receipt, dict)
        self.assertEqual(receipt["startedAt"], iso(40))
        self.assertEqual(receipt["endedAt"], iso(400))
        self.assertEqual(receipt["durationSeconds"], 360)
        self.assertEqual(receipt["predictedRequests"], 7)
        self.assertEqual(receipt["predictedHighRisk"], 3)
        self.assertEqual(receipt["actualAutoAllowed"], 3)
        self.assertEqual(receipt["actualHighRisk"], 1)
        self.assertEqual(receipt["byTool"], [
            {"toolKey": "Bash", "count": 2, "highRisk": 1},
            {"toolKey": "Read", "count": 1, "highRisk": 0},
        ])
        self.assertEqual(receipt["reason"], "user")
        self.assertEqual(off["settings"], self._view(
            autoAllowHighRisk=False, lastReceipt=receipt))
        self.assertIs(off["changed"], True)
        fresh = agent_permissions.PermissionStore(self.tmp)
        self.assertEqual(fresh.get_settings(now=T + 401), self._view(
            autoAllowHighRisk=False, lastReceipt=receipt))
        audit = fresh.list_audit("", limit=50)["entries"]
        switches = sorted(
            [row for row in audit if row.get("event") == "auto_allow_all"],
            key=lambda row: int(row.get("seq") or 0))
        off_row = switches[-1]
        self.assertEqual(off_row["autoAllowAll"], "off")
        self.assertEqual(off_row["actor"], "user")
        self.assertEqual(off_row["reason"], "user")
        self.assertEqual(off_row["actualAutoAllowed"], 3)
        self.assertEqual(off_row["actualHighRisk"], 1)
        self.assertEqual(off_row["episodeSeconds"], 360)
        self.assertEqual(off_row["forecastRequests"], 7)
        self.assertEqual(off_row["forecastHighRisk"], 3)
        self.assertTrue(fresh.verify_chain()["ok"])

    def test_ttl_zero_clears_limit_and_repeat_settings_no_audit(self):
        T = 1800000000
        self.store.set_auto_allow_all(True, ttl_minutes=30, now=T)
        again = self.store.set_auto_allow_all(True, ttl_minutes=30, now=T)
        self.assertIs(again["changed"], False)
        audit = self.store.list_audit("", limit=50)["entries"]
        self.assertEqual(len([
            row for row in audit if row.get("event") == "auto_allow_all"]), 1)

        cleared = self.store.set_auto_allow_all(True, ttl_minutes=0, now=T + 10)
        self.assertEqual(cleared["settings"], self._view(autoAllowAll=True))
        self.assertIs(cleared["changed"], True)
        audit = self.store.list_audit("", limit=50)["entries"]
        on_rows = sorted(
            [row for row in audit if row.get("event") == "auto_allow_all"
             and row.get("autoAllowAll") == "on"],
            key=lambda row: int(row.get("seq") or 0))
        self.assertEqual(len(on_rows), 2)
        self.assertEqual(on_rows[1]["updated"], "yes")
        self.assertNotIn("trustUntil", on_rows[1])
        repeated = self.store.set_auto_allow_all(
            True, ttl_minutes=0, now=T + 20)
        self.assertIs(repeated["changed"], False)
        audit = self.store.list_audit("", limit=50)["entries"]
        self.assertEqual(len([
            row for row in audit if row.get("event") == "auto_allow_all"]), 2)
        self.assertTrue(self.store.verify_chain()["ok"])

    def test_off_change_allow_high_risk_persists_without_audit(self):
        first = self.store.set_auto_allow_all(False, allow_high_risk=False)
        self.assertIs(first["changed"], True)
        self.assertIsNone(first["receipt"])
        self.assertEqual(first["settings"], self._view(
            autoAllowHighRisk=False))
        self.assertEqual(self.store.list_audit("", limit=50)["entries"], [])
        second = self.store.set_auto_allow_all(False, allow_high_risk=False)
        self.assertIs(second["changed"], False)
        self.assertEqual(self.store.list_audit("", limit=50)["entries"], [])
        enabled = self.store.set_auto_allow_all(True)
        self.assertEqual(enabled["settings"], self._view(
            autoAllowAll=True, autoAllowHighRisk=False))
        audit = self.store.list_audit("", limit=50)["entries"]
        self.assertEqual(len(audit), 1)
        self.assertEqual(audit[0]["riskScope"], "non_high")
        self.assertTrue(self.store.verify_chain()["ok"])

    def test_permission_forecast_empty_audit(self):
        T = 1800000000
        forecast = self.store.permission_forecast(now=T)
        self.assertEqual(forecast, {
            "windowDays": 7,
            "scopeUsed": "all",
            "sampleSize": 0,
            "confidence": "none",
            "requests": 0,
            "highRisk": 0,
            "allowed": 0,
            "denied": 0,
            "autoAllowed": 0,
            "autoAllowedHighRisk": 0,
            "avgDecisionSeconds": None,
            "byTool": [],
            "predicted": {
                "ifAutoAllowAll": {
                    "autoAllowed": 0, "autoAllowedHighRisk": 0},
                "ifSafeOnly": {
                    "autoAllowed": 0, "stillAsk": 0},
            },
            "generatedAt": agent_permissions.iso_from_epoch(T),
        })

    def test_permission_forecast_aggregation_and_scope(self):
        T = 1800000000

        def iso(offset):
            return agent_permissions.iso_from_epoch(T + offset)

        # Outside the 7-day window: excluded everywhere.
        self.store.append_audit(
            "ags-a", "requested", "ws", ts=iso(-8 * 86400),
            requestId="old", toolKey="Bash", risk="high")
        # Inside 7 days but outside 1 day, and in another session.
        self.store.append_audit(
            "ags-b", "requested", "ws", ts=iso(-3 * 86400),
            requestId="b-old", toolKey="Bash", risk="low")
        self.store.append_audit(
            "ags-b", "resolved", "ws", ts=iso(-3 * 86400 + 5),
            requestId="b-old", toolKey="Bash", risk="low",
            decision="allow", scope="once")
        # Session ags-a: four recent requests with human/auto/deny mixes.
        self.store.append_audit(
            "ags-a", "requested", "ws", ts=iso(-3600),
            requestId="r1", toolKey="Bash", risk="medium")
        self.store.append_audit(
            "ags-a", "resolved", "ws", ts=iso(-3590),
            requestId="r1", toolKey="Bash", risk="medium",
            decision="allow", scope="once")
        self.store.append_audit(
            "ags-a", "requested", "ws", ts=iso(-3000),
            requestId="r2", toolKey="Bash", risk="high")
        self.store.append_audit(
            "ags-a", "resolved", "ws", ts=iso(-2900),
            requestId="r2", toolKey="Bash", risk="high",
            decision="deny", scope="once")
        self.store.append_audit(
            "ags-a", "requested", "ws", ts=iso(-2000),
            requestId="r3", toolKey="Read", risk="low")
        self.store.append_audit(
            "ags-a", "resolved", "ws", ts=iso(-1500),
            requestId="r3", toolKey="Read", risk="low",
            decision="auto_allow", scope="auto_allow_all")
        self.store.append_audit(
            "ags-a", "requested", "ws", ts=iso(-1000),
            requestId="r4", risk="medium")
        self.store.append_audit(
            "ags-a", "resolved", "ws", ts=iso(-985),
            requestId="r4", toolKey="", risk="medium",
            decision="allow", scope="once")
        # Another session recent request.
        self.store.append_audit(
            "ags-b", "requested", "ws", ts=iso(-500),
            requestId="r5", toolKey="Bash", risk="high")
        self.store.append_audit(
            "ags-b", "resolved", "ws", ts=iso(-490),
            requestId="r5", toolKey="Bash", risk="high",
            decision="allow", scope="once")

        session_forecast = self.store.permission_forecast(
            session_id="ags-a", window_days=7, now=T)
        self.assertEqual(session_forecast["windowDays"], 7)
        self.assertEqual(session_forecast["scopeUsed"], "session")
        self.assertEqual(session_forecast["sampleSize"], 4)
        self.assertEqual(session_forecast["confidence"], "medium")
        self.assertEqual(session_forecast["requests"], 4)
        self.assertEqual(session_forecast["highRisk"], 1)
        self.assertEqual(session_forecast["allowed"], 3)
        self.assertEqual(session_forecast["denied"], 1)
        self.assertEqual(session_forecast["autoAllowed"], 1)
        self.assertEqual(session_forecast["autoAllowedHighRisk"], 0)
        self.assertEqual(session_forecast["avgDecisionSeconds"], 12.5)
        self.assertEqual(session_forecast["byTool"], [
            {"toolKey": "Bash", "count": 2, "highRisk": 1,
             "allowed": 1, "denied": 1, "autoAllowed": 0},
            {"toolKey": "Read", "count": 1, "highRisk": 0,
             "allowed": 1, "denied": 0, "autoAllowed": 1},
            {"toolKey": "unknown", "count": 1, "highRisk": 0,
             "allowed": 1, "denied": 0, "autoAllowed": 0},
        ])
        self.assertEqual(session_forecast["predicted"], {
            "ifAutoAllowAll": {
                "autoAllowed": 4, "autoAllowedHighRisk": 1},
            "ifSafeOnly": {
                "autoAllowed": 3, "stillAsk": 1},
        })
        self.assertEqual(session_forecast["generatedAt"], iso(0))

        # Session with fewer than 3 requested rows falls back to all sessions.
        fallback = self.store.permission_forecast(
            session_id="ags-b", window_days=7, now=T)
        self.assertEqual(fallback["scopeUsed"], "all")
        self.assertEqual(fallback["requests"], 6)
        self.assertEqual(fallback["highRisk"], 2)
        self.assertEqual(fallback["allowed"], 5)
        self.assertEqual(fallback["denied"], 1)
        self.assertEqual(fallback["autoAllowed"], 1)
        self.assertEqual(fallback["autoAllowedHighRisk"], 0)
        self.assertEqual(fallback["avgDecisionSeconds"], 10.0)
        self.assertEqual(fallback["byTool"][0], {
            "toolKey": "Bash", "count": 4, "highRisk": 2,
            "allowed": 3, "denied": 1, "autoAllowed": 0})
        self.assertEqual(fallback["predicted"], {
            "ifAutoAllowAll": {
                "autoAllowed": 6, "autoAllowedHighRisk": 2},
            "ifSafeOnly": {
                "autoAllowed": 4, "stillAsk": 2},
        })

        # Window filtering: 1 day drops the 3-day-old session-b request.
        one_day = self.store.permission_forecast(
            session_id="", window_days=1, now=T)
        self.assertEqual(one_day["windowDays"], 1)
        self.assertEqual(one_day["requests"], 5)
        self.assertEqual(one_day["highRisk"], 2)
        self.assertEqual(one_day["avgDecisionSeconds"], 11.7)
        self.assertTrue(self.store.verify_chain()["ok"])

    def test_permission_forecast_confidence_boundaries(self):
        T = 1800000000
        self.assertEqual(
            self.store.permission_forecast(now=T)["confidence"], "none")
        expected = [
            (1, "low"), (2, "low"), (3, "medium"), (9, "medium"),
            (10, "high"),
        ]
        for index in range(1, 11):
            self.store.append_audit(
                "ags-c", "requested", "ws",
                ts=agent_permissions.iso_from_epoch(T),
                requestId="req-%d" % index, toolKey="Bash", risk="medium")
            for count, label in expected:
                if count == index:
                    forecast = self.store.permission_forecast(now=T)
                    self.assertEqual(forecast["sampleSize"], count)
                    self.assertEqual(forecast["confidence"], label)

    def test_permission_forecast_ts_tolerance(self):
        T = 1800000000
        no_z = agent_permissions.iso_from_epoch(T - 10)[:-1]
        with_ms = agent_permissions.iso_from_epoch(T - 20)[:-1] + ".250Z"
        self.assertIsNotNone(agent_permissions.parse_iso_epoch(no_z))
        self.assertAlmostEqual(
            agent_permissions.parse_iso_epoch(with_ms), T - 19.75, places=2)
        self.store.append_audit(
            "ags-t", "requested", "ws", ts=no_z,
            requestId="a", toolKey="Bash", risk="low")
        self.store.append_audit(
            "ags-t", "requested", "ws", ts=with_ms,
            requestId="b", toolKey="Bash", risk="medium")
        self.store.append_audit(
            "ags-t", "requested", "ws", ts="not-a-timestamp",
            requestId="c", toolKey="Bash", risk="high")
        forecast = self.store.permission_forecast(now=T)
        self.assertEqual(forecast["requests"], 2)
        self.assertEqual(forecast["highRisk"], 0)
        self.assertEqual(forecast["confidence"], "low")
        self.assertTrue(self.store.verify_chain()["ok"])

    def test_store_file_is_private(self):
        self.store.create_rule(
            "session", "allow", "Read", "Read:/tmp/ws/a", "Read a",
            session_id="ags-1", workspace_id="ws-1", risk="low")
        mode = self.store.path.stat().st_mode & 0o777
        self.assertEqual(mode, 0o600)


if __name__ == "__main__":
    unittest.main()
