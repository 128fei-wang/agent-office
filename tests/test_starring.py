#!/usr/bin/env python3
"""Star Ring big-screen page is local, wired into the app, and self-checkable."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class StarRingTest(unittest.TestCase):
    def test_page_and_sources_exist(self):
        for name in ("starring.html", "starring.css", "src/starring.js", "src/starring-model.js"):
            with self.subTest(name=name):
                self.assertTrue((ROOT / name).is_file(), name)
        html = (ROOT / "starring.html").read_text("utf-8")
        for needle in ("starCanvas", "starring.css", "src/data.js", "src/starring-model.js", "src/starring.js", "star-topbar", "starMobileKpis"):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)

    def test_page_has_no_remote_assets(self):
        html = (ROOT / "starring.html").read_text("utf-8")
        self.assertNotRegex(html, r'(?:src|href)="https?://')
        for name in ("src/starring.js", "src/starring-model.js", "starring.css"):
            text = (ROOT / name).read_text("utf-8")
            with self.subTest(name=name):
                self.assertNotIn("@import", text)
                self.assertNotRegex(text, r'url\(\s*["\']?https?://')

    def test_app_links_to_big_screen(self):
        html = (ROOT / "index.html").read_text("utf-8")
        self.assertIn('href="starring.html"', html)
        self.assertIn("rail-starring", html)
        self.assertIn("star-screen-trigger", html)

    def test_model_exposes_demo_and_live_normalizer(self):
        model = (ROOT / "src" / "starring-model.js").read_text("utf-8")
        self.assertIn("AO.StarRingModel", model)
        self.assertIn("demo:", model)
        self.assertIn("normalizeLive:", model)

    def test_serve_allowlist_includes_page(self):
        serve = (ROOT / "serve.py").read_text("utf-8")
        self.assertIn('"starring.html"', serve)
        self.assertIn('"workbench.html"', serve)
        self.assertIn('"starring.html", "workbench.html")', serve)

    def test_crawlers_and_data_flow_effects_are_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ("drawCrawlers", "drawCrawler", "drawAmbientLight",
                       "drawLightSweep", "drawWebFlow", "drawOrbitFlow",
                       "drawGyro", "drawRingBands", "drawNebula", "drawAurora",
                       "drawAxis", "drawBloom", "drawBokeh", "strokeTapered",
                       "crawlers: []", "streamList: []", "orbitFlow: []",
                       "DATA FLOW", "multi-lane data flow", "bloom pipeline"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        html = (ROOT / "starring.html").read_text("utf-8")
        self.assertIn('id="kpiLinksSub"', html)
        css = (ROOT / "starring.css").read_text("utf-8")
        self.assertIn("opacity: 0.045", css)

    def test_delivery_couriers_are_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ("buildDeliveryRoutes", "buildDeliverySpiders", "drawDeliverySpiders",
                       "drawDeliverySilk", "drawDeliveryBursts", "legScale", "courier: true",
                       "delivery spiders present", "delivery spiders grow legs with orbit",
                       "updateOctoArms", "spiderLegIK", "octopus arms simulated"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        html = (ROOT / "starring.html").read_text("utf-8")
        self.assertIn("SPIDER COURIERS", html)
        self.assertIn("SPIDER COURIER", html)

    def test_code_approval_and_cargo_layers_are_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ("loadCodeRuns", "X-Agent-Office-Session", "S.codeList",
                       "drawCodeUplinks", "drawCodeNodes", "drawApprovalLinks", "drawApprovalNodes",
                       "drawArtifactNodes", "selectedCode", "selectedApproval", "selectedArtifact",
                       "code runs present", "approval ring nodes", "cargo shards", "code HUD rows"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        html = (ROOT / "starring.html").read_text("utf-8")
        for needle in ("FLIGHT OPS", "starCodeList", "opsCode", "opsReview", "opsComments", "opsCargo"):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        model = (ROOT / "src" / "starring-model.js").read_text("utf-8")
        for needle in ("normalizeCodeRuns", "normalizeApprovals", "normalizeArtifacts",
                       "reviewComments", "checkpoint", "codeRuns", "cargoSummary"):
            with self.subTest(needle=needle):
                self.assertIn(needle, model)
        css = (ROOT / "starring.css").read_text("utf-8")
        for needle in (".star-ops-strip", ".star-code-row", ".star-selected-comment"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_calm_observatory_visual_system_is_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ("const WEB = { spokes: 12, rings: 4 }", "function calmColor",
                       "const showLabel = hovered || (selected && (S.agentLabel || S.W < 680))",
                       "S.agentLabel = false", "S.agentLabel = true",
                       "task.status === \"done\" && !focus", "run.status === \"done\" && !focus",
                       "function catmullRom", "function smoothArmPoints",
                       "S.agentList.slice()", "drawCoreReadout()", "armGrad",
                       "calmColor(route.color, 0.58)", "crawler.accent || crawler.color"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        self.assertLess(js.index("drawBloom();"), js.index("drawCoreReadout();"))
        html = (ROOT / "starring.html").read_text("utf-8")
        self.assertIn('id="starGateMini"', html)
        css = (ROOT / "starring.css").read_text("utf-8")
        for needle in (".star-gate-mini", "opacity: 0.045", "--teal: #6fcbbd", "--pink: #b99aa6"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)
        model = (ROOT / "src" / "starring-model.js").read_text("utf-8")
        for needle in ('const PALETTE = ["#6fcbbd"', "function softColor",
                       'color: "#6fcbbd"', 'color: "#e6b86c"'):
            with self.subTest(needle=needle):
                self.assertIn(needle, model)

    def test_control_actions_are_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ("function postJson", "async function performStarAction",
                       "const INITIAL_SELECT = params.get(\"select\")",
                       "function applyInitialSelection",
                       'data-star-action="approve"', 'data-star-action="reject"',
                       'data-star-action="commit"', 'id="starActionNote"',
                       'id="starApprovalOption"', "/approvals/", "/resolve",
                       "/code/runs/", "/commit", "S.acting",
                       "DEMO ORBIT · 只读演示", "LIVE ORBIT required",
                       "loadLive(S.selectedMission)", "keepSelection: true"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        model = (ROOT / "src" / "starring-model.js").read_text("utf-8")
        self.assertIn("optionItems", model)
        css = (ROOT / "starring.css").read_text("utf-8")
        for needle in (".star-actions", ".star-action-btn", ".star-action-input",
                       ".star-action-select", ".star-action-note", ".star-action-btn.danger"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_gate_queue_and_code_control_actions_are_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ('data-star-action="continue"', 'data-star-action="stop"',
                       'id="starActionFeedback"', "/code/runs/", "/continue", "/stop",
                       "$(\"starGateQueue\")", "data-star-approval", "opsGates",
                       "STOP RUN", "CONTINUE", "APPROVE &amp; COMMIT"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        html = (ROOT / "starring.html").read_text("utf-8")
        for needle in ('id="starGateQueue"', 'id="opsGates"', "BOSS GATES"):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        css = (ROOT / "starring.css").read_text("utf-8")
        for needle in (".star-gate-queue-row", ".star-gate-queue-copy", ".star-gate-empty",
                       "@media (max-height: 820px)"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_push_and_pr_actions_are_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ('data-star-action="push"', 'data-star-action="pr"',
                       'PUSH BRANCH', 'OPEN PR', "/push", "/pr", "star-action-link",
                       "committedAt", "pushedAt", "pushedBranch", "prUrl",
                       "PR OPEN", "PR READY", "NOT PUSHED"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        model = (ROOT / "src" / "starring-model.js").read_text("utf-8")
        for needle in ("committedAt:", "pushedAt:", "pushedBranch:", "mergeCommit:", "prUrl:"):
            with self.subTest(needle=needle):
                self.assertIn(needle, model)
        css = (ROOT / "starring.css").read_text("utf-8")
        self.assertIn(".star-action-link", css)

    def test_launch_run_console_is_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ("async function openLaunch", "async function submitLaunch",
                       "function renderLaunchWorkspaces", "function toggleLaunchExecutor",
                       "renderLaunchWorkspaces()", '"/code/runs"', "starLaunchWorkspace",
                       "starLaunchPrompt", "starLaunchExecutor", "starLaunchProvider",
                       "starLaunchAgent", "starLaunchPermission", "launchBusy"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        html = (ROOT / "starring.html").read_text("utf-8")
        for needle in ('id="starLaunchBtn"', 'id="starLaunchForm"', 'id="starLaunchWorkspace"',
                       'id="starLaunchPrompt"', 'id="starLaunchExecutor"',
                       'id="starLaunchProvider"', 'id="starLaunchAgent"',
                       'id="starLaunchPermission"', "LAUNCH RUN", "START RUN"):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        css = (ROOT / "starring.css").read_text("utf-8")
        for needle in (".star-launch", ".star-launch-panel", ".star-launch-row",
                       ".star-launch-btn", ".star-launch-form textarea"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_bulk_gate_actions_are_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ("selectedApprovals", "function renderGateQueue", "async function performBulkApproval",
                       'data-star-bulk="approved"', 'data-star-bulk="rejected"',
                       "data-star-approval-select", "starBulkAll", "BULK APPROVING",
                       "BULK DONE", "DECISION 审批需单独处理",
                       'approval.type !== "decision"'):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        html = (ROOT / "starring.html").read_text("utf-8")
        self.assertIn('id="starBulkBar"', html)
        css = (ROOT / "starring.css").read_text("utf-8")
        for needle in (".star-bulk-bar", ".star-bulk-all", ".star-gate-pick",
                       "grid-template-columns: 10px 5px minmax(0, 1fr) auto"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)
        model = (ROOT / "src" / "starring-model.js").read_text("utf-8")
        for needle in ('"发布账号登录授权"', 'scopes: ["repo:write", "deploy:production"]'):
            with self.subTest(needle=needle):
                self.assertIn(needle, model)

    def test_add_workspace_is_wired(self):
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        for needle in ("async function addLaunchWorkspace", '"/code/workspaces"',
                       "starLaunchPath", "starLaunchName", "starLaunchAddBtn",
                       "WORKSPACE ADDED", "ADD FAILED"):
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        html = (ROOT / "starring.html").read_text("utf-8")
        for needle in ('id="starLaunchAdd"', 'id="starLaunchPath"',
                       'id="starLaunchName"', 'id="starLaunchAddBtn"', "ADD REPOSITORY"):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        css = (ROOT / "starring.css").read_text("utf-8")
        for needle in (".star-launch-add", ".star-launch-add-row"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_no_obvious_console_error_fixture(self):
        # Keep the browser self-test hook wired; the page flips its title to
        # PASS only after the canvas/model/self-check assertions run.
        js = (ROOT / "src" / "starring.js").read_text("utf-8")
        self.assertIn("runSelfTest", js)
        self.assertIn('document.title = failed ? "FAIL" : "PASS"', js)
        self.assertIn("getImageData", js)


if __name__ == "__main__":
    unittest.main()
