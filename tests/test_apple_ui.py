#!/usr/bin/env python3
"""Static checks for the 1.65 Apple-style shell."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent.parent


class AppleUITest(unittest.TestCase):
    def test_main_window_uses_apple_shell(self):
        html = (ROOT / "index.html").read_text("utf-8")
        for needle in (
            "apple-ui.css", "apple-ui.js", "ao-apple", "aoSidebarToggle",
            "aoMore", "rail-label", "rail-office", "rail-foot",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        self.assertNotIn('class="rail-brand"', html)

    def test_workbench_uses_apple_shell(self):
        html = (ROOT / "workbench.html").read_text("utf-8")
        for needle in ("apple-ui.css", "wb-apple", "wb-team-ico", "wbOrchAddWorkspace"):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)

    def test_css_defines_source_list_and_materials(self):
        css = (ROOT / "apple-ui.css").read_text("utf-8")
        for needle in (
            "body.ao-apple .feature-rail", ":is(.rail-office, .rail-board)",
            "body.ao-apple .ao-more:not([open]) .ao-more-menu",
            "--ao-sidebar", "--ao-blue", "--wb-side",
            "backdrop-filter: saturate(180%) blur(24px)",
            "body.wb-apple .wb-field > .wb-orch-workspace",
            "body.wb-apple .wb-field > .wb-race-row",
            "@media (max-width: 1080px)", "@media (max-width: 980px)",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_script_toggles_sidebar_and_menu(self):
        js = (ROOT / "src" / "apple-ui.js").read_text("utf-8")
        for needle in ("aoSidebarToggle", "aoMore", "agent-office.sidebar.v1",
                       "ao-sidebar-hidden", "Escape"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        workflow = (ROOT / ".github" / "workflows" / "pages.yml").read_text("utf-8")
        self.assertIn("apple-ui.css", workflow)
        self.assertIn("src vendor", workflow)


if __name__ == "__main__":
    unittest.main()
