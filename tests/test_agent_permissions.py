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

    def test_auto_allow_all_settings_default_and_persistence(self):
        # File does not exist yet: defaults to off.
        self.assertFalse(self.store.path.exists())
        self.assertEqual(self.store.get_settings(), {"autoAllowAll": False})
        self.assertIs(self.store.auto_allow_all(), False)

        self.store.create_rule(
            "session", "allow", "Read", "Read:/tmp/ws/a", "Read a",
            session_id="ags-1", workspace_id="ws-1", risk="low")
        rules_before = self.store.list_rules("ags-1", "ws-1")

        result = self.store.set_auto_allow_all(True, actor="tester")
        self.assertEqual(result, {"autoAllowAll": True})
        self.assertIs(self.store.auto_allow_all(), True)
        # Persisted for new store instances.
        fresh = agent_permissions.PermissionStore(self.tmp)
        self.assertEqual(fresh.get_settings(), {"autoAllowAll": True})
        self.assertIs(fresh.auto_allow_all(), True)

        audit = fresh.list_audit("", limit=50)["entries"]
        switches = [row for row in audit if row.get("event") == "auto_allow_all"]
        self.assertEqual(len(switches), 1)
        self.assertEqual(switches[0]["autoAllowAll"], "on")
        self.assertEqual(switches[0]["actor"], "tester")
        self.assertEqual(switches[0]["sessionId"], "")
        self.assertTrue(fresh.verify_chain()["ok"])

        # Setting the same value again must not append another audit entry.
        self.assertEqual(
            fresh.set_auto_allow_all(True, actor="tester"),
            {"autoAllowAll": True})
        audit = fresh.list_audit("", limit=50)["entries"]
        self.assertEqual(
            len([row for row in audit if row.get("event") == "auto_allow_all"]),
            1)
        self.assertTrue(fresh.verify_chain()["ok"])

        # Turning it off appends an "off" audit entry and persists.
        self.assertEqual(
            fresh.set_auto_allow_all(False), {"autoAllowAll": False})
        self.assertIs(fresh.auto_allow_all(), False)
        self.assertIs(
            agent_permissions.PermissionStore(self.tmp).auto_allow_all(), False)
        audit = fresh.list_audit("", limit=50)["entries"]
        switches = sorted(
            [row for row in audit if row.get("event") == "auto_allow_all"],
            key=lambda row: int(row.get("seq") or 0))
        self.assertEqual([row["autoAllowAll"] for row in switches],
                         ["on", "off"])
        self.assertTrue(fresh.verify_chain()["ok"])
        # Existing rules are untouched by the settings switch.
        self.assertEqual(fresh.list_rules("ags-1", "ws-1"), rules_before)

    def test_auto_allow_all_invalid_settings_fall_back_to_false(self):
        import json
        self.store.path.write_text(
            json.dumps({"version": 1, "rules": [], "audit": [],
                        "settings": {"autoAllowAll": "yes"}}),
            encoding="utf-8")
        self.assertEqual(self.store.get_settings(), {"autoAllowAll": False})
        self.store.path.write_text(
            json.dumps({"version": 1, "rules": [], "audit": [],
                        "settings": None}),
            encoding="utf-8")
        self.assertEqual(self.store.get_settings(), {"autoAllowAll": False})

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
        self.assertEqual(after.get_settings(), {"autoAllowAll": True})
        # Turning it off still audits the change on the rewritten file.
        after.set_auto_allow_all(False)
        self.assertIs(after.auto_allow_all(), False)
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
        self.assertFalse(self.store.settings_path.exists())
        self.store.set_auto_allow_all(True)
        self.assertTrue(self.store.settings_path.exists())
        self.assertEqual(
            json.loads(self.store.path.read_text(encoding="utf-8"))["audit"],
            [])

    def test_store_file_is_private(self):
        self.store.create_rule(
            "session", "allow", "Read", "Read:/tmp/ws/a", "Read a",
            session_id="ags-1", workspace_id="ws-1", risk="low")
        mode = self.store.path.stat().st_mode & 0o777
        self.assertEqual(mode, 0o600)


if __name__ == "__main__":
    unittest.main()
