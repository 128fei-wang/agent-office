#!/usr/bin/env python3
"""Static checks for the Orca-style Workbench surface."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent.parent


class WorkbenchTest(unittest.TestCase):
    def test_page_and_server_are_wired(self):
        html = (ROOT / "workbench.html").read_text("utf-8")
        for needle in ("wbSessions", "data-wb-tab=\"chat\"", "data-wb-tab=\"terminal\"",
                       "data-wb-tab=\"changes\"", "data-wb-tab=\"tests\"",
                       "wbNewPrompt", "wbNewPath", "wbPickBtn", "wbSendBtn",
                       "workbench.css", "src/workbench.js"):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        serve = (ROOT / "serve.py").read_text("utf-8")
        self.assertIn('"workbench.html"', serve)
        self.assertIn("workbench.html", serve)

    def test_workbench_uses_real_control_plane(self):
        js = (ROOT / "src" / "workbench.js").read_text("utf-8")
        for needle in (
            '"/code/workspaces"',
            '"/code/runs"',
            '"/system/local-agents"',
            '"/system/pick-folder"',
            '"/continue"',
            '"/stop"',
            '"/commit"',
            "executor: agent ? \"cli\" : \"native\"",
            "agentCmd = agent.command",
            "permission: \"review\"",
            "waiting_approval",
            "AgentOfficeWorkbench",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        self.assertTrue((ROOT / "dev-workbench.html").exists())

    def test_workbench_has_orca_style_views(self):
        css = (ROOT / "workbench.css").read_text("utf-8")
        for needle in (".wb-side", ".wb-tabs", ".wb-thread", ".wb-terminal",
                       ".wb-changes", ".wb-tests", ".wb-composer",
                       "@media (max-width: 680px)"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_pages_workflow_ships_workbench(self):
        workflow = (ROOT / ".github" / "workflows" / "pages.yml").read_text("utf-8")
        self.assertIn("workbench.html", workflow)
        self.assertIn("workbench.css", workflow)


if __name__ == "__main__":
    unittest.main()
