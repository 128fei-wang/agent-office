#!/usr/bin/env python3
"""Migration package export/import and offline queue recovery tests."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import code_workspace
import machine_migration
import orchestration

ROOT = Path(__file__).resolve().parent.parent


def _git(cwd, *args, check=True):
    result = subprocess.run(
        ["git", "-C", str(cwd), *[str(item) for item in args]],
        capture_output=True, text=True, check=False)
    if check and result.returncode != 0:
        raise AssertionError(
            "git %s failed: %s" % (" ".join(args), result.stderr))
    return result


class MigrationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-migration-test-"))
        self.source_state = self.tmp / "source-state"
        self.source_state.mkdir()
        self.source_repo = self.tmp / "source-repo"
        self.source_repo.mkdir()
        _git(self.source_repo, "init", "-q")
        _git(self.source_repo, "config", "user.email", "migration@example.test")
        _git(self.source_repo, "config", "user.name", "Migration Test")
        _git(self.source_repo, "checkout", "-q", "-b", "main")
        (self.source_repo / "README.md").write_text(
            "base\n", encoding="utf-8")
        _git(self.source_repo, "add", "-A")
        _git(self.source_repo, "commit", "-qm", "base commit")
        self.base_commit = _git(
            self.source_repo, "rev-parse", "HEAD").stdout.strip()

        self.workspace_store = code_workspace.CodeWorkspaceStore(
            self.source_state)
        self.workspace = self.workspace_store.add_workspace(
            str(self.source_repo), "Migration Alpha")
        self.workspace_id = self.workspace["id"]
        self.assertEqual(self.workspace["base"], "main")

        _git(self.source_repo, "checkout", "-q", "-b", "ao/migrate")
        (self.source_repo / "feature.txt").write_text(
            "unpushed commit\n", encoding="utf-8")
        _git(self.source_repo, "add", "feature.txt")
        _git(self.source_repo, "commit", "-qm", "feature commit")
        self.head_commit = _git(
            self.source_repo, "rev-parse", "HEAD").stdout.strip()

        (self.source_repo / "staged.txt").write_text(
            "staged change\n", encoding="utf-8")
        _git(self.source_repo, "add", "staged.txt")
        (self.source_repo / "README.md").write_text(
            "base\nunstaged change\n", encoding="utf-8")
        (self.source_repo / "untracked.txt").write_text(
            "untracked change\n", encoding="utf-8")

        self.orch = orchestration.OrchestrationStore(
            self.source_state / "orchestration.json")
        self.run = self.orch.create_run({
            "objective": (
                "Migrate run without leaking ao_sess_META_SECRET_1234567890"),
            "workspaceId": self.workspace_id,
            "coordinatorCmd": "codex --token=super-secret-command-token",
            "workerCmd": "codex exec --token=super-secret-command-token",
            "agentName": "migration-worker",
            "concurrency": 2,
            "baseBranch": "main",
            "hostId": "host-office",
            "environment": "office",
            "transport": "lan",
        })
        self.run_id = self.run["id"]
        self.task = self.orch.add_task(self.run_id, {
            "title": "Migrate queued task",
            "spec": "Keep messages and queue ao_pair_TASK_SECRET_1234567890",
        })
        self.dispatch = self.orch.create_dispatch(self.task["id"], {
            "hostId": "host-office",
            "environment": "office",
            "transport": "lan",
            "agentName": "migration-worker",
        })
        first = self.orch.enqueue_message(self.run_id, {
            "target": "coordinator",
            "text": "queued message ao_poll_QUEUE_SECRET_1234567890",
            "threadId": "thread-migrate",
            "mode": "queue",
            "requestId": "offline-msg-1",
        })
        self.first_queue_id = first["id"]
        self.orch.mark_messages_read(
            self.run_id, message_id=first["id"], read=True, actor="tester")
        second = self.orch.enqueue_message(self.run_id, {
            "target": "coordinator",
            "text": "second queued message",
            "threadId": "thread-migrate",
            "parentMessageId": first["id"],
            "mode": "queue",
            "requestId": "offline-msg-2",
        })
        self.second_queue_id = second["id"]
        self.orch.add_message(self.run_id, {
            "type": "note",
            "subject": "Sensitive note",
            "body": "Bearer abcdefghijklmnopqrstuvwxyz123456",
        })
        with self.orch.lock:
            row = next(
                item for item in self.orch._run(self.run_id)["messageQueue"]
                if item["id"] == self.first_queue_id)
            row["status"] = "delivering"
            row["deliveryStartedAt"] = "2026-12-17T00:00:00Z"
            self.orch._save()
        self.package_path = self.tmp / "migration-package.json"

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def target_repo(self, name="target-repo"):
        target = self.tmp / name
        subprocess.run(
            ["git", "clone", "-q", "--branch", "main",
             str(self.source_repo), str(target)],
            check=True, capture_output=True, text=True)
        _git(target, "config", "user.email", "target@example.test")
        _git(target, "config", "user.name", "Target Test")
        return target

    def export(self, package_path=None, request_id="export-req-1"):
        output = package_path or self.package_path
        return machine_migration.export_migration_package(
            self.source_state, self.run_id, output,
            repo_path=self.source_repo, request_id=request_id)

    def test_export_redacts_metadata_and_contains_git_and_queue_state(self):
        result = self.export()
        self.assertTrue(result["ok"])
        raw = self.package_path.read_text("utf-8")
        package = json.loads(raw)

        self.assertEqual(package["schema"], machine_migration.SCHEMA)
        self.assertEqual(package["schemaVersion"], 1)
        self.assertRegex(package["migrationId"], r"^mig-[a-f0-9]{20}$")
        self.assertEqual(package["manifest"]["runId"], self.run_id)
        self.assertEqual(package["manifest"]["git"]["branch"], "ao/migrate")
        self.assertEqual(package["manifest"]["git"]["baseCommit"],
                         self.base_commit)
        self.assertEqual(package["manifest"]["git"]["headCommit"],
                         self.head_commit)
        self.assertEqual(package["manifest"]["git"]["aheadCommits"], 1)
        self.assertTrue(package["manifest"]["git"]["bundle"])
        self.assertTrue(package["manifest"]["git"]["stagedPatch"])
        self.assertTrue(package["manifest"]["git"]["unstagedPatch"])
        self.assertEqual(package["manifest"]["git"]["untrackedFiles"], 1)
        self.assertEqual(package["manifest"]["counts"]["queue"], 2)

        session_data = package["session"]
        self.assertEqual(len(session_data["tasks"]), 1)
        self.assertEqual(len(session_data["dispatches"]), 1)
        self.assertEqual(len(session_data["queue"]), 2)
        self.assertEqual(session_data["run"]["agentCmd"], "")
        self.assertTrue(session_data["run"]["agentCmdRedacted"])
        self.assertEqual(session_data["run"]["hostId"], "host-office")
        self.assertEqual(session_data["run"]["environment"], "office")
        threads = {
            row["threadId"]: row for row in session_data["threads"]}
        self.assertEqual(threads["thread-migrate"]["count"], 2)
        self.assertEqual(threads["thread-migrate"]["unreadCount"], 1)

        coordinator_token = self.orch._run(self.run_id)["coordinatorToken"]
        for secret in (
                "ao_sess_META_SECRET_1234567890",
                "ao_pair_TASK_SECRET_1234567890",
                "ao_poll_QUEUE_SECRET_1234567890",
                "super-secret-command-token",
                "abcdefghijklmnopqrstuvwxyz123456",
                coordinator_token):
            self.assertNotIn(secret, raw)
        self.assertNotIn(str(self.source_repo), raw)

    def test_import_roundtrip_restores_git_queue_and_is_idempotent(self):
        self.export()
        target_state = self.tmp / "target-state"
        target = self.target_repo()

        result = machine_migration.import_migration_package(
            target_state, self.package_path, repo_path=target,
            request_id="import-req-1")
        self.assertTrue(result["ok"])
        self.assertFalse(result["duplicate"])
        self.assertTrue(result["paused"])
        self.assertFalse(result["autoStarted"])
        self.assertEqual(result["counts"]["queue"], 2)
        self.assertEqual(result["counts"]["unreadQueue"], 1)
        self.assertTrue(result["git"]["bundleApplied"])
        self.assertTrue(result["git"]["stagedPatchApplied"])
        self.assertTrue(result["git"]["unstagedPatchApplied"])
        self.assertEqual(result["git"]["untrackedFiles"], 1)

        self.assertEqual(
            _git(target, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip(),
            "ao/migrate")
        self.assertEqual(
            _git(target, "log", "-1", "--pretty=%s").stdout.strip(),
            "feature commit")
        self.assertEqual(
            (target / "feature.txt").read_text("utf-8"),
            "unpushed commit\n")
        self.assertEqual(
            (target / "staged.txt").read_text("utf-8"),
            "staged change\n")
        self.assertEqual(
            (target / "README.md").read_text("utf-8"),
            "base\nunstaged change\n")
        self.assertEqual(
            (target / "untracked.txt").read_text("utf-8"),
            "untracked change\n")
        self.assertIn(
            "staged.txt",
            _git(target, "diff", "--cached", "--name-only").stdout)
        self.assertIn(
            "README.md",
            _git(target, "diff", "--name-only").stdout)
        self.assertIn(
            "untracked.txt",
            _git(target, "ls-files", "--others", "--exclude-standard").stdout)

        target_orch = orchestration.OrchestrationStore(
            target_state / "orchestration.json")
        imported = target_orch._run(self.run_id)
        self.assertIsNotNone(imported)
        self.assertEqual(imported["status"], "paused")
        self.assertFalse(imported["auto"])
        self.assertEqual(imported["coordinatorEvents"], [])
        self.assertEqual(imported["migrationId"], result["migrationId"])
        queue = {row["id"]: row for row in imported["messageQueue"]}
        self.assertEqual(queue[self.first_queue_id]["status"], "queued")
        self.assertEqual(
            queue[self.first_queue_id]["recoveredFromStatus"], "delivering")
        self.assertTrue(queue[self.first_queue_id]["read"])
        self.assertFalse(queue[self.second_queue_id]["read"])
        self.assertEqual(
            queue[self.second_queue_id]["threadId"], "thread-migrate")
        self.assertEqual(
            queue[self.second_queue_id]["parentMessageId"],
            self.first_queue_id)

        imported_task = target_orch._task(self.task["id"])
        self.assertEqual(imported_task["status"], "ready")
        imported_dispatch = target_orch._dispatch(self.dispatch["id"])
        self.assertEqual(imported_dispatch["status"], "superseded")
        self.assertEqual(imported_dispatch["outcome"], "superseded")
        self.assertNotIn("token", imported_dispatch)
        self.assertEqual(imported_dispatch["remoteJobId"], "")

        target_workspaces = code_workspace.CodeWorkspaceStore(target_state)
        workspace = next(
            row for row in target_workspaces.data["workspaces"]
            if row["id"] == self.workspace_id)
        self.assertEqual(Path(workspace["path"]).resolve(), target.resolve())

        before_status = _git(
            target, "status", "--porcelain=v1").stdout
        duplicate = machine_migration.import_migration_package(
            target_state, self.package_path, repo_path=target,
            request_id="import-req-1")
        self.assertTrue(duplicate["duplicate"])
        self.assertEqual(duplicate["status"], "already_imported")
        self.assertEqual(
            len(target_orch._all_dispatches()), 1)
        self.assertEqual(
            _git(target, "status", "--porcelain=v1").stdout,
            before_status)
        duplicate_by_id = machine_migration.import_migration_package(
            target_state, self.package_path, repo_path=target,
            request_id="different-request-id")
        self.assertTrue(duplicate_by_id["duplicate"])
        self.assertEqual(duplicate_by_id["runId"], self.run_id)

    def test_import_rejects_dirty_repo_without_overwriting_existing_files(self):
        self.export()
        target_state = self.tmp / "dirty-target-state"
        target = self.target_repo("dirty-target")
        existing = target / "README.md"
        existing.write_text("local user work\n", encoding="utf-8")

        with self.assertRaises(machine_migration.MigrationError) as raised:
            machine_migration.import_migration_package(
                target_state, self.package_path, repo_path=target,
                request_id="dirty-req")
        self.assertEqual(raised.exception.code, "migration_repo_dirty")
        self.assertEqual(existing.read_text("utf-8"), "local user work\n")
        self.assertFalse(
            (target_state / "orchestration.json").exists())
        self.assertFalse((target_state / "migrations.json").exists())

    def test_import_rejects_branch_and_run_conflicts_without_mutation(self):
        self.export()
        target_state = self.tmp / "conflict-target-state"
        target = self.target_repo("conflict-target")
        _git(target, "branch", "ao/migrate")
        head_before = _git(target, "rev-parse", "HEAD").stdout.strip()

        with self.assertRaises(machine_migration.MigrationError) as raised:
            machine_migration.import_migration_package(
                target_state, self.package_path, repo_path=target)
        self.assertEqual(raised.exception.code, "migration_branch_conflict")
        self.assertEqual(
            _git(target, "rev-parse", "HEAD").stdout.strip(), head_before)
        self.assertFalse(
            (target_state / "orchestration.json").exists())

        run_target_state = self.tmp / "run-conflict-state"
        run_target_state.mkdir()
        conflicting = orchestration.OrchestrationStore(
            run_target_state / "orchestration.json")
        with conflicting.lock:
            conflicting.data["runs"].append({
                "id": self.run_id,
                "objective": "existing local run",
                "workspaceId": self.workspace_id,
                "agentCmd": "",
                "status": "paused",
            })
            conflicting._save()
        clean_target = self.target_repo("clean-run-conflict")
        with self.assertRaises(machine_migration.MigrationError) as raised:
            machine_migration.import_migration_package(
                run_target_state, self.package_path, repo_path=clean_target)
        self.assertEqual(raised.exception.code, "migration_run_conflict")
        self.assertEqual(
            conflicting._run(self.run_id)["objective"],
            "existing local run")

    def test_import_rejects_missing_base_version_corruption_and_request_reuse(self):
        package = self.export()
        target_state = self.tmp / "validation-state"
        unrelated = self.tmp / "unrelated-repo"
        unrelated.mkdir()
        _git(unrelated, "init", "-q")
        _git(unrelated, "config", "user.email", "other@example.test")
        _git(unrelated, "config", "user.name", "Other")
        _git(unrelated, "checkout", "-q", "-b", "main")
        (unrelated / "other.txt").write_text("other\n", encoding="utf-8")
        _git(unrelated, "add", "-A")
        _git(unrelated, "commit", "-qm", "unrelated base")
        with self.assertRaises(machine_migration.MigrationError) as raised:
            machine_migration.import_migration_package(
                target_state, self.package_path, repo_path=unrelated)
        self.assertEqual(raised.exception.code, "migration_base_missing")

        bad_version = self.tmp / "bad-version.json"
        data = json.loads(self.package_path.read_text("utf-8"))
        data["schemaVersion"] = 99
        bad_version.write_text(
            json.dumps(data, ensure_ascii=False), encoding="utf-8")
        with self.assertRaises(machine_migration.MigrationError) as raised:
            machine_migration.import_migration_package(
                self.tmp / "version-state", bad_version,
                repo_path=self.target_repo("version-target"))
        self.assertEqual(
            raised.exception.code, "migration_version_unsupported")

        corrupt = self.tmp / "corrupt.json"
        data = json.loads(self.package_path.read_text("utf-8"))
        data["session"]["run"]["objective"] = "tampered"
        corrupt.write_text(
            json.dumps(data, ensure_ascii=False), encoding="utf-8")
        with self.assertRaises(machine_migration.MigrationError) as raised:
            machine_migration.import_migration_package(
                self.tmp / "corrupt-state", corrupt,
                repo_path=self.target_repo("corrupt-target"))
        self.assertEqual(raised.exception.code, "migration_package_corrupt")

        request_state = self.tmp / "request-state"
        first = machine_migration.import_migration_package(
            request_state, self.package_path,
            repo_path=self.target_repo("request-target"),
            request_id="shared-request-id")
        self.assertFalse(first["duplicate"])
        with self.orch.lock:
            self.orch._run(self.run_id)["objective"] = "changed migration"
            self.orch._save()
        second_package = self.tmp / "second-package.json"
        self.export(package_path=second_package, request_id="second-export")
        with self.assertRaises(machine_migration.MigrationError) as raised:
            machine_migration.import_migration_package(
                request_state, second_package,
                repo_path=self.target_repo("request-target-2"),
                request_id="shared-request-id")
        self.assertEqual(
            raised.exception.code, "migration_request_conflict")

    def test_orchctl_migrate_works_without_token_and_explicit_paths(self):
        cli_package = self.tmp / "cli-package.json"
        export = subprocess.run(
            [sys.executable, "-I", str(ROOT / "scripts/orchctl.py"),
             "migrate", "export", "--state", str(self.source_state),
             "--run-id", self.run_id, "--repo", str(self.source_repo),
             "--out", str(cli_package), "--request-id", "cli-export"],
            capture_output=True, text=True, timeout=30)
        self.assertEqual(export.returncode, 0, export.stderr)
        exported = json.loads(export.stdout)
        self.assertTrue(exported["ok"])
        self.assertTrue(cli_package.exists())

        target_state = self.tmp / "cli-target-state"
        target = self.target_repo("cli-target")
        imported = subprocess.run(
            [sys.executable, "-I", str(ROOT / "scripts/orchctl.py"),
             "migrate", "import", "--state", str(target_state),
             "--package", str(cli_package), "--repo", str(target),
             "--request-id", "cli-import"],
            capture_output=True, text=True, timeout=30)
        self.assertEqual(imported.returncode, 0, imported.stderr)
        result = json.loads(imported.stdout)
        self.assertTrue(result["ok"])
        self.assertFalse(result["duplicate"])
        self.assertTrue(result["paused"])
        self.assertTrue(
            (target_state / "orchestration.json").exists())


if __name__ == "__main__":
    unittest.main()
