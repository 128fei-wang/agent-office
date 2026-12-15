#!/usr/bin/env python3
"""Unit tests for Code Workspace worktree placement, setup and options."""
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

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

        with self.assertRaises(code_workspace.CodeWorkspaceError) as main_tree:
            self.start(worktreeMode="reuse", worktree=str(self.repo))
        self.assertEqual(main_tree.exception.code, "worktree_is_main")
        with self.assertRaises(code_workspace.CodeWorkspaceError) as missing:
            self.start(
                worktreeMode="reuse",
                worktree=str(self.tmp / "does-not-exist"))
        self.assertEqual(missing.exception.code, "worktree_not_found")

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
        self.assertIsInstance(store.data.get("setupRuns"), dict)


if __name__ == "__main__":
    unittest.main()
