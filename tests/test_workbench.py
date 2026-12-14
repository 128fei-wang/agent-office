#!/usr/bin/env python3
"""Static checks for the Orca-style Workbench surface."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent.parent


class WorkbenchTest(unittest.TestCase):
    def test_page_and_server_are_wired(self):
        html = (ROOT / "workbench.html").read_text("utf-8")
        for needle in ("wbProjects", "wbTabs", "wbFilesPanel", "wbFileTree",
                       "wbFileEditBtn", "wbFileEditor", "wbFileSaveBtn",
                       "wbFileCancelBtn", "wbFileDirty", "wbFileError",
                       "data-wb-view=\"terminal\"", "data-wb-mobile=\"chat\"",
                       "wbNewPrompt", "wbNewPath", "wbPickBtn", "wbSendBtn",
                       "wbSplitBtn", "wbPty", "wbXterm", "wbTermTabList", "wbTermNewBtn",
                       "wbSplitHandle", "wbThemeBtn", "wbConvView", "vendor/xterm/xterm.js",
                       "wbConvSearchBar", "wbConvSearch", "wbConvTools", "wbConvQuote",
                       "wbConvFiles", "wbConvAttachBtn", "wbConvFileInput",
                       "wbGroupBtn", "wbGroupDrawer", "wbGroupTitle", "wbGroupMembers",
                       "wbGroupModal", "wbNewGroupTitle", "wbCreateGroupBtn",
                       "wbGroupAnnouncement", "wbGroupReplyMode", "wbGroupMemory",
                       "wbGroupAvatarText", "wbGroupAvatarColor",
                       "wbEmojiMenu", "wbDropZone", "wbReactionMenu", "wbNewGroupKind",
                       "wbTeamBtn", "wbTeamModal", "wbTeamList", "wbTeamTemplates", "wbTeamPersona",
                       "wbEmptyTeamBtn", "wbEmptyOrchBtn", "team.html", "wbTeamExportBtn", "wbTeamImportBtn", "wbTeamImportFile",
                       "wbPrefsBtn", "wbPrefsModal", "wbPrefsDefaultView", "wbPrefsResetSplit",
                       "wbOrchBtn", "wbOrchModal", "wbOrchObjective", "wbOrchCreateBtn", "wbOrchRaceCmd", "wbOrchPaths", "wbOrchTools", "wbOrchAddWorkspace", "wbOrchUseCodex",
                       "wbTeamNewGroupBtn", "wb-empty-steps",
                       "wbTeamProvider", "wbTeamSaveBtn",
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
            '"/approvals"',
            '/resolve',
            '"/missions/agents"',
            '"/conversations/search',
            "loadConversation",
            "loadAllSeq",
            "loadDetailSeq",
            "loadConversationSeq",
            "sendConversationMessage",
            "loadConversationApprovals",
            "resolveConversationApproval",
            "handleConversationFiles",
            "applyConversationSearch",
            "queueGlobalSearch",
            "renderConvTools",
            "openGroupDrawer",
            "saveGroupSettings",
            "createNewGroup",
            "deleteCurrentGroup",
            "memberIds",
            "attachmentIds",
            "X-Filename",
            'searchParams.set("session"',
            "saveMessageEdit",
            "deleteConversationMessage",
            "toggleMessageReaction",
            "renderNewGroupKind",
            "data-wb-msg-edit",
            "data-wb-msg-delete",
            "data-wb-msg-react",
            "/react",
            "data-wb-new-kind",
            "data-wb-msg-quote",
            "openTeamStudio",
            "applyTeamTemplate",
            "buildTeamExport",
            "importTeamPayload",
            "downloadTeamExport",
            "applyPrefs",
            "openOrchestration",
            "registerOrchWorkspace",
            "fillOrchCodex",
            "renderOrchWorkspaces",
            "dispatchOrchTask",
            "raceOrchTask",
            "resolveOrchGate",
            "openPrefs",
            "DEFAULT_VIEW_KEY",
            "TEAM_TEMPLATES",
            "saveTeamAgent",
            "deleteTeamAgent",
            'managed: true',
            "persona",
            "data-wb-search-msg",
            "data-wb-emoji",
            "data-wb-conv-pin",
            "data-wb-conv-mute",
            "data-wb-approve",
            "activeType",
            "data-wb-conv",
            'op: "start"',
            'op: "input"',
            'op: "resize"',
            "renderMarkdown",
            "openFile",
            "saveFile",
            "/file?path=",
            "未保存",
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
        self.assertTrue((ROOT / "dev-workbench-editor.html").exists())
        self.assertTrue((ROOT / "dev-merge-e2e.html").exists())
        for asset in ("xterm.js", "xterm.css", "addon-fit.js", "LICENSE"):
            self.assertTrue((ROOT / "vendor" / "xterm" / asset).exists(), asset)

    def test_workbench_has_orca_style_views(self):
        css = (ROOT / "workbench.css").read_text("utf-8")
        for needle in (".wb-app", ".wb-tabbar", ".wb-side", ".wb-projects",
                       ".wb-thread", ".wb-composer", ".wb-files", ".wb-file-tree",
                       ".wb-split-handle", ".wb-term-tab", ".wb-pty",
                       ".wb-conv-row", ".wb-conv-info", ".wb-conv-msg",
                       ".wb-conv-searchbar", ".wb-conv-file", ".wb-conv-quote-msg",
                       ".wb-conv-approval", ".wb-conv-attach-file",
                       ".wb-search-result", ".wb-drawer", ".wb-group-members",
                       ".wb-emoji-menu", ".wb-drop-zone", ".wb-reaction",
                       ".wb-edit-box", ".wb-conv-tombstone", ".wb-group-kind",
                       ".wb-team-entry", ".wb-team-layout", ".wb-team-item", ".wb-team-templates",
                       ".wb-prefs-card", ".wb-prefs-seg", ".wb-orch-layout", ".wb-orch-task", ".wb-orch-gate", ".wb-orch-diffbox", ".wb-orch-workspace", ".wb-empty-steps",
                       "overflow-wrap: anywhere",
                       "grid-template-columns: minmax(0, 1fr) !important",
                       "@media (max-width: 720px)"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_group_shortcut_routes_to_workbench(self):
        shell = (ROOT / "src" / "shell.js").read_text("utf-8")
        self.assertIn("class WorkbenchLinks", shell)
        self.assertIn("workbench.html", shell)
        self.assertIn("openGroupPicker", shell)
        self.assertIn("openTeamStudio", shell)
        self.assertIn("studio=team", shell)
        index = (ROOT / "index.html").read_text("utf-8")
        self.assertIn("data-rail-chat-open", index)
        self.assertIn("featureWorkbenchShortcut", index)
        self.assertNotIn('data-rail-section="chat"', index)
        self.assertNotIn("chatHubRoot", index)
        self.assertNotIn("chat-hub.js", index)

    def test_pages_workflow_ships_workbench(self):
        workflow = (ROOT / ".github" / "workflows" / "pages.yml").read_text("utf-8")
        self.assertIn("workbench.html", workflow)
        self.assertIn("workbench.css", workflow)
        self.assertIn("vendor", workflow)


if __name__ == "__main__":
    unittest.main()
