#!/usr/bin/env python3
"""Unit tests for Code Workspace worktree placement, setup and options."""
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import code_workspace
import local_agents


class CodeWorkspacePlacementTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-cw-test-"))
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Code Test")
        self.git("config", "user.email", "code@example.test")
        (self.repo / "README.md").write_text("base\n", encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-qm", "base")
        self.git("checkout", "-qb", "release")
        (self.repo / "release.txt").write_text("release branch\n", encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-qm", "release")
        self.release_head = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("checkout", "-q", "-")
        (self.repo / "main.txt").write_text("main branch\n", encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-qm", "main")
        self.state = self.tmp / "state"
        self.runner_log = self.tmp / "runner-args.json"
        self.fake_runner = self.tmp / "fake-runner.py"
        self.fake_runner.write_text(
            "import json, pathlib, sys\n"
            "pathlib.Path(%r).write_text(json.dumps(sys.argv), encoding='utf-8')\n"
            % str(self.runner_log),
            encoding="utf-8",
        )
        self.store = code_workspace.CodeWorkspaceStore(
            self.state, runner_path=self.fake_runner)
        self.workspace = self.store.add_workspace(str(self.repo), "Test Repo")
        self.pids = []

    def tearDown(self):
        for pid in self.pids:
            if not pid:
                continue
            try:
                os.waitpid(pid, 0)
            except (ChildProcessError, OSError):
                pass
        shutil.rmtree(self.tmp, ignore_errors=True)

    def git(self, *args, cwd=None):
        result = subprocess.run(
            ["git", "-C", str(cwd or self.repo), *args],
            capture_output=True, text=True, timeout=20)
        if args[:1] not in (("status",), ("rev-parse",), ("worktree",)):
            if result.returncode != 0:
                self.fail(result.stderr or result.stdout)
        return result

    def start(self, **body):
        payload = {
            "prompt": "test placement",
            "agentCmd": "true",
            "permission": "review",
        }
        payload.update(body)
        run = self.store.start_run(self.workspace["id"], payload)
        self.pids.append(int(run.get("pid") or 0))
        return run

    def retire(self, run):
        pid = int(run.get("pid") or 0)
        if pid:
            try:
                os.waitpid(pid, 0)
            except (ChildProcessError, OSError):
                pass
        return self.store.get_run(run["id"])

    def test_base_branch_validates_and_creates_from_requested_branch(self):
        run = self.start(baseBranch="release")
        self.assertEqual(run["baseBranch"], "release")
        self.assertEqual(run["baseCommit"], self.release_head)
        head = self.git("rev-parse", "HEAD", cwd=run["worktree"]).stdout.strip()
        self.assertEqual(head, self.release_head)
        self.assertTrue((Path(run["worktree"]) / "release.txt").is_file())

        with self.assertRaises(code_workspace.CodeWorkspaceError) as raised:
            self.start(baseBranch="missing-branch")
        self.assertEqual(raised.exception.code, "base_branch_not_found")
        self.assertEqual(raised.exception.stage, "base_branch")
        self.assertEqual(raised.exception.status, 404)

        with self.assertRaises(code_workspace.CodeWorkspaceError) as raised:
            self.start(baseBranch="bad branch;rm -rf /")
        self.assertEqual(raised.exception.code, "bad_base_branch")
        self.assertEqual(raised.exception.stage, "base_branch")
        self.assertEqual(raised.exception.status, 400)

    def test_setup_hook_runs_once_records_evidence_and_reuses_marker(self):
        counter = self.tmp / "setup-count.txt"
        command = (
            "printf x >> %s; printf 'setup-ok\\n'" %
            shlex.quote(str(counter)))
        first = self.start(setupCommand=command, setupKey="setup-chain-1")
        self.assertEqual(first["setupStatus"], "succeeded")
        self.assertTrue(first["setupExecuted"])
        self.assertFalse(first["setupReused"])
        self.assertEqual(first["setupExitCode"], 0)
        self.assertIn("setup-ok", first["setupOutput"])
        self.assertTrue(Path(first["setupLog"]).is_file())
        self.assertEqual(counter.read_text("utf-8"), "x")

        # Retry/continuation-like start with the same setupKey creates a new
        # worktree but must not execute the hook again.
        second = self.start(setupCommand=command, setupKey="setup-chain-1")
        self.assertEqual(second["setupStatus"], "succeeded")
        self.assertFalse(second["setupExecuted"])
        self.assertTrue(second["setupReused"])
        self.assertEqual(second["setupReusedFromRunId"], first["id"])
        self.assertEqual(counter.read_text("utf-8"), "x")

        # Reusing an existing worktree never runs setup on it a second time.
        self.retire(first)
        reused = self.start(
            setupCommand=command, setupKey="setup-other",
            worktreeMode="reuse", worktree=first["worktree"])
        self.assertTrue(reused["worktreeReused"])
        self.assertEqual(reused["setupStatus"], "reused_worktree")
        self.assertFalse(reused["setupExecuted"])
        self.assertEqual(counter.read_text("utf-8"), "x")

        fail_counter = self.tmp / "setup-fail-count.txt"
        failing = (
            "printf y >> %s; echo setup-boom >&2; exit 7" %
            shlex.quote(str(fail_counter)))
        with self.assertRaises(code_workspace.CodeWorkspaceError) as raised:
            self.start(setupCommand=failing, setupKey="setup-chain-fail")
        error = raised.exception
        self.assertEqual(error.code, "setup_failed")
        self.assertEqual(error.stage, "worktree_setup")
        self.assertEqual(error.status, 502)
        self.assertEqual(error.details.get("setupExitCode"), 7)
        self.assertIn("setup-boom", error.details.get("setupOutput", ""))
        self.assertEqual(fail_counter.read_text("utf-8"), "y")

        # A failed marker is terminal for that setupKey; retrying must not
        # execute the hook again or pretend setup succeeded.
        with self.assertRaises(code_workspace.CodeWorkspaceError) as again:
            self.start(setupCommand=failing, setupKey="setup-chain-fail")
        self.assertEqual(again.exception.code, "setup_failed")
        self.assertEqual(again.exception.details.get("setupExitCode"), 7)
        self.assertEqual(fail_counter.read_text("utf-8"), "y")

        with self.assertRaises(code_workspace.CodeWorkspaceError) as changed:
            self.start(setupCommand="printf changed", setupKey="setup-chain-1")
        self.assertEqual(changed.exception.code, "setup_command_mismatch")
        self.assertEqual(changed.exception.stage, "worktree_setup")
        self.assertEqual(counter.read_text("utf-8"), "x")

    def test_model_and_effort_are_applied_to_real_builtin_command_templates(self):
        claude_cmd = local_agents._command(
            local_agents._CANDIDATES[0]["command"], "/tmp/bin/claude")
        codex_cmd = local_agents._command(
            local_agents._CANDIDATES[1]["command"], "/tmp/bin/codex")

        claude = self.start(
            agentCmd=claude_cmd, model="claude-sonnet-4-5", effort="high")
        self.assertTrue(claude["modelApplied"])
        self.assertTrue(claude["effortApplied"])
        self.assertIn("--model claude-sonnet-4-5", claude["agentCmd"])
        self.assertIn("--effort high", claude["agentCmd"])
        self.assertTrue(claude["runtimeOptions"].get("modelApplied"))
        self.assertTrue(claude["runtimeOptions"].get("effortApplied"))

        codex = self.start(
            agentCmd=codex_cmd, model="gpt-5-codex", effort="xhigh")
        self.assertTrue(codex["modelApplied"])
        self.assertTrue(codex["effortApplied"])
        self.assertIn("--model gpt-5-codex", codex["agentCmd"])
        self.assertIn(
            """-c 'model_reasoning_effort="xhigh"'""", codex["agentCmd"])

        custom = self.start(
            agentCmd="true", model="gpt-5", effort="high")
        self.assertEqual(custom["agentCmd"], "true")
        self.assertFalse(custom["modelApplied"])
        self.assertFalse(custom["effortApplied"])
        self.assertEqual(custom["ignoredModel"], "gpt-5")
        self.assertEqual(custom["ignoredEffort"], "high")
        self.assertIn("ignored", custom["modelNote"])

        with self.assertRaises(code_workspace.CodeWorkspaceError) as bad_model:
            self.start(agentCmd="true", model="bad model;rm")
        self.assertEqual(bad_model.exception.code, "bad_model")
        with self.assertRaises(code_workspace.CodeWorkspaceError) as bad_effort:
            self.start(agentCmd="true", effort="impossible")
        self.assertEqual(bad_effort.exception.code, "bad_effort")

    def test_reuse_existing_worktree_and_create_child_under_parent(self):
        parent = self.start()
        parent_tree = Path(parent["worktree"])
        (parent_tree / "parent-dirty.txt").write_text(
            "from parent\n", encoding="utf-8")
        worktrees_before = self.git("worktree", "list", "--porcelain").stdout

        child = self.start(
            worktreeMode="new-child",
            parentWorktree=str(parent_tree),
            parentCodeRunId=parent["id"],
            parentDispatchId="disp-parent",
        )
        self.assertEqual(child["worktreeMode"], "new-child")
        parent_resolved = parent_tree.resolve()
        self.assertEqual(child["parentWorktree"], str(parent_resolved))
        self.assertEqual(child["parentRunId"], parent["id"])
        self.assertEqual(child["parentDispatchId"], "disp-parent")
        child_tree = Path(child["worktree"])
        self.assertEqual(
            child_tree.parent, parent_resolved / ".agent-office" / "children")
        self.assertEqual(
            (child_tree / "parent-dirty.txt").read_text("utf-8"),
            "from parent\n")
        # The nested namespace is excluded from the parent worktree, so the
        # parent's diff remains clean while the child inherits its state.
        parent_status = self.git(
            "status", "--porcelain", cwd=parent_tree).stdout
        self.assertIn("parent-dirty.txt", parent_status)
        self.assertNotIn(".agent-office", parent_status)

        self.retire(parent)
        reused = self.start(
            worktreeMode="reuse", worktree=str(parent_tree))
        self.assertTrue(reused["worktreeReused"])
        self.assertEqual(reused["worktree"], str(parent_resolved))
        self.assertEqual(reused["branch"], parent["branch"])
        self.assertEqual(reused["baseCommit"], parent["baseCommit"])
        worktrees_after = self.git("worktree", "list", "--porcelain").stdout
        # Only the child added a worktree; reuse did not create another.
        self.assertEqual(
            worktrees_after.count("worktree "),
            worktrees_before.count("worktree ") + 1)

        self.retire(reused)
        by_branch = self.start(
            worktreeMode="reuse", branch=parent["branch"])
        self.assertTrue(by_branch["worktreeReused"])
        self.assertEqual(by_branch["worktree"], str(parent_resolved))

    def test_worktree_inspection_and_safe_release_guards_unmerged_work(self):
        clean = self.start()
        self.retire(clean)
        clean_info = self.store.inspect_worktree(clean["id"])
        self.assertTrue(clean_info["exists"])
        self.assertTrue(clean_info["registered"])
        self.assertFalse(clean_info["dirty"])
        self.assertFalse(clean_info["unmerged"])
        self.assertTrue(clean_info["safeToRelease"])
        released = self.store.release_run_worktree(
            clean["id"], reason="test_cleanup", released_by="tester")
        self.assertTrue(released["ok"])
        self.assertTrue(released["released"])
        self.assertFalse(Path(clean["worktree"]).exists())
        repeat = self.store.release_run_worktree(
            clean["id"], reason="repeat", released_by="tester")
        self.assertTrue(repeat["ok"])
        self.assertTrue(repeat["already"])
        self.assertEqual(
            self.store.get_run(clean["id"])["worktreeState"], "released")
        reloaded = code_workspace.CodeWorkspaceStore(
            self.state, runner_path=self.fake_runner)
        persisted_clean = reloaded.get_run(clean["id"])
        self.assertEqual(persisted_clean["worktreeState"], "released")
        self.assertTrue(persisted_clean["worktreeReleasedAt"])

        dirty = self.start()
        self.retire(dirty)
        dirty_tree = Path(dirty["worktree"])
        (dirty_tree / "notes.txt").write_text("keep me\n", encoding="utf-8")
        dirty_info = self.store.inspect_worktree(dirty["id"])
        self.assertTrue(dirty_info["dirty"])
        self.assertTrue(dirty_info["uncommitted"])
        self.assertFalse(dirty_info["safeToRelease"])
        self.assertIn("uncommitted_changes", dirty_info["retainReasons"])
        retained = self.store.release_run_worktree(
            dirty["id"], reason="test_cleanup", released_by="tester")
        self.assertTrue(retained["ok"])
        self.assertFalse(retained["released"])
        self.assertTrue(retained["retained"])
        self.assertEqual(retained["reason"], "uncommitted_changes")
        self.assertTrue(dirty_tree.is_dir())
        self.assertTrue((dirty_tree / "notes.txt").is_file())
        self.assertEqual(
            self.store.get_run(dirty["id"])["worktreeState"], "retained")

        (dirty_tree / "notes.txt").unlink()
        cleaned_after_resolution = self.store.release_run_worktree(
            dirty["id"], reason="retry_cleanup", released_by="tester")
        self.assertTrue(cleaned_after_resolution["released"])
        self.assertFalse(dirty_tree.exists())

        unmerged = self.start()
        self.retire(unmerged)
        unmerged_tree = Path(unmerged["worktree"])
        (unmerged_tree / "committed.txt").write_text(
            "committed but not merged\n", encoding="utf-8")
        self.git("add", "-A", cwd=unmerged_tree)
        self.git("commit", "-qm", "worker commit", cwd=unmerged_tree)
        unmerged_info = self.store.inspect_worktree(unmerged["id"])
        self.assertFalse(unmerged_info["dirty"])
        self.assertTrue(unmerged_info["unmerged"])
        self.assertFalse(unmerged_info["merged"])
        self.assertIn("unmerged_changes", unmerged_info["retainReasons"])
        unmerged_release = self.store.release_run_worktree(
            unmerged["id"], reason="test_cleanup", released_by="tester")
        self.assertFalse(unmerged_release["released"])
        self.assertTrue(unmerged_release["retained"])
        self.assertEqual(unmerged_release["reason"], "unmerged_changes")
        self.assertTrue(unmerged_tree.is_dir())
        self.assertEqual(
            self.git("rev-parse", "HEAD", cwd=unmerged_tree).stdout.strip(),
            unmerged_info["head"])

        shared = self.start()
        self.retire(shared)
        reused = self.start(
            worktreeMode="reuse", worktree=shared["worktree"])
        self.retire(reused)
        shared_info = self.store.inspect_worktree(shared["id"])
        self.assertIn("shared_worktree", shared_info["retainReasons"])
        self.assertTrue(shared_info["sharedRefs"])
        shared_release = self.store.release_run_worktree(
            shared["id"], reason="test_cleanup", released_by="tester")
        self.assertFalse(shared_release["released"])
        self.assertIn("shared_worktree", shared_release["reasons"])
        self.assertTrue(Path(shared["worktree"]).is_dir())

        failing = self.start()
        self.retire(failing)
        original_git = self.store._git

        def fail_remove(cwd, *args, timeout=30):
            if tuple(args[:2]) == ("worktree", "remove"):
                return subprocess.CompletedProcess(
                    ["git"], 1, "", "simulated worktree remove failure")
            return original_git(cwd, *args, timeout=timeout)

        with mock.patch.object(self.store, "_git", side_effect=fail_remove):
            failed_release = self.store.release_run_worktree(
                failing["id"], reason="test_cleanup", released_by="tester")
        self.assertFalse(failed_release["ok"])
        self.assertFalse(failed_release["released"])
        self.assertEqual(failed_release["state"], "release_failed")
        self.assertEqual(failed_release["reason"], "remove_failed")
        self.assertIn("simulated", failed_release["error"])
        self.assertTrue(Path(failing["worktree"]).is_dir())
        failed_run = self.store.get_run(failing["id"])
        self.assertEqual(failed_run["worktreeState"], "retained")
        self.assertEqual(failed_run["worktreeRetainReason"], "remove_failed")

        with self.assertRaises(code_workspace.CodeWorkspaceError) as main_tree:
            self.start(worktreeMode="reuse", worktree=str(self.repo))
        self.assertEqual(main_tree.exception.code, "worktree_is_main")
        with self.assertRaises(code_workspace.CodeWorkspaceError) as missing:
            self.start(
                worktreeMode="reuse",
                worktree=str(self.tmp / "does-not-exist"))
        self.assertEqual(missing.exception.code, "worktree_not_found")

    def test_readiness_probe_success_failure_timeout_and_validation(self):
        marker = self.tmp / "readiness-ready.marker"
        success = self.start(
            setupCommand="printf setup > " + shlex.quote(str(marker)),
            setupKey="readiness-setup",
            readinessCommand=(
                "test -f %s && printf readiness-ok" % shlex.quote(str(marker))),
            readinessTimeout=2,
        )
        self.assertEqual(success["readinessStatus"], "ready")
        self.assertTrue(success["readinessReady"])
        self.assertTrue(success["readinessProbed"])
        self.assertEqual(success["readinessExitCode"], 0)
        self.assertIn("readiness-ok", success["readinessOutput"])
        self.assertTrue(Path(success["readinessLog"]).is_file())
        self.assertEqual(success["setupStatus"], "succeeded")

        with self.assertRaises(code_workspace.CodeWorkspaceError) as failed:
            self.start(
                readinessCommand="echo readiness-bad >&2; exit 7",
                readinessTimeout=2,
            )
        error = failed.exception
        self.assertEqual(error.code, "readiness_failed")
        self.assertEqual(error.stage, "readiness")
        self.assertEqual(error.status, 502)
        self.assertFalse(error.details["readinessReady"])
        self.assertTrue(error.details["readinessProbed"])
        self.assertEqual(error.details["readinessStatus"], "failed")
        self.assertEqual(error.details["readinessExitCode"], 7)
        self.assertIn("readiness-bad", error.details["readinessOutput"])
        failed_run = self.store.get_run(error.details["codeRunId"])
        self.assertEqual(failed_run["status"], "failed")
        self.assertEqual(failed_run["failReason"], "readiness_failed")
        self.assertEqual(failed_run["failedStage"], "readiness")
        self.assertFalse(failed_run["readinessReady"])
        self.assertTrue(failed_run["readinessProbed"])

        started = time.time()
        with self.assertRaises(code_workspace.CodeWorkspaceError) as timed_out:
            self.start(
                readinessCommand="sleep 2; printf never",
                readinessTimeout=0.2,
            )
        elapsed = time.time() - started
        self.assertLess(elapsed, 1.5)
        self.assertEqual(timed_out.exception.code, "readiness_timeout")
        self.assertEqual(timed_out.exception.stage, "readiness")
        self.assertEqual(
            timed_out.exception.details["readinessStatus"], "timeout")
        self.assertFalse(timed_out.exception.details["readinessReady"])
        self.assertTrue(timed_out.exception.details["readinessProbed"])

        with self.assertRaises(code_workspace.CodeWorkspaceError) as bad_timeout:
            self.start(readinessCommand="true", readinessTimeout=0)
        self.assertEqual(bad_timeout.exception.code, "bad_readiness_timeout")
        self.assertEqual(bad_timeout.exception.stage, "readiness")

    def test_folder_project_registration_placement_and_real_diff(self):
        folder = self.tmp / "multi-repo-project"
        folder.mkdir()
        for name in ("api", "web"):
            child = folder / name
            child.mkdir()
            self.git("init", "-q", cwd=child)
            (child / "README.md").write_text(name + "\n", encoding="utf-8")
        (folder / "notes.md").write_text("root notes\n", encoding="utf-8")

        with self.assertRaises(code_workspace.CodeWorkspaceError) as not_git:
            self.store.add_workspace(str(folder), "Folder")
        self.assertEqual(not_git.exception.code, "not_git")
        with self.assertRaises(code_workspace.CodeWorkspaceError) as bad_mode:
            self.store.add_workspace(
                str(folder), "Folder", project_mode="workspace")
        self.assertEqual(bad_mode.exception.code, "bad_project_mode")
        with self.assertRaises(code_workspace.CodeWorkspaceError) as missing:
            self.store.add_workspace(
                str(self.tmp / "missing-folder"), "Missing",
                project_mode="folder")
        self.assertEqual(missing.exception.code, "bad_path")
        self.assertEqual(missing.exception.status, 404)

        workspace = self.store.add_workspace(
            str(folder), "Folder Project", project_mode="folder")
        self.assertEqual(workspace["projectMode"], "folder")
        self.assertFalse(workspace["worktreeRequired"])
        self.assertFalse(workspace["worktreeSupported"])
        self.assertEqual(workspace["base"], "")
        self.assertEqual(workspace["remote"], "")
        self.assertEqual(
            self.store.add_workspace(
                str(folder), "Folder Project", project_mode="folder")["id"],
            workspace["id"])

        for conflict_body in (
                {"baseBranch": "main"},
                {"worktreeMode": "reuse", "worktree": str(folder)},
                {"parentCodeRunId": "cr-parent"}):
            with self.assertRaises(
                    code_workspace.CodeWorkspaceError) as conflict:
                self.store.start_run(workspace["id"], {
                    "prompt": "conflict",
                    "agentCmd": "true",
                    **conflict_body,
                })
            self.assertEqual(conflict.exception.code, "folder_no_worktree")
            self.assertEqual(conflict.exception.stage, "worktree")
        self.assertFalse((folder / ".git").exists())

        fake = self.store.start_run(workspace["id"], {
            "prompt": "folder placement",
            "agentCmd": "true",
        })
        self.pids.append(int(fake.get("pid") or 0))
        self.assertEqual(fake["projectMode"], "folder")
        self.assertEqual(fake["worktreeMode"], "folder")
        self.assertEqual(Path(fake["worktree"]).resolve(), folder.resolve())
        self.assertEqual(fake["branch"], "")
        self.assertEqual(fake["baseCommit"], "")
        self.assertFalse((folder / ".git").exists())

        real_state = self.tmp / "folder-real-state"
        real_runner = Path(__file__).resolve().parent.parent / "runner.py"
        real_store = code_workspace.CodeWorkspaceStore(
            real_state, runner_path=real_runner)
        real_workspace = real_store.add_workspace(
            str(folder), "Folder Real", project_mode="folder")
        real_run = real_store.start_run(real_workspace["id"], {
            "prompt": "write a folder file",
            "agentCmd": (
                "printf 'api-change\\n' >> api/README.md; "
                "printf 'folder-output\\n' > created.txt"),
            "noTests": True,
        })
        deadline = time.time() + 20
        current = real_run
        while time.time() < deadline:
            current = real_store.get_run(real_run["id"])
            if current["status"] in ("waiting_approval", "failed",
                                     "done", "stopped"):
                break
            time.sleep(0.1)
        if current.get("pid"):
            try:
                os.waitpid(int(current["pid"]), 0)
            except (ChildProcessError, OSError):
                pass
        self.assertEqual(current["status"], "waiting_approval", current)
        self.assertEqual(current["projectMode"], "folder")
        self.assertEqual(current["worktreeMode"], "folder")
        self.assertIn("created.txt", current.get("diff") or "")
        self.assertIn("folder-output", current.get("diff") or "")
        self.assertIn("api/README.md", current.get("diff") or "")
        self.assertIn("api-change", current.get("diff") or "")
        self.assertTrue((folder / "created.txt").is_file())
        self.assertFalse((folder / ".git").exists())
        with mock.patch.object(
                real_store, "_git",
                side_effect=AssertionError("folder acceptance must not call git")):
            accepted = real_store.mark_folder_accepted(real_run["id"])
            repeated = real_store.mark_folder_accepted(real_run["id"])
            reread = real_store.get_run(real_run["id"])
        self.assertEqual(accepted["status"], "done")
        self.assertTrue(accepted.get("acceptedAt"))
        self.assertEqual(repeated.get("acceptedAt"), accepted["acceptedAt"])
        self.assertEqual(reread["status"], "done")
        self.assertEqual(reread.get("acceptedAt"), accepted["acceptedAt"])
        self.assertEqual(reread.get("committedAt"), "")
        self.assertEqual(reread.get("mergeCommit"), "")
        self.assertFalse((folder / ".git").exists())

    def test_builtin_agent_permission_mode_capability_is_enforced(self):
        gemini_cmd = local_agents._command(
            local_agents._CANDIDATES[2]["command"], "/tmp/bin/gemini")
        before = len(self.store.data["runs"])
        for mode in ("supervised", "auto", "full"):
            with self.subTest(mode=mode):
                with self.assertRaises(code_workspace.CodeWorkspaceError) as raised:
                    self.start(agentCmd=gemini_cmd, permissionMode=mode)
                self.assertEqual(
                    raised.exception.code, "permission_mode_unsupported")
                self.assertEqual(raised.exception.status, 409)
                self.assertEqual(raised.exception.stage, "agent_options")
                self.assertEqual(
                    raised.exception.details.get("agent"), "gemini")
                self.assertEqual(
                    raised.exception.details.get("permissionModes"),
                    ["auto-edits"])
        self.assertEqual(len(self.store.data["runs"]), before)

        gemini = self.start(
            agentCmd=gemini_cmd, permissionMode="auto-edits")
        self.assertEqual(gemini["permissionMode"], "auto-edits")
        self.assertEqual(gemini["agentCmd"], gemini_cmd)

        claude_cmd = local_agents._command(
            local_agents._CANDIDATES[0]["command"], "/tmp/bin/claude")
        claude = self.start(agentCmd=claude_cmd, permissionMode="full")
        self.assertEqual(claude["permissionMode"], "full")
        self.assertIn(
            "--permission-mode bypassPermissions", claude["agentCmd"])

    def test_legacy_code_workspace_records_default_new_fields(self):
        legacy = {
            "version": 1,
            "workspaces": [{
                "id": "ws-legacy", "name": "Legacy", "path": str(self.repo),
                "base": "main", "remote": "origin",
                "createdAt": "2026-01-01T00:00:00Z",
                "updatedAt": "2026-01-01T00:00:00Z",
            }],
            "runs": [{
                "id": "cr-legacy", "workspaceId": "ws-legacy",
                "branch": "ao/cr-legacy", "worktree": str(self.tmp / "legacy-wt"),
                "baseCommit": "abc", "status": "done", "prompt": "legacy",
                "createdAt": "2026-01-01T00:00:00Z",
            }],
        }
        state = self.tmp / "legacy-state"
        state.mkdir()
        (state / "code-workspaces.json").write_text(
            json.dumps(legacy), encoding="utf-8")
        store = code_workspace.CodeWorkspaceStore(state)
        run = store._public_run(store._find_run("cr-legacy"))
        self.assertEqual(run["model"], "")
        self.assertEqual(run["effort"], "")
        self.assertFalse(run["modelApplied"])
        self.assertEqual(run["setupStatus"], "not_configured")
        self.assertEqual(run["worktreeMode"], "new-top-level")
        self.assertEqual(run["projectMode"], "git")
        self.assertEqual(run["readinessStatus"], "not_configured")
        self.assertFalse(run["readinessReady"])
        self.assertFalse(run["readinessProbed"])
        self.assertEqual(run["readinessTimeout"], 30.0)
        self.assertIsInstance(store.data.get("setupRuns"), dict)

    def test_provider_switch_rewrites_command_and_rejects_unsupported_combo(self):
        claude_cmd = local_agents._command(
            local_agents._CANDIDATES[0]["command"], "/tmp/bin/claude")
        switched = self.start(
            agentCmd=claude_cmd, providerId="openai",
            model="gpt-5-codex", effort="xhigh")
        self.assertEqual(switched["providerId"], "openai")
        self.assertEqual(switched["providerAgent"], "codex")
        self.assertTrue(switched["providerApplied"])
        self.assertTrue(switched["providerSwitched"])
        self.assertTrue(switched["modelApplied"])
        self.assertTrue(switched["effortApplied"])
        self.assertIn("/tmp/bin/codex exec", switched["agentCmd"])
        self.assertIn("--model gpt-5-codex", switched["agentCmd"])
        self.assertIn(
            'model_reasoning_effort="xhigh"', switched["agentCmd"])

        with self.assertRaises(
                code_workspace.CodeWorkspaceError) as initial_bad_effort:
            self.start(
                agentCmd=claude_cmd, providerId="openai",
                model="gpt-5-codex", effort="max")
        self.assertEqual(
            initial_bad_effort.exception.code, "model_effort_unsupported")
        self.assertEqual(initial_bad_effort.exception.stage, "agent_options")

        with self.assertRaises(code_workspace.CodeWorkspaceError) as bad_effort:
            self.start(
                agentCmd=claude_cmd, providerId="openai",
                previousProviderId="anthropic", providerSwitched=True,
                model="gpt-5-codex", effort="max")
        self.assertEqual(bad_effort.exception.code, "model_effort_unsupported")
        self.assertEqual(bad_effort.exception.stage, "agent_options")

        with self.assertRaises(code_workspace.CodeWorkspaceError) as bad_provider:
            self.start(
                agentCmd=claude_cmd, providerId="fake-provider",
                previousProviderId="anthropic", providerSwitched=True,
                model="whatever")
        self.assertEqual(
            bad_provider.exception.code, "provider_switch_unsupported")

        with self.assertRaises(code_workspace.CodeWorkspaceError) as custom:
            self.start(
                agentCmd="python3 /tmp/custom-worker.py",
                providerId="codex", previousProviderId="anthropic",
                providerSwitched=True, model="gpt-5-codex")
        self.assertEqual(custom.exception.code, "provider_switch_unsupported")

    def test_continue_switch_provider_and_never_truncate_new_instruction(self):
        claude_cmd = local_agents._command(
            local_agents._CANDIDATES[0]["command"], "/tmp/bin/claude")
        parent = self.start(
            agentCmd=claude_cmd, providerId="anthropic",
            model="claude-sonnet-4-5", effort="high",
            prompt="MUST preserve public API compatibility")
        (Path(parent["worktree"]) / "parent-change.txt").write_text(
            "checkpoint me\n", encoding="utf-8")
        feedback = "FIX_START\n" + ("f" * 24000) + "\nFIX_END"
        result = self.store.continue_run(parent["id"], {
            "feedback": feedback,
            "providerId": "openai",
            "model": "gpt-5-codex",
            "effort": "xhigh",
            "handoffTokenBudget": 400,
        })
        child = result["run"]
        self.pids.append(int(child.get("pid") or 0))
        self.assertEqual(child["providerId"], "openai")
        self.assertEqual(child["model"], "gpt-5-codex")
        self.assertTrue(child["providerSwitched"])
        self.assertTrue(child["providerApplied"])
        self.assertIn("/tmp/bin/codex exec", child["agentCmd"])
        self.assertEqual(child["feedback"], feedback)
        self.assertIn(feedback, child["prompt"])
        self.assertGreaterEqual(len(child["prompt"]), len(feedback))
        self.assertEqual(child["handoff"]["budgetTokens"], 400)
        self.assertEqual(child["handoff"]["instruction"], feedback)
        self.assertTrue(child["handoff"]["instructionPreserved"])
        self.assertLessEqual(
            child["handoff"]["estimatedTokens"],
            child["handoff"]["budgetTokens"])

    def test_turn_diff_scopes_commits_whitespace_and_review_comments(self):
        run = self.start(prompt="P2-7 diff scopes")
        worktree = Path(run["worktree"])
        (worktree / "README.md").write_text(
            "base\nCOMMITTED_ONLY_MARKER = 1\n", encoding="utf-8")
        (worktree / "new.txt").write_text("new file\n", encoding="utf-8")
        (worktree / "spacing.txt").write_text("alpha = 1\n", encoding="utf-8")
        self.git("add", "-A", cwd=worktree)
        self.git("commit", "-qm", "worker commit", cwd=worktree)
        commit_sha = self.git(
            "rev-parse", "HEAD", cwd=worktree).stdout.strip()

        (worktree / "README.md").write_text(
            "base\nCOMMITTED_ONLY_MARKER = 1\nUNCOMMITTED_ONLY_MARKER = true\n",
            encoding="utf-8")
        (worktree / "untracked.txt").write_text(
            "untracked line\n", encoding="utf-8")
        (worktree / "spacing.txt").write_text(
            "alpha  =  1\n", encoding="utf-8")

        turn = self.store.get_diff(run["id"], scope="turn")
        self.assertIn("COMMITTED_ONLY_MARKER = 1", turn["diff"])
        self.assertIn("UNCOMMITTED_ONLY_MARKER = true", turn["diff"])
        self.assertIn("untracked.txt", turn["diff"])
        self.assertTrue(turn["truncated"] is False)
        self.assertIn("files changed", turn["diffStat"])

        uncommitted = self.store.get_diff(run["id"], scope="uncommitted")
        self.assertIn("UNCOMMITTED_ONLY_MARKER = true", uncommitted["diff"])
        self.assertIn("untracked.txt", uncommitted["diff"])
        self.assertIn("diff --git a/spacing.txt b/spacing.txt",
                      uncommitted["diff"])
        self.assertNotIn("diff --git a/new.txt b/new.txt",
                         uncommitted["diff"])

        hidden_ws = self.store.get_diff(
            run["id"], scope="uncommitted", ignore_whitespace=True)
        self.assertIn("UNCOMMITTED_ONLY_MARKER = true", hidden_ws["diff"])
        self.assertNotIn("diff --git a/spacing.txt b/spacing.txt",
                         hidden_ws["diff"])

        branch = self.store.get_diff(run["id"], scope="branch")
        self.assertIn("COMMITTED_ONLY_MARKER = 1", branch["diff"])
        self.assertIn("new.txt", branch["diff"])
        self.assertNotIn("UNCOMMITTED_ONLY_MARKER", branch["diff"])
        self.assertNotIn("untracked.txt", branch["diff"])

        listing = self.store.get_diff(run["id"], scope="commits")
        self.assertEqual(listing["scope"], "commits")
        self.assertEqual(len(listing["commits"]), 1)
        self.assertEqual(listing["commits"][0]["sha"], commit_sha)
        self.assertEqual(listing["commits"][0]["subject"], "worker commit")
        self.assertEqual(listing["commits"][0]["additions"], 3)

        commit_diff = self.store.get_diff(
            run["id"], scope="commit", commit=commit_sha[:7])
        self.assertIn("COMMITTED_ONLY_MARKER = 1", commit_diff["diff"])
        self.assertNotIn("+UNCOMMITTED_ONLY_MARKER",
                         commit_diff["diff"])
        self.assertEqual(commit_diff["commit"]["sha"], commit_sha)

        with self.assertRaises(code_workspace.CodeWorkspaceError) as bad_scope:
            self.store.get_diff(run["id"], scope="bogus")
        self.assertEqual(bad_scope.exception.code, "bad_diff_scope")
        with self.assertRaises(code_workspace.CodeWorkspaceError) as bad_commit:
            self.store.get_diff(run["id"], scope="commit", commit="--help")
        self.assertEqual(bad_commit.exception.code, "bad_commit")

        body = {
            "file": "README.md", "line": 2, "lineEnd": 3, "side": "new",
            "body": "Please cover the null and empty-name cases.",
            "lineContent": "2 | committed = 1\n3 | uncommitted = true",
            "scope": "uncommitted", "requestId": "review-req-test",
            "target": "disp-worker", "targetType": "worker",
            "mode": "immediate", "send": True,
            "orchestrationRunId": "run-orch-test",
        }
        record = self.store.add_comment_record(run["id"], body)
        self.assertFalse(record["replayed"])
        comment = record["comment"]
        self.assertEqual(comment["line"], 2)
        self.assertEqual(comment["lineEnd"], 3)
        self.assertEqual(comment["scope"], "uncommitted")
        self.assertEqual(comment["deliveryStatus"], "draft")
        replay = self.store.add_comment_record(run["id"], body)
        self.assertTrue(replay["replayed"])
        self.assertEqual(replay["comment"]["id"], comment["id"])

        updated = self.store.update_comment(run["id"], comment["id"], {
            "deliveryStatus": "queued", "messageId": "qmsg-review",
            "replyStatus": "pending", "deliveryAction": "queued",
        })
        self.assertEqual(updated["deliveryStatus"], "queued")
        self.assertEqual(updated["messageId"], "qmsg-review")
        self.assertEqual(
            self.store.get_run(run["id"])["reviewComments"][0]["lineContent"],
            body["lineContent"])

        with self.assertRaises(code_workspace.CodeWorkspaceError) as empty:
            self.store.add_comment_record(run["id"], {
                "file": "README.md", "line": 0, "lineEnd": 0,
                "body": "no selection", "send": True,
            })
        self.assertEqual(empty.exception.code, "empty_selection")

    def test_git_inspection_never_takes_optional_locks(self):
        seen = []
        original = subprocess.run

        def spy(cmd, *args, **kwargs):
            if isinstance(cmd, (list, tuple)) and cmd and cmd[0] == "git":
                env = kwargs.get("env") or {}
                seen.append((list(cmd), env.get("GIT_OPTIONAL_LOCKS")))
            return original(cmd, *args, **kwargs)

        with mock.patch.object(subprocess, "run", side_effect=spy):
            status = self.store._git(self.repo, "status", "--porcelain")
            self.assertEqual(status.returncode, 0)
            code_workspace.CodeWorkspaceStore._git_diff_text(
                self.repo, ["--stat"])
        self.assertGreaterEqual(len(seen), 2)
        for cmd, optional_locks in seen:
            self.assertEqual(optional_locks, "0", cmd)


if __name__ == "__main__":
    unittest.main()
