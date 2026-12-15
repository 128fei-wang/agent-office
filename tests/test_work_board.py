#!/usr/bin/env python3
"""Static wiring checks for the task-first work board."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class WorkBoardTest(unittest.TestCase):
    def test_page_shell_and_controls_are_wired(self):
        html = (ROOT / "board.html").read_text("utf-8")
        for needle in (
            'class="ao-apple work-body"',
            'id="workProjects"',
            'id="workBoard"',
            'data-work-column="todo"',
            'data-work-column="active"',
            'data-work-column="review"',
            'data-work-column="done"',
            'id="workTaskInput"',
            'id="workTaskAddBtn"',
            'id="workInspector"',
            'id="workInspectorBody"',
            'id="workNewRun"',
            'id="workNewSheet"',
            'id="workNewObjective"',
            'id="workNewWorkspace"',
            'id="workNewAgent"',
            'id="workNewCoordinator"',
            'id="workCoordPanel"',
            'id="workCoordMsgs"',
            'id="workCoordForm"',
            'id="workCoordInput"',
            'id="workNewAgentCmd"',
            'id="workNewCreateBtn"',
            'id="workToggleRun"',
            'id="workEmptyAction"',
            'href="workbench.html"',
            'href="index.html"',
            'href="apple-ui.css',
            'href="work.css',
            'src="src/work.js',
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)

    def test_board_uses_real_orchestration_and_session(self):
        js = (ROOT / "src" / "work.js").read_text("utf-8")
        for needle in (
            '"/orchestration/runs"',
            '"/orchestration/runs/"',
            '"?diff=1"',
            'const action = run.auto ? "pause" : "start"',
            '"/tasks"',
            '"/dispatch"',
            '"/race"',
            '"/accept"',
            '"/merge-to-base"',
            "mergeToBase",
            "合入项目",
            '"/stop"',
            '"/retry"',
            '"X-Agent-Office-Session"',
            '"agent-office.bridge-url"',
            '"http://127.0.0.1:8787"',
            '"workbench.html?run="',
            'coordinatorCmd',
            'coordinatorAgent',
            'workerCmd',
            'renderCoordinator',
            'sendCoordinatorMessage',
            '"/messages"',
            "pending",
            "ready",
            "dispatched",
            "racing",
            "review",
            "done",
            "failed",
            'if (status === "pending" || status === "ready"',
            'if (status === "dispatched" || status === "racing" || status === "failed")',
            "work-action-error",
            "aria-busy",
            "state.busy",
            "SELFTEST",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)

    def test_layout_contract_and_responsive_rules(self):
        css = (ROOT / "work.css").read_text("utf-8")
        for needle in (
            "grid-template-columns: 220px minmax(0, 1fr) 380px",
            ".work-columns",
            "grid-template-columns: repeat(4",
            ".work-card.failed",
            ".work-inspector",
            ".work-sheet",
            "@media (max-width: 1000px)",
            "@media (max-width: 720px)",
            "grid-template-columns: 58px minmax(0, 1fr)",
            "min-width: 930px",
            "overflow: auto",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_static_server_injects_session_for_work_page(self):
        import serve as serve_module
        serve = (ROOT / "serve.py").read_text("utf-8")
        self.assertIn('"work.html"', serve)
        self.assertIn('"work.html", "board.html", "session.html", "team.html"', serve)
        self.assertIn("self._serve_html", serve)
        self.assertIn("window.AGENT_OFFICE_SESSION", serve)
        self.assertTrue(serve_module.is_public("/work.html"))

    def test_navigation_links_board_without_replacing_rail_menu(self):
        index = (ROOT / "index.html").read_text("utf-8")
        self.assertIn('href="work.html"', index)
        self.assertIn('id="railWorkBadge"', index)
        shell = (ROOT / "src" / "shell.js").read_text("utf-8")
        self.assertIn("class RailMenu", shell)
        self.assertIn('data-rail-section="people"', index)
        self.assertIn('data-rail-section="create"', index)
        self.assertIn('data-rail-section="settings"', index)
        workbench = (ROOT / "workbench.html").read_text("utf-8")
        self.assertIn('id="wbOpenWorkBoardBtn"', workbench)
        self.assertIn('href="work.html"', workbench)

    def test_delivery_scripts_and_pages_include_assets(self):
        check = (ROOT / "scripts" / "check.sh").read_text("utf-8")
        sync = (ROOT / "scripts" / "sync-local.sh").read_text("utf-8")
        pages = (ROOT / ".github" / "workflows" / "pages.yml").read_text("utf-8")
        for text in ("work.html", "work.css", "src/work.js",
                     "dev-work-board.html", "tests/test_work_board.py"):
            with self.subTest(asset=text):
                self.assertIn(text, check)
        for text in ("work.html", "work.css", "src/work.js"):
            self.assertIn(text, sync)
        for text in ("work.html", "work.css"):
            self.assertIn(text, pages)
        self.assertIn(" src vendor ", pages)

    def test_selftest_covers_empty_columns_actions_and_mobile(self):
        page = (ROOT / "dev-work-board.html").read_text("utf-8")
        for needle in (
            "run-empty",
            "four columns visible",
            "task selection drives workspace",
            "dispatch processing is immediate",
            "accept processing is immediate",
            "empty run has one add-first-task action",
            "task add processing is immediate",
            "create run processing is immediate",
            "start processing is immediate",
            "workCoordGates",
            "data-gate-answer",
            "gate card answers and disappears",
            "mobile board scrolls horizontally",
            "mobile inspector stacks below board",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, page)
        js = (ROOT / "src" / "work.js").read_text("utf-8")
        self.assertIn('selftestFail("dispatch")', js)
        self.assertIn("failNext.accept", page)
        self.assertIn("failNext.addTask", page)
        self.assertIn("resolveGate", js)
        self.assertIn("已回复，Worker 会继续执行", js)
        self.assertIn("workCoordGates", js)


if __name__ == "__main__":
    unittest.main()
