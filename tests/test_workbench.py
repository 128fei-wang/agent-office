#!/usr/bin/env python3
"""Static checks for the Orca-style Workbench surface."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent.parent


class WorkbenchTest(unittest.TestCase):
    def test_page_and_server_are_wired(self):
        html = (ROOT / "workbench.html").read_text("utf-8")
        for needle in ("wbProjects", "wbTabs", "wbFilesPanel", "wbFileTree",
                       "data-wb-view=\"terminal\"", "data-wb-mobile=\"chat\"",
                       "wbNewPrompt", "wbNewPath", "wbPickBtn", "wbSendBtn",
                       "wbSplitBtn", "wbPty", "wbXterm", "wbTermTabList", "wbTermNewBtn",
                       "wbSplitHandle", "wbThemeBtn", "wbConvView", "vendor/xterm/xterm.js",
                       "vendor/xterm/addon-fit.js", "workbench.css", "src/workbench.js"):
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
            '"/terminal"',
            '"/files"',
            '"/file?"',
            '"/conversations"',
            '"/messages?since="',
            "loadConversation",
            "sendConversationMessage",
            "activeType",
            "data-wb-conv",
            'op: "start"',
            'op: "input"',
            'op: "resize"',
            "renderMarkdown",
            "openFile",
            "detailLoaded",
            "terminalId",
            "op: \"list\"",
            "wbSplitHandle",
            "executor: agent ? \"cli\" : \"native\"",
            "agentCmd = agent.command",
            "permission: \"review\"",
            "waiting_approval",
            "AgentOfficeWorkbench",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        self.assertTrue((ROOT / "dev-workbench.html").exists())
        for asset in ("xterm.js", "xterm.css", "addon-fit.js", "LICENSE"):
            self.assertTrue((ROOT / "vendor" / "xterm" / asset).exists(), asset)

    def test_workbench_has_orca_style_views(self):
        css = (ROOT / "workbench.css").read_text("utf-8")
        for needle in (".wb-app", ".wb-tabbar", ".wb-side", ".wb-projects",
                       ".wb-thread", ".wb-composer", ".wb-files", ".wb-file-tree",
                       ".wb-split-handle", ".wb-term-tab", ".wb-pty",
                       ".wb-conv-row", ".wb-conv-info", ".wb-conv-msg",
                       "@media (max-width: 720px)"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_group_shortcut_routes_to_workbench(self):
        shell = (ROOT / "src" / "shell.js").read_text("utf-8")
        self.assertIn('window.location.href = "workbench.html"', shell)

    def test_pages_workflow_ships_workbench(self):
        workflow = (ROOT / ".github" / "workflows" / "pages.yml").read_text("utf-8")
        self.assertIn("workbench.html", workflow)
        self.assertIn("workbench.css", workflow)
        self.assertIn("vendor", workflow)


if __name__ == "__main__":
    unittest.main()
