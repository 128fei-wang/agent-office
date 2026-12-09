#!/usr/bin/env python3
"""Static checks for the one-screen Quick Start entry."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent.parent


class QuickStartTest(unittest.TestCase):
    def test_index_has_quick_start_entry(self):
        html = (ROOT / "index.html").read_text("utf-8")
        for needle in ("quickstartRoot", "quickStartBtn", "src/quickstart.js", "quickstart-trigger"):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)

    def test_quick_start_uses_existing_control_plane(self):
        js = (ROOT / "src" / "quickstart.js").read_text("utf-8")
        for needle in (
            '"/missions/overview"',
            '"/providers"',
            '"/missions"',
            "autoRun: true",
            "autoDiscuss: false",
            "providerId: status.provider",
            '"/code/workspaces"',
            '"/code/runs"',
            '"/system/local-agents"',
            '"/system/pick-folder"',
            'executor: agent ? "cli" : "native"',
            "agentCmd = agent.command",
            'permission: "review"',
            "AO.aiSetup.open",
            "AO.QuickStart",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)

    def test_first_run_is_skippable_for_tests_and_returning_users(self):
        js = (ROOT / "src" / "quickstart.js").read_text("utf-8")
        for needle in (
            "agent-office.quickstart-seen.v1",
            'params.get("simple") === "1"',
            'params.get("intro") === "0"',
            'params.get("e2e") === "1"',
            "params.has(\"ticks\")",
            "DEEP_LINKS",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        self.assertTrue((ROOT / "dev-start.html").exists())

    def test_quick_start_style_is_local_and_responsive(self):
        css = (ROOT / "features.css").read_text("utf-8")
        for needle in (".quickstart-root", ".quickstart-card", ".quickstart-start",
                       ".quickstart-status", ".quickstart-pick", ".quickstart-agent-field",
                       "@media (max-width: 620px)"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)


if __name__ == "__main__":
    unittest.main()
