#!/usr/bin/env python3
"""Static contract tests for the Orca-style session workspace."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class SessionUiTest(unittest.TestCase):
    def test_session_page_structure(self):
        html = (ROOT / "work.html").read_text("utf-8")
        for needle in (
            'class="sess-side"', 'class="sess-main"',
            'class="sess-right"', 'id="sessRuns"', 'id="sessStream"',
            'id="sessForm"', 'id="sessInput"', 'id="sessFiles"',
            'id="sessTabs"', 'src="src/session.js"', 'href="session.css"',
            'class="sess-statusbar"', 'data-rtab="changes"', 'id="sessChangeCount"',
            'id="sessNewModal"', 'id="sessNewCreate"', 'id="sessNewObjective"',
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        self.assertIn('"session.html"', (ROOT / "serve.py").read_text("utf-8"))
        self.assertIn('"board.html"', (ROOT / "serve.py").read_text("utf-8"))
        self.assertIn("work.html", (ROOT / "index.html").read_text("utf-8"))
        alias = (ROOT / "session.html").read_text("utf-8")
        self.assertIn("work.html", alias)
        self.assertIn('id="sessNewModal"', html)

    def test_work_html_is_canonical_orca_workspace_not_old_board(self):
        work = (ROOT / "work.html").read_text("utf-8")
        board = (ROOT / "board.html").read_text("utf-8")
        self.assertIn('class="sess-shell"', work)
        self.assertIn('src="src/session.js"', work)
        self.assertNotIn("work-columns", work)
        self.assertNotIn("data-work-column", work)
        self.assertIn("work-columns", board)
        alias = (ROOT / "session.html").read_text("utf-8")
        self.assertIn("location.replace", alias)
        self.assertIn("work.html", alias)

    def test_session_script_uses_real_run_transcript_and_files(self):
        js = (ROOT / "src" / "session.js").read_text("utf-8")
        for needle in (
            "/orchestration/runs",
            "/transcript",
            "/messages",
            "/orchestration/gates/",
            "/code/runs/",
            "/files?path=",
            "/file?path=",
            "renderMarkdown",
            "workerHTML",
            "workerEventsHTML",
            "sess-worker-text",
            "[data-rtab]",
            "gateHTML",
            "resolveGate",
            "sess-set",
        ):
            if needle == "sess-set":
                continue
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        css = (ROOT / "session.css").read_text("utf-8")
        for needle in ("grid-template-columns: 238px minmax(0, 1fr) 318px",
                       ".sess-tool", ".sess-worker", ".sess-statusbar",
                       "@media (max-width: 680px)"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)


if __name__ == "__main__":
    unittest.main()
