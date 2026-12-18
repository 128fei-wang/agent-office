#!/usr/bin/env python3
"""Extension catalog, MCP registry and agent catalog tests (S6-3/S6-5)."""
from __future__ import annotations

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

import extensions  # noqa: E402
import local_agents  # noqa: E402


class ExtensionStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-extensions-")
        self.root = Path(self.tmp.name)
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        (self.home / ".claude" / "skills" / "demo-skill").mkdir(
            parents=True)
        (self.home / ".claude" / "skills" / "demo-skill" / "SKILL.md").write_text(
            "---\nname: Demo Skill\ndescription: 示例技能\n---\n# Demo\n",
            encoding="utf-8")
        plugins_dir = self.home / ".claude" / "plugins"
        plugins_dir.mkdir(parents=True)
        (plugins_dir / "installed_plugins.json").write_text(json.dumps({
            "plugins": {
                "demo@market": [{"version": "1.2.3", "enabled": True}],
            }
        }), encoding="utf-8")
        self.project = self.root / "project"
        (self.project / ".claude" / "skills" / "proj-skill").mkdir(
            parents=True)
        (self.project / ".claude" / "skills" / "proj-skill" / "SKILL.md").write_text(
            "---\nname: Project Skill\ndescription: 项目技能\n---\n",
            encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def make_store(self):
        return extensions.ExtensionStore(
            self.state, home_dir=self.home,
            workspace_path=lambda ws: str(self.project) if ws == "ws-1" else "")

    def test_mcp_registry_crud_redaction_and_workspace_override(self):
        store = self.make_store()
        created = store.create_server({
            "name": "github",
            "transport": "http",
            "url": "https://mcp.example.test/mcp",
            "headers": {"Authorization": "Bearer super-secret-1"},
            "env": {"GITHUB_TOKEN": "ghp_secret_2"},
        })["server"]
        server_id = created["id"]
        self.assertEqual(created["headers"]["Authorization"], "***")
        self.assertEqual(created["env"]["GITHUB_TOKEN"], "***")
        self.assertTrue(created["hasSecrets"])
        self.assertNotIn("super-secret-1", json.dumps(created))
        self.assertNotIn("ghp_secret_2", json.dumps(created))

        state_file = self.state / "mcp-servers.json"
        self.assertEqual(stat.S_IMODE(state_file.stat().st_mode), 0o600)
        raw = json.loads(state_file.read_text(encoding="utf-8"))
        self.assertEqual(
            raw["servers"][0]["headers"]["Authorization"],
            "Bearer super-secret-1")

        # Masked placeholder preserves the existing value.
        updated = store.update_server(server_id, {
            "description": "updated",
            "headers": {"Authorization": "***", "X-Trace": "trace-value"},
        })["server"]
        self.assertEqual(updated["description"], "updated")
        self.assertEqual(set(updated["headers"]), {"Authorization", "X-Trace"})
        raw = json.loads(state_file.read_text(encoding="utf-8"))
        self.assertEqual(
            raw["servers"][0]["headers"]["Authorization"],
            "Bearer super-secret-1")
        self.assertEqual(raw["servers"][0]["headers"]["X-Trace"],
                         "trace-value")

        # Workspace override replaces the global server for that workspace.
        store.create_server({
            "name": "github",
            "scope": "workspace",
            "workspaceId": "ws-1",
            "transport": "stdio",
            "command": "npx",
            "args": ["-y", "demo-mcp"],
            "env": {"TOKEN": "ws-secret"},
        })
        store.create_server({
            "name": "extra",
            "transport": "http",
            "url": "http://127.0.0.1:9000/mcp",
        })
        effective = store.list_servers("ws-1")["servers"]
        by_name = {row["name"]: row for row in effective}
        self.assertEqual(by_name["github"]["transport"], "stdio")
        self.assertEqual(by_name["github"]["scope"], "workspace")
        self.assertIn("extra", by_name)
        global_only = store.list_servers("")["servers"]
        self.assertEqual({row["name"] for row in global_only},
                         {"github", "extra"})
        self.assertEqual(
            next(row for row in global_only if row["name"] == "github")[
                "transport"], "http")

        # Validation errors.
        for bad in (
            {"name": "bad", "transport": "http", "url": "ftp://x"},
            {"name": "bad", "transport": "http",
             "url": "https://user:pass@x.test/mcp"},
            {"name": "bad", "scope": "workspace",
             "transport": "http", "url": "https://x.test"},
            {"name": "bad", "transport": "stdio", "command": ""},
            {"name": "github", "transport": "http", "url": "https://x.test"},
            {"name": "bad", "transport": "http", "url": "https://x.test",
             "headers": {"=": "x"}},
            {"name": "bad", "transport": "http", "url": "https://x.test",
             "headers": {"Authorization": "***"}},
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(extensions.ExtensionError):
                    store.create_server(bad)

        reloaded = self.make_store()
        self.assertEqual(len(reloaded.list_servers("")["servers"]), 2)
        self.assertEqual(reloaded.list_servers("ws-1")["count"], 2)

        removed = store.delete_server(server_id)
        self.assertTrue(removed["ok"])
        self.assertEqual(store.list_servers("")["count"], 1)

    def test_catalog_skills_plugins_and_install(self):
        store = self.make_store()
        catalog = store.catalog(workspace_id="ws-1")
        builtin = {row["id"]: row for row in catalog["builtinSkills"]}
        self.assertIn("agent-office-orchestration", builtin)
        self.assertFalse(builtin["agent-office-orchestration"]["installed"])
        installed = {row["id"]: row for row in catalog["installedSkills"]}
        self.assertEqual(installed["demo-skill"]["source"], "global")
        self.assertEqual(installed["demo-skill"]["name"], "Demo Skill")
        self.assertEqual(installed["proj-skill"]["source"], "project")
        self.assertEqual(catalog["plugins"][0]["name"], "demo@market")
        self.assertEqual(catalog["plugins"][0]["version"], "1.2.3")
        self.assertEqual(catalog["localPlugins"], [])
        self.assertNotIn(str(self.home), json.dumps(catalog))

        skill = store.get_builtin_skill("agent-office-orchestration")["skill"]
        self.assertIn("orchctl", skill["content"])
        installed_result = store.install_builtin_skill(
            "agent-office-orchestration")
        self.assertTrue(installed_result["ok"])
        self.assertEqual(installed_result["path"],
                         "skills/agent-office-orchestration/SKILL.md")
        target = (self.state / "skills" / "agent-office-orchestration" /
                  "SKILL.md")
        self.assertTrue(target.is_file())
        self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
        self.assertTrue(store.get_builtin_skill(
            "agent-office-orchestration")["skill"]["installed"])
        with self.assertRaises(extensions.ExtensionError) as ctx:
            store.get_builtin_skill("missing")
        self.assertEqual(ctx.exception.status, 404)

        # Corrupt state file is backed up and reset.
        (self.state / "mcp-servers.json").write_text(
            "{broken", encoding="utf-8")
        fresh = self.make_store()
        self.assertEqual(fresh.list_servers("")["count"], 0)
        self.assertTrue(any(
            name.startswith("mcp-servers.json.corrupt-")
            for name in os.listdir(self.state)))

    def test_local_plugin_catalog_and_delegation(self):
        store = self.make_store()
        source = self.root / "local-plugin-source"
        (source / "skills").mkdir(parents=True, mode=0o700)
        (source / "main.py").write_text(
            "print('never executed')\n", encoding="utf-8")
        (source / "skills" / "demo.md").write_text(
            "# Demo\n", encoding="utf-8")
        (source / "agent-office-plugin.json").write_text(json.dumps({
            "id": "local-demo",
            "name": "Local Demo",
            "version": "1.0.0",
            "description": "本地插件",
            "entry": "main.py",
            "skills": ["skills/demo.md"],
            "permissions": ["filesystem:read"],
        }), encoding="utf-8")

        installed = store.install_local_plugin(source)
        self.assertTrue(installed["ok"])
        self.assertEqual(installed["plugin"]["id"], "local-demo")
        self.assertEqual(
            installed["plugin"]["installPath"], "local-demo/1.0.0")
        self.assertNotIn(str(self.root), json.dumps(installed))

        local = store.local_plugins()
        self.assertEqual(len(local), 1)
        self.assertEqual(local[0]["name"], "Local Demo")
        self.assertTrue(local[0]["enabled"])
        fetched = store.get_local_plugin("local-demo")
        self.assertEqual(fetched["version"], "1.0.0")

        catalog = store.catalog(workspace_id="ws-1")
        self.assertEqual(catalog["localPlugins"][0]["id"], "local-demo")
        self.assertEqual(catalog["plugins"][0]["name"], "demo@market")

        disabled = store.enable_local_plugin("local-demo", False)
        self.assertFalse(disabled["plugin"]["enabled"])
        with self.assertRaises(extensions.ExtensionError) as bad:
            store.enable_local_plugin("local-demo", "false")
        self.assertEqual(bad.exception.code, "bad_input")

        removed = store.uninstall_local_plugin("local-demo")
        self.assertTrue(removed["removed"])
        self.assertTrue((source / "main.py").is_file())
        self.assertEqual(store.local_plugins(), [])
        self.assertEqual(
            len(store.local_plugins(include_removed=True)), 1)
        with self.assertRaises(extensions.ExtensionError) as missing:
            store.get_local_plugin("local-demo")
        self.assertEqual(missing.exception.code, "not_found")
        self.assertEqual(missing.exception.status, 404)

        with self.assertRaises(extensions.ExtensionError) as missing_source:
            store.install_local_plugin(self.root / "missing-plugin")
        self.assertEqual(missing_source.exception.code, "not_found")


class AgentCatalogTest(unittest.TestCase):
    def test_catalog_exposes_capabilities_and_adapter_metadata(self):
        fake_found = [{
            "id": "claude",
            "name": "Claude Code",
            "bin": "claude",
            "found": True,
            "path": "/fake/claude",
            "executable": True,
            "version": "2.1.0",
            "versionOk": True,
            "available": True,
            "reason": "",
            "command": "/fake/claude -p \"$AGENT_OFFICE_PROMPT\"",
            "coordinatorCommand": "",
            "supportsModel": True,
            "supportsEffort": True,
            "supportedEfforts": ["low", "high"],
            "capabilities": {
                "model": {"supported": True, "flag": "--model",
                          "mode": "any", "values": []},
                "effort": {"supported": True, "flag": "--effort",
                           "values": ["low", "high"]},
                "permissionModes": ["supervised", "auto-edits"],
            },
        }]
        with mock.patch.object(local_agents, "summary", return_value={
                "agents": fake_found, "missing": [], "knownCount": 1,
                "availableCount": 1}):
            catalog = local_agents.catalog(force=True)
        self.assertEqual(catalog["knownCount"], len(local_agents._CANDIDATES))
        self.assertEqual(catalog["availableCount"], 1)
        rows = {row["id"]: row for row in catalog["agents"]}
        self.assertTrue(rows["claude"]["adapter"]["structured"])
        self.assertTrue(rows["claude"]["adapter"]["resume"])
        self.assertEqual(rows["claude"]["adapter"]["streamFormat"],
                         "stream-json")
        self.assertFalse(rows["gemini"]["available"])
        self.assertFalse(rows["gemini"]["adapter"]["structured"])
        self.assertTrue(rows["gemini"]["adapter"]["terminalFallback"])
        self.assertEqual(rows["gemini"]["capabilities"]["permissionModes"],
                         ["auto-edits"])
        self.assertTrue(rows["gemini"]["reason"].startswith("not installed"))
        self.assertTrue(catalog["generatedAt"].endswith("Z"))


if __name__ == "__main__":
    unittest.main()
