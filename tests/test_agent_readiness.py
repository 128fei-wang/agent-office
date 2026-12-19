#!/usr/bin/env python3
"""Unit tests for local Agent readiness states used by the setup panel."""
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:
    from . import _bootstrap  # noqa: F401
except ImportError:
    import _bootstrap  # noqa: F401

import local_agents  # noqa: E402


def entry(agent_id="claude", **overrides):
    base = {
        "id": agent_id, "name": "Claude Code" if agent_id == "claude" else "Codex CLI",
        "bin": "claude" if agent_id == "claude" else "codex",
        "found": True, "executable": True, "available": True,
        "versionOk": True, "version": "1.0", "path": "/usr/local/bin/" + agent_id,
        "reason": "",
    }
    base.update(overrides)
    return base


class AgentReadinessTest(unittest.TestCase):
    def setUp(self):
        local_agents._READINESS_CACHE.clear()

    def test_not_installed_includes_install_and_login_hints(self):
        result = local_agents.readiness(entry(found=False, executable=False,
                                              available=False, path=""), force=True)
        self.assertEqual(result["state"], "not_installed")
        self.assertFalse(result["available"])
        self.assertEqual(result["install"]["kind"], "official-handoff")
        self.assertIn("claude", result["install"]["command"])
        self.assertTrue(result["install"]["sourceUrl"].startswith("https://"))
        self.assertEqual(result["login"]["command"], "claude auth login")

    def test_version_unusable(self):
        result = local_agents.readiness(
            entry(available=False, versionOk=False, reason="需要 Node.js"), force=True)
        self.assertEqual(result["state"], "version_unusable")
        self.assertFalse(result["available"])

    def test_ready_and_needs_login_from_probe(self):
        with mock.patch.object(
                local_agents, "_probe_login",
                return_value={"state": "ready", "reason": "", "available": True}):
            ready = local_agents.readiness(entry("codex"), force=True)
        self.assertEqual(ready["state"], "ready")
        self.assertTrue(ready["available"])
        self.assertEqual(ready["login"]["command"], "codex login")
        self.assertIn("codex", ready["install"]["command"])
        with mock.patch.object(
                local_agents, "_probe_login",
                return_value={"state": "needs_login",
                              "reason": "尚未登录 Codex CLI",
                              "available": False}):
            needs = local_agents.readiness(entry("codex"), force=True)
        self.assertEqual(needs["state"], "needs_login")
        self.assertFalse(needs["available"])
        self.assertIn("登录", needs["reason"])

    def test_provider_ready_skips_login_probe(self):
        with mock.patch.object(local_agents, "_probe_login") as probe:
            result = local_agents.readiness(
                entry("codex"), force=True, provider_ready=True)
        self.assertEqual(result["state"], "ready")
        self.assertTrue(result["available"])
        probe.assert_not_called()

    def test_probe_inconclusive_keeps_binary_usable(self):
        with mock.patch.object(
                local_agents, "_probe_login",
                return_value={"state": "unknown", "reason": "", "available": None}):
            result = local_agents.readiness(entry("claude"), force=True)
        self.assertEqual(result["state"], "unknown")
        self.assertTrue(result["available"])

    def test_claude_probe_parses_auth_status_json(self):
        proc = mock.Mock(returncode=0, stdout='{"loggedIn": true}', stderr="")
        with mock.patch.object(local_agents.subprocess, "run", return_value=proc):
            result = local_agents._probe_login("claude", "/bin/claude")
        self.assertEqual(result["state"], "ready")
        proc = mock.Mock(returncode=0, stdout='{"loggedIn": false}', stderr="")
        with mock.patch.object(local_agents.subprocess, "run", return_value=proc):
            result = local_agents._probe_login("claude", "/bin/claude")
        self.assertEqual(result["state"], "needs_login")

    def test_codex_probe_parses_login_status(self):
        proc = mock.Mock(returncode=1, stdout="Not logged in", stderr="")
        with mock.patch.object(local_agents.subprocess, "run", return_value=proc):
            result = local_agents._probe_login("codex", "/bin/codex")
        self.assertEqual(result["state"], "needs_login")
        proc = mock.Mock(returncode=0, stdout="Logged in", stderr="")
        with mock.patch.object(local_agents.subprocess, "run", return_value=proc):
            result = local_agents._probe_login("codex", "/bin/codex")
        self.assertEqual(result["state"], "ready")


if __name__ == "__main__":
    unittest.main()
