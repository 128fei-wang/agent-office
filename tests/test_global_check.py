#!/usr/bin/env python3
"""The one-command global check stays present, executable and complete."""
import os
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class GlobalCheckTest(unittest.TestCase):
    def test_script_is_present_and_executable(self):
        script = ROOT / "scripts" / "global-check.sh"
        self.assertTrue(script.is_file())
        self.assertTrue(os.access(script, os.X_OK), "global-check.sh must be executable")
        text = script.read_text("utf-8")
        for needle in (
            "scripts/check.sh",
            "unittest discover -s tests",
            "scripts/browser_suite.py",
            "starring",
            "shell entrypoints",
            "RESULT: PASS",
            "REQUIRE_BROWSER",
            "CHROME_BIN",
            "$HOME/.local/bin/node",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, text)

    def test_global_check_is_documented_and_listed(self):
        self.assertTrue((ROOT / "docs" / "GLOBAL_CHECK.md").is_file())
        readme = (ROOT / "README.md").read_text("utf-8")
        self.assertIn("scripts/global-check.sh", readme)
        repo_check = (ROOT / "scripts" / "check.sh").read_text("utf-8")
        self.assertIn("scripts/global-check.sh", repo_check)
        self.assertIn("docs/GLOBAL_CHECK.md", repo_check)


if __name__ == "__main__":
    unittest.main()
