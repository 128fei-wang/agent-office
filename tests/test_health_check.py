#!/usr/bin/env python3
"""Tests for read-only data and data-source health checks."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import local_agents

import health_check


ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / "scripts" / "verify-data.py"
FAKE_PROVIDER_SECRET = "ao-provider-ultra-secret-7f3c9a1e"
FAKE_LOG_SECRET = "ao-log-ultra-secret-4b2d8e6f"
FAKE_REMOTE_SECRET = "remote-ultra-secret-91ac"
FAKE_BROWSER_TOKEN = "ao_browser_session_token_5e7a9c1d3f"


def _write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _chmod_private(path):
    path.chmod(0o600)


def _run_git(cwd, *args):
    env = os.environ.copy()
    env.update({
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_TERMINAL_PROMPT": "0",
    })
    result = subprocess.run(
        ["git", "-C", str(cwd)] + list(args),
        capture_output=True,
        text=True,
        timeout=20,
        env=env,
    )
    if result.returncode != 0:
        raise AssertionError(result.stderr or result.stdout)
    return result


def _make_git_repo(path):
    path.mkdir(parents=True, exist_ok=True)
    _run_git(path, "init", "-q")
    _run_git(path, "config", "user.name", "Health Check Test")
    _run_git(path, "config", "user.email", "health@example.test")
    (path / "README.md").write_text("base\n", encoding="utf-8")
    _run_git(path, "add", "-A")
    _run_git(path, "commit", "-qm", "base")
    return path


def _healthy_state(root, home):
    state = root / "state"
    state.mkdir(parents=True, exist_ok=True)
    state.chmod(0o700)
    home.mkdir(parents=True, exist_ok=True)
    _write_json(state / "orchestration.json", {
        "version": 1,
        "runs": [],
        "tasks": [],
        "dispatches": [],
        "messages": [],
        "gates": [],
        "handoffs": [],
        "coordinatorBindings": {},
        "next": 1,
    })
    _write_json(state / "code-workspaces.json", {
        "version": 1,
        "workspaces": [],
        "runs": [],
        "setupRuns": {},
    })
    return state


def _find_check(report, section, check_id):
    checks = report.get(section, {}).get("checks", [])
    return next(item for item in checks if item.get("id") == check_id)


def _path_only_dirs():
    return [
        item for item in os.environ.get("PATH", "").split(os.pathsep) if item
    ]


class HealthCheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp_obj = tempfile.TemporaryDirectory(prefix="ao-health-test-")
        self.tmp = Path(self.tmp_obj.name)
        self.home = self.tmp / "home"
        self.state = _healthy_state(self.tmp, self.home)
        local_agents._CACHE.update({"at": 0.0, "agents": []})
        self._env_patch = mock.patch.dict(os.environ, {
            "AGENT_OFFICE_SESSION_TOKEN": "",
            "BRIDGE_TOKEN": "",
        }, clear=False)
        self._env_patch.start()
        self._common_patch = mock.patch.object(
            local_agents, "_COMMON_DIRS", [])
        self._common_patch.start()
        self._path_dirs_patch = mock.patch.object(
            local_agents, "_path_dirs", _path_only_dirs)
        self._path_dirs_patch.start()
        self._old_path = os.environ.get("PATH", "")
        self.empty_bin = self.tmp / "default-empty-bin"
        self.empty_bin.mkdir()
        git_path = shutil.which("git", path=self._old_path)
        if git_path:
            os.symlink(git_path, self.empty_bin / "git")
        os.environ["PATH"] = str(self.empty_bin)

    def tearDown(self):
        self._path_dirs_patch.stop()
        self._common_patch.stop()
        self._env_patch.stop()
        local_agents._CACHE.update({"at": 0.0, "agents": []})
        os.environ["PATH"] = self._old_path
        self.tmp_obj.cleanup()

    def test_healthy_minimal_state_is_ok_and_has_sections(self):
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(report["version"], "1")
        self.assertEqual(report["overall"], "ok")
        self.assertIn("checks", report["data"])
        self.assertIn("checks", report["sources"])
        self.assertTrue(report["data"]["checks"])
        self.assertTrue(report["sources"]["checks"])
        self.assertEqual(
            _find_check(report, "data", "data.state-dir")["status"], "ok")
        self.assertEqual(
            _find_check(report, "data", "data.orchestration.file")["status"],
            "ok")
        human = health_check.render_human(report)
        self.assertIn("总体结论：ok", human)
        self.assertIn("data.orchestration.file", human)
        self.assertIn("sources.providers.file", human)

    def test_missing_state_files_are_skip_not_crash(self):
        state = self.tmp / "empty-state"
        state.mkdir(mode=0o700)
        report = health_check.collect_report(state, home=self.home)
        self.assertEqual(report["overall"], "ok")
        self.assertEqual(
            _find_check(
                report, "data", "data.orchestration.file")["status"], "skip")
        self.assertEqual(
            _find_check(
                report, "data", "data.code-workspaces.file")["status"], "skip")
        self.assertEqual(
            _find_check(
                report, "sources", "sources.providers.file")["status"], "skip")

    def test_missing_state_dir_warns_and_is_not_created(self):
        missing = self.tmp / "missing-state"
        report = health_check.collect_report(missing, home=self.home)
        self.assertEqual(report["overall"], "warn")
        self.assertEqual(
            _find_check(report, "data", "data.state-dir")["status"], "warn")
        self.assertFalse(missing.exists())

    def test_corrupt_orchestration_json_reports_line_without_content(self):
        corrupt_text = (
            '{"runs": [{"id": "run-1", "secret": "' +
            FAKE_PROVIDER_SECRET + '"}, BROKEN]}'
        )
        (self.state / "orchestration.json").write_text(
            corrupt_text, encoding="utf-8")
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(report["overall"], "error")
        check = _find_check(
            report, "data", "data.orchestration.file")
        self.assertEqual(check["status"], "error")
        self.assertIn("orchestration.json", check["summary"])
        self.assertIn("行", check["summary"])
        serialized = json.dumps(report, ensure_ascii=False)
        human = health_check.render_human(report)
        self.assertNotIn(FAKE_PROVIDER_SECRET, serialized)
        self.assertNotIn(FAKE_PROVIDER_SECRET, human)
        self.assertNotIn("BROKEN", serialized)

    def test_broken_references_duplicate_ids_and_invalid_statuses(self):
        _write_json(self.state / "orchestration.json", {
            "version": 1,
            "runs": [
                {"id": "run-1", "status": "running",
                 "createdAt": "2026-12-16T00:00:00Z"},
                {"id": "run-1", "status": "bogus",
                 "createdAt": "not-a-time"},
            ],
            "tasks": [
                {"id": "task-1", "runId": "missing-run",
                 "status": "pending", "deps": ["task-missing"],
                 "parentTaskId": "task-missing"},
            ],
            "dispatches": [
                {"id": "disp-1", "runId": "run-1",
                 "taskId": "task-missing", "status": "running",
                 "retryOf": "disp-missing"},
            ],
            "messages": [
                {"id": "msg-1", "runId": "missing-run",
                 "parentMessageId": "msg-missing", "threadId": "thr-1"},
            ],
            "gates": [
                {"id": "gate-1", "runId": "missing-run",
                 "taskId": "task-1", "dispatchId": "disp-missing",
                 "status": "resolved", "resolution": "",
                 "resolvedAt": "", "resolvedBy": ""},
                {"id": "gate-2", "runId": "run-1",
                 "taskId": "task-missing", "status": "open",
                 "resolution": "unexpected"},
            ],
            "handoffs": [
                {"id": "handoff-1", "runId": "missing-run",
                 "taskId": "task-missing",
                 "sourceDispatchId": "disp-missing"},
            ],
            "coordinatorBindings": {"token:hand": "missing-run"},
            "next": 0,
        })
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(report["overall"], "error")
        for check_id in (
                "data.orchestration.ids",
                "data.orchestration.references",
                "data.orchestration.statuses",
                "data.orchestration.timestamps"):
            self.assertEqual(
                _find_check(report, "data", check_id)["status"], "error",
                check_id)
        self.assertIn("run-1",
                      json.dumps(
                          _find_check(
                              report, "data", "data.orchestration.ids"),
                          ensure_ascii=False))
        refs = json.dumps(
            _find_check(report, "data", "data.orchestration.references"),
            ensure_ascii=False)
        self.assertIn("task-missing", refs)
        self.assertIn("missing-run", refs)

    def test_queue_status_and_reference_validation(self):
        _write_json(self.state / "orchestration.json", {
            "version": 1,
            "runs": [{
                "id": "run-1",
                "status": "ready",
                "messageQueue": [{
                    "id": "qmsg-1",
                    "runId": "run-1",
                    "target": "disp-missing",
                    "targetType": "coordinator",
                    "mode": "bogus",
                    "priority": "bogus",
                    "status": "bogus",
                    "deliveryTaskId": "task-missing",
                }],
            }],
            "tasks": [],
            "dispatches": [],
            "messages": [],
            "gates": [],
            "handoffs": [],
            "coordinatorBindings": {},
            "next": 1,
        })
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(report["overall"], "error")
        self.assertEqual(
            _find_check(
                report, "data", "data.orchestration.references")["status"],
            "error")
        self.assertEqual(
            _find_check(
                report, "data", "data.orchestration.statuses")["status"],
            "error")

    def test_dispatch_code_run_cross_reference_is_checked(self):
        repo = self.tmp / "folder-repo"
        repo.mkdir()
        _write_json(self.state / "code-workspaces.json", {
            "version": 1,
            "workspaces": [{
                "id": "ws-1", "name": "Folder", "path": str(repo),
                "projectMode": "folder",
            }],
            "runs": [],
            "setupRuns": {},
        })
        _write_json(self.state / "orchestration.json", {
            "version": 1,
            "runs": [{
                "id": "run-1", "workspaceId": "ws-1", "status": "ready",
            }],
            "tasks": [{
                "id": "task-1", "runId": "run-1", "status": "pending",
            }],
            "dispatches": [{
                "id": "disp-1", "runId": "run-1", "taskId": "task-1",
                "status": "queued", "codeRunId": "cr-missing",
            }],
            "messages": [], "gates": [], "handoffs": [],
            "coordinatorBindings": {}, "next": 1,
        })
        report = health_check.collect_report(self.state, home=self.home)
        check = _find_check(
            report, "data", "data.orchestration.references")
        self.assertEqual(check["status"], "error")
        self.assertIn(
            "cr-missing",
            json.dumps(check.get("details"), ensure_ascii=False))

    def test_orchestration_workspace_reference_is_checked(self):
        _write_json(self.state / "orchestration.json", {
            "version": 1,
            "runs": [{
                "id": "run-1", "workspaceId": "ws-missing",
                "status": "ready",
            }],
            "tasks": [], "dispatches": [], "messages": [],
            "gates": [], "handoffs": [],
            "coordinatorBindings": {}, "next": 1,
        })
        report = health_check.collect_report(self.state, home=self.home)
        check = _find_check(
            report, "data", "data.orchestration.references")
        self.assertEqual(check["status"], "error")
        self.assertIn(
            "ws-missing",
            json.dumps(check.get("details"), ensure_ascii=False))

    def test_coordinator_bindings_and_session_field_validation(self):
        _write_json(self.state / "orchestration.json", {
            "version": 1,
            "runs": [{
                "id": "run-1",
                "status": "ready",
                "coordinatorStatus": "working",
                "coordinatorSessionId": "bad id",
                "coordinatorSessionStartedAt": "2026-12-16T00:00:00Z",
                "coordinatorSessionEndedAt": "2025-01-01T00:00:00Z",
                "coordinatorSessionActive": True,
                "coordinatorSessionExitCode": "x",
                "coordinatorSessionLogCursor": -1,
                "coordinatorSessionStatus": "bogus",
            }],
            "coordinatorBindings": {"token:x": "missing-run"},
        })
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(report["overall"], "error")
        self.assertEqual(
            _find_check(
                report, "data", "data.orchestration.coordinator")["status"],
            "error")
        self.assertEqual(
            _find_check(
                report, "data", "data.orchestration.references")["status"],
            "error")

    def test_code_workspace_corrupt_missing_and_orphan_worktrees(self):
        (self.state / "code-workspaces.json").write_text(
            "{not json", encoding="utf-8")
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(report["overall"], "error")
        self.assertEqual(
            _find_check(
                report, "data", "data.code-workspaces.file")["status"],
            "error")

        orphan = self.state / "code" / "worktrees" / "cr-orphan"
        orphan.mkdir(parents=True, exist_ok=True)
        _write_json(self.state / "code-workspaces.json", {
            "version": 1,
            "workspaces": [{
                "id": "ws-1", "name": "Missing",
                "path": str(self.tmp / "missing-repo"),
                "projectMode": "git",
            }],
            "runs": [],
            "setupRuns": {},
        })
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(
            _find_check(
                report, "data", "data.code-workspaces.worktrees")["status"],
            "warn")
        self.assertEqual(
            _find_check(
                report, "sources", "sources.workspaces")["status"], "warn")
        details = _find_check(
            report, "data", "data.code-workspaces.worktrees")["details"]
        self.assertGreaterEqual(details["orphanCount"], 1)
        self.assertTrue(any(
            str(orphan) in item["path"] or item["name"] == "cr-orphan"
            for item in details["orphans"]))

    def test_missing_workspace_referenced_by_active_run_is_error(self):
        missing = self.tmp / "deleted-repo"
        _write_json(self.state / "code-workspaces.json", {
            "version": 1,
            "workspaces": [{
                "id": "ws-1", "path": str(missing),
                "projectMode": "git",
            }],
            "runs": [{
                "id": "cr-1", "workspaceId": "ws-1",
                "projectMode": "git", "status": "running",
                "worktreeMode": "new-top-level",
                "worktree": str(self.state / "code" / "worktrees" / "cr-1"),
                "branch": "ao/cr-1",
                "createdAt": "2026-12-16T00:00:00Z",
            }],
            "setupRuns": {},
        })
        report = health_check.collect_report_with_options(
            self.state, home=self.home, skip_git=True)
        self.assertEqual(report["overall"], "error")
        self.assertEqual(
            _find_check(
                report, "sources", "sources.workspaces")["status"], "error")
        self.assertEqual(
            _find_check(
                report, "data", "data.code-workspaces.worktrees")["status"],
            "error")
        # Even in skip-git mode, no git subprocess should be needed.
        self.assertEqual(
            _find_check(report, "sources", "sources.git")["status"], "skip")

    def test_non_git_directory_in_git_mode_warns(self):
        plain = self.tmp / "plain-dir"
        plain.mkdir()
        _write_json(self.state / "code-workspaces.json", {
            "version": 1,
            "workspaces": [{
                "id": "ws-git", "name": "Not Git",
                "path": str(plain), "projectMode": "git",
            }],
            "runs": [],
            "setupRuns": {},
        })
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(
            _find_check(
                report, "sources", "sources.workspaces")["status"], "ok")
        self.assertEqual(
            _find_check(report, "sources", "sources.git")["status"], "warn")

    def test_active_code_run_pid_identity_is_warned_without_killing(self):
        repo = self.tmp / "pid-repo"
        repo.mkdir()
        worktree = self.state / "code" / "worktrees" / "cr-pid"
        worktree.mkdir(parents=True)
        _write_json(self.state / "code-workspaces.json", {
            "version": 1,
            "workspaces": [{
                "id": "ws-1", "name": "Repo",
                "path": str(repo), "projectMode": "git",
            }],
            "runs": [{
                "id": "cr-pid", "workspaceId": "ws-1",
                "projectMode": "git", "status": "running",
                "worktreeMode": "new-top-level",
                "worktree": str(worktree), "branch": "ao/cr-pid",
                "pid": 99999999, "pidStart": "unlikely-start-identity",
                "pidPgid": 99999999, "worktreeState": "present",
                "createdAt": "2026-12-16T00:00:00Z",
            }],
            "setupRuns": {},
        })
        report = health_check.collect_report_with_options(
            self.state, home=self.home, skip_git=True)
        check = _find_check(
            report, "data", "data.code-workspaces.processes")
        self.assertEqual(check["status"], "warn")
        self.assertEqual(
            check["details"]["observations"][0]["state"], "exited")

    def test_provider_permissions_structure_and_no_secret_leakage(self):
        providers = self.state / "providers.json"
        _write_json(providers, {
            "providers": {
                "deepseek": {
                    "name": "DeepSeek Test",
                    "apiKey": FAKE_PROVIDER_SECRET,
                    "baseUrl": (
                        "https://user:" + FAKE_PROVIDER_SECRET +
                        "@api.example.test/v1?token=query-secret"),
                    "model": "mock-model",
                },
                "empty": {
                    "apiKey": "",
                    "baseUrl": "http://127.0.0.1:9/v1",
                },
            },
        })
        providers.chmod(0o644)
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(report["overall"], "warn")
        permissions = _find_check(
            report, "sources", "sources.providers.permissions")
        self.assertEqual(permissions["status"], "warn")
        self.assertIn("0644", permissions["summary"])
        structure = _find_check(
            report, "sources", "sources.providers.structure")
        self.assertEqual(structure["status"], "warn")
        self.assertEqual(structure["details"]["count"], 2)
        serialized = json.dumps(report, ensure_ascii=False)
        human = health_check.render_human(report)
        for text in (serialized, human):
            self.assertNotIn(FAKE_PROVIDER_SECRET, text)
            self.assertNotIn("query-secret", text)
        self.assertIn("https://api.example.test", serialized)

        _write_json(providers, ["not", "an", "object"])
        providers.chmod(0o600)
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(report["overall"], "error")
        self.assertEqual(
            _find_check(
                report, "sources", "sources.providers.file")["status"],
            "error")

    def test_provider_fallback_uses_home_agent_office(self):
        providers = self.state / "providers.json"
        if providers.exists():
            providers.unlink()
        home_ao = self.home / ".agent-office"
        home_ao.mkdir(mode=0o700)
        home_ao.chmod(0o700)
        fallback = home_ao / "providers.json"
        _write_json(fallback, {
            "deepseek": {
                "apiKey": FAKE_PROVIDER_SECRET,
                "baseUrl": "https://api.example.test/v1",
                "model": "mock-model",
            },
        })
        fallback.chmod(0o600)
        report = health_check.collect_report(self.state, home=self.home)
        check = _find_check(
            report, "sources", "sources.providers.file")
        self.assertEqual(check["status"], "ok")
        self.assertEqual(check["details"]["path"], str(fallback))
        structure = _find_check(
            report, "sources", "sources.providers.structure")
        self.assertEqual(structure["details"]["count"], 1)
        self.assertNotIn(FAKE_PROVIDER_SECRET, json.dumps(report))

    def test_coordinator_thread_handoff_sentinel_is_not_a_broken_reference(self):
        _write_json(self.state / "orchestration.json", {
            "version": 1,
            "runs": [
                {"id": "run-1", "status": "ready",
                 "createdAt": "2026-12-16T00:00:00Z"},
            ],
            "tasks": [], "dispatches": [], "messages": [], "gates": [],
            "handoffs": [
                {"id": "handoff-c", "runId": "run-1",
                 "taskId": "coordinator-thread",
                 "sourceDispatchId": ""},
            ],
            "coordinatorBindings": {},
            "next": 1,
        })
        report = health_check.collect_report(self.state, home=self.home)
        references = _find_check(
            report, "data", "data.orchestration.references")
        self.assertEqual(references["status"], "ok")
        self.assertEqual(report["overall"], "ok")

    def test_provider_empty_base_url_defaults_and_placeholder_key_policy(self):
        providers = self.state / "providers.json"
        _write_json(providers, {
            "providers": {
                "deepseek": {
                    "name": "DeepSeek Test",
                    "apiKey": FAKE_PROVIDER_SECRET,
                    "baseUrl": "",
                },
                "unused": {
                    "name": "Unused",
                    "apiKey": "",
                    "baseUrl": "   ",
                },
            },
        })
        providers.chmod(0o600)
        report = health_check.collect_report(self.state, home=self.home)
        structure = _find_check(
            report, "sources", "sources.providers.structure")
        self.assertEqual(structure["status"], "ok")
        self.assertEqual(structure["details"]["count"], 2)
        self.assertEqual(structure["details"]["usableKeyCount"], 1)
        self.assertEqual(structure["details"]["placeholderKeyCount"], 1)
        self.assertEqual(report["overall"], "ok")
        self.assertNotIn(FAKE_PROVIDER_SECRET, json.dumps(report))

        _write_json(providers, {
            "providers": {
                "unused": {"apiKey": "", "baseUrl": ""},
            },
        })
        providers.chmod(0o600)
        report = health_check.collect_report(self.state, home=self.home)
        structure = _find_check(
            report, "sources", "sources.providers.structure")
        self.assertEqual(structure["status"], "warn")
        self.assertIn(
            "没有配置可用 apiKey",
            " ".join(structure["details"].get("warnings") or []))

        _write_json(providers, {
            "providers": {
                "bad": {"apiKey": "key", "baseUrl": "ftp://example.test/v1"},
            },
        })
        providers.chmod(0o600)
        report = health_check.collect_report(self.state, home=self.home)
        structure = _find_check(
            report, "sources", "sources.providers.structure")
        self.assertEqual(structure["status"], "error")
        self.assertIn("baseUrl", json.dumps(structure))

    def test_secret_leak_in_state_log_is_reported_without_value(self):
        providers = self.state / "providers.json"
        _write_json(providers, {
            "deepseek": {
                "apiKey": FAKE_LOG_SECRET,
                "baseUrl": "http://127.0.0.1:9/v1",
            },
        })
        providers.chmod(0o600)
        logs = self.state / "code" / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        (logs / "worker.log").write_text(
            "provider call failed using key " + FAKE_LOG_SECRET + "\n",
            encoding="utf-8",
        )
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(report["overall"], "error")
        check = _find_check(report, "data", "data.secrets.leak-scan")
        self.assertEqual(check["status"], "error")
        self.assertIn("1", check["summary"])
        self.assertEqual(
            check["details"]["leaks"][0]["path"], str(logs / "worker.log"))
        self.assertEqual(check["details"]["leaks"][0]["count"], 1)
        serialized = json.dumps(report, ensure_ascii=False)
        human = health_check.render_human(report)
        self.assertNotIn(FAKE_LOG_SECRET, serialized)
        self.assertNotIn(FAKE_LOG_SECRET, human)

    def test_browser_token_permissions_and_leak_scan(self):
        token_file = self.state / "browser-session.token"
        token_file.write_text(FAKE_BROWSER_TOKEN + "\n", encoding="utf-8")
        token_file.chmod(0o644)
        (self.state / "bridge-state.json").write_text(
            json.dumps({"note": "leaked " + FAKE_BROWSER_TOKEN}),
            encoding="utf-8",
        )
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(
            _find_check(
                report, "data", "data.secrets.permissions")["status"], "warn")
        self.assertEqual(
            _find_check(
                report, "data", "data.secrets.leak-scan")["status"], "error")
        serialized = json.dumps(report, ensure_ascii=False)
        self.assertNotIn(FAKE_BROWSER_TOKEN, serialized)
        self.assertNotIn(FAKE_BROWSER_TOKEN, health_check.render_human(report))

    def test_local_agent_probe_uses_fake_path_and_short_version(self):
        fake_bin = self.tmp / "fake-bin"
        fake_bin.mkdir()
        fake_claude = fake_bin / "claude"
        fake_claude.write_text(
            "#!/bin/sh\nprintf 'claude 9.8.7\\n'\n", encoding="utf-8")
        fake_claude.chmod(0o755)
        os.environ["PATH"] = str(fake_bin)
        report = health_check.collect_report_with_options(
            self.state, home=self.home, skip_git=True)
        check = _find_check(
            report, "sources", "sources.local-agents")
        self.assertEqual(check["status"], "ok", check)
        agent = next(
            item for item in check["details"]["agents"]
            if item["id"] == "claude")
        self.assertEqual(agent["path"], str(fake_claude))
        self.assertTrue(agent["executable"])
        self.assertEqual(agent["version"], "claude 9.8.7")

    def test_no_agents_found_is_skip_not_error(self):
        empty_bin = self.tmp / "empty-bin"
        empty_bin.mkdir()
        os.environ["PATH"] = str(empty_bin)
        report = health_check.collect_report_with_options(
            self.state, home=self.home, skip_git=True)
        check = _find_check(
            report, "sources", "sources.local-agents")
        self.assertEqual(check["status"], "skip")

    def test_git_workspace_valid_and_remote_redaction(self):
        repo = _make_git_repo(self.tmp / "repo")
        _run_git(
            repo, "remote", "add", "origin",
            "https://user:" + FAKE_REMOTE_SECRET +
            "@example.com/repo.git?token=querysecret")
        _write_json(self.state / "code-workspaces.json", {
            "version": 1,
            "workspaces": [{
                "id": "ws-1",
                "name": "Repo",
                "path": str(repo),
                "projectMode": "git",
            }],
            "runs": [],
            "setupRuns": {},
        })
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(
            _find_check(report, "sources", "sources.workspaces")["status"],
            "ok")
        git_check = _find_check(report, "sources", "sources.git")
        self.assertEqual(git_check["status"], "ok")
        serialized = json.dumps(report, ensure_ascii=False)
        human = health_check.render_human(report)
        for text in (serialized, human):
            self.assertNotIn(FAKE_REMOTE_SECRET, text)
            self.assertNotIn("user:", text)
            self.assertNotIn("querysecret", text)
        remotes = git_check["details"]["workspaces"][0]["remotes"]
        self.assertEqual(
            remotes[0]["url"],
            "https://[redacted]@example.com/repo.git")

    def test_folder_workspace_allows_non_git_directory(self):
        folder = self.tmp / "plain-folder"
        folder.mkdir()
        _write_json(self.state / "code-workspaces.json", {
            "version": 1,
            "workspaces": [{
                "id": "ws-folder",
                "name": "Folder",
                "path": str(folder),
                "projectMode": "folder",
            }],
            "runs": [],
            "setupRuns": {},
        })
        report = health_check.collect_report(self.state, home=self.home)
        self.assertEqual(
            _find_check(report, "sources", "sources.workspaces")["status"],
            "ok")
        self.assertEqual(
            _find_check(report, "sources", "sources.git")["status"], "skip")

    def test_readonly_contract_preserves_state_files_and_mtimes(self):
        # Add enough files to cover orchestration, providers, logs and backups.
        providers = self.state / "providers.json"
        _write_json(providers, {
            "deepseek": {"apiKey": FAKE_PROVIDER_SECRET,
                         "baseUrl": "http://127.0.0.1:9/v1"},
        })
        providers.chmod(0o600)
        backups = self.state / "backups"
        backups.mkdir()
        (backups / "snapshot.json").write_text("{}", encoding="utf-8")
        (self.state / "worker.log").write_text("clean log\n", encoding="utf-8")

        def snapshot():
            items = {}
            for path in sorted(self.state.rglob("*")):
                if path.is_file():
                    info = path.stat()
                    items[str(path)] = (
                        info.st_mtime_ns,
                        info.st_size,
                        path.read_bytes(),
                    )
            return items

        before = snapshot()
        health_check.collect_report(self.state, home=self.home)
        after = snapshot()
        self.assertEqual(before, after)

    def test_workspace_root_api_adds_extra_workspace(self):
        repo = _make_git_repo(self.tmp / "extra-repo")
        report = health_check.collect_report(
            self.state, home=self.home, workspace_root=repo)
        git_check = _find_check(report, "sources", "sources.git")
        self.assertEqual(git_check["status"], "ok")
        paths = [
            item["path"] for item in git_check["details"]["workspaces"]
        ]
        self.assertIn(str(repo), paths)


class HealthCheckCLITest(unittest.TestCase):
    def setUp(self):
        self.tmp_obj = tempfile.TemporaryDirectory(prefix="ao-health-cli-")
        self.tmp = Path(self.tmp_obj.name)
        self.home = self.tmp / "home"
        self.state = _healthy_state(self.tmp, self.home)
        self.env = os.environ.copy()
        self.env["AGENT_OFFICE_SESSION_TOKEN"] = ""
        self.env["BRIDGE_TOKEN"] = ""
        self.env["HOME"] = str(self.home)
        empty_bin = self.tmp / "path-bin"
        empty_bin.mkdir()
        git_path = shutil.which("git", path=os.environ.get("PATH", ""))
        if git_path:
            os.symlink(git_path, empty_bin / "git")
        self.env["PATH"] = str(empty_bin)
        self._old_path = os.environ.get("PATH", "")
        os.environ["PATH"] = str(empty_bin)
        self._common_patch = mock.patch.object(
            local_agents, "_COMMON_DIRS", [])
        self._common_patch.start()
        self._path_dirs_patch = mock.patch.object(
            local_agents, "_path_dirs", _path_only_dirs)
        self._path_dirs_patch.start()

    def tearDown(self):
        self._path_dirs_patch.stop()
        self._common_patch.stop()
        os.environ["PATH"] = self._old_path
        self.tmp_obj.cleanup()

    def run_cli(self, *args):
        return subprocess.run(
            [sys.executable, str(CLI), *args],
            capture_output=True,
            text=True,
            timeout=20,
            env=self.env,
        )

    def test_cli_help_is_chinese_and_runnable(self):
        result = self.run_cli("--help")
        self.assertEqual(result.returncode, 0)
        self.assertIn("只读验证", result.stdout)
        self.assertIn("--state-dir", result.stdout)
        self.assertIn("--strict", result.stdout)
        self.assertIn("--bridge-url", result.stdout)
        self.assertIn("--skip-git", result.stdout)

    def test_cli_json_exit_codes_and_strict(self):
        ok_result = self.run_cli(
            "--state-dir", str(self.state),
            "--home", str(self.home),
            "--json",
        )
        self.assertEqual(ok_result.returncode, 0, ok_result.stderr)
        ok_payload = json.loads(ok_result.stdout)
        self.assertEqual(ok_payload["overall"], "ok")

        providers = self.state / "providers.json"
        _write_json(providers, {
            "deepseek": {
                "apiKey": "",
                "baseUrl": "http://127.0.0.1:9/v1",
            },
        })
        providers.chmod(0o644)
        warn_result = self.run_cli(
            "--state-dir", str(self.state),
            "--home", str(self.home),
            "--json",
        )
        self.assertEqual(warn_result.returncode, 0, warn_result.stderr)
        warn_payload = json.loads(warn_result.stdout)
        self.assertEqual(warn_payload["overall"], "warn")

        strict_result = self.run_cli(
            "--state-dir", str(self.state),
            "--home", str(self.home),
            "--json", "--strict",
        )
        self.assertEqual(strict_result.returncode, 1, strict_result.stderr)
        strict_payload = json.loads(strict_result.stdout)
        self.assertEqual(strict_payload["overall"], "warn")

        (self.state / "orchestration.json").write_text(
            "{broken", encoding="utf-8")
        error_result = self.run_cli(
            "--state-dir", str(self.state),
            "--home", str(self.home),
            "--json",
        )
        self.assertEqual(error_result.returncode, 2, error_result.stderr)
        error_payload = json.loads(error_result.stdout)
        self.assertEqual(error_payload["overall"], "error")
        self.assertNotIn(FAKE_PROVIDER_SECRET, error_result.stdout)

    def test_cli_invalid_usage_returns_two(self):
        result = self.run_cli("--not-a-real-option")
        self.assertEqual(result.returncode, 2)

    def test_cli_skip_git_skips_git_checks(self):
        repo = _make_git_repo(self.tmp / "cli-repo")
        _write_json(self.state / "code-workspaces.json", {
            "version": 1,
            "workspaces": [{
                "id": "ws-1", "name": "CLI Repo",
                "path": str(repo), "projectMode": "git",
            }],
            "runs": [],
            "setupRuns": {},
        })
        result = self.run_cli(
            "--state-dir", str(self.state),
            "--home", str(self.home),
            "--json", "--skip-git",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(
            _find_check(payload, "sources", "sources.git")["status"], "skip")

    def test_network_check_uses_localhost_tcp_only(self):
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind(("127.0.0.1", 0))
        listener.listen(5)
        port = listener.getsockname()[1]
        accepted = []
        stop = threading.Event()

        def accept_loop():
            listener.settimeout(0.2)
            while not stop.is_set():
                try:
                    conn, _ = listener.accept()
                except socket.timeout:
                    continue
                except OSError:
                    break
                accepted.append(True)
                try:
                    conn.settimeout(0.1)
                    data = conn.recv(1024)
                except OSError:
                    data = b""
                accepted[-1] = data
                conn.close()

        thread = threading.Thread(target=accept_loop, daemon=True)
        thread.start()
        try:
            providers = self.state / "providers.json"
            _write_json(providers, {
                "deepseek": {
                    "apiKey": FAKE_PROVIDER_SECRET,
                    "baseUrl": "http://127.0.0.1:%d/v1" % port,
                },
            })
            providers.chmod(0o600)
            report = health_check.collect_report(
                self.state, home=self.home, check_network=True)
            check = _find_check(
                report, "sources", "sources.network")
            self.assertEqual(check["status"], "ok")
            deadline = time.monotonic() + 2.0
            while (time.monotonic() < deadline and
                   (not accepted or not isinstance(accepted[0], bytes))):
                time.sleep(0.01)
            self.assertEqual(len(accepted), 1)
            self.assertEqual(accepted[0], b"",
                             "network check must not send an HTTP request")
            self.assertNotIn(FAKE_PROVIDER_SECRET, json.dumps(report))
        finally:
            stop.set()
            listener.close()
            thread.join(timeout=2)

    def test_network_check_summary_reports_reachable_and_unreachable_counts(self):
        provider_info = {
            "entries": {
                "one": {"baseUrl": "http://127.0.0.1:18081/v1"},
                "two": {"baseUrl": "http://127.0.0.1:18082/v1"},
                "three": {"baseUrl": "https://127.0.0.1:18083/v1"},
            }
        }
        calls = []

        def fake_connection(address, timeout=None):
            calls.append(address)
            if len(calls) == 1:
                return mock.Mock()
            raise ConnectionRefusedError("refused")

        with mock.patch(
                "health_check.socket.create_connection",
                side_effect=fake_connection):
            check = health_check._network_check(provider_info, True)
        self.assertEqual(check["status"], "warn")
        self.assertEqual(
            check["summary"], "1/3 个端点 TCP 可达，2 个不可达")
        self.assertEqual(len(check["details"]["failures"]), 2)
        self.assertEqual(len(check["details"]["endpoints"]), 3)

        with mock.patch(
                "health_check.socket.create_connection",
                side_effect=lambda address, timeout=None: mock.Mock()):
            healthy = health_check._network_check(provider_info, True)
        self.assertEqual(healthy["status"], "ok")
        self.assertEqual(
            healthy["summary"],
            "3/3 个端点 TCP 可达（未发送密钥或 HTTP 请求）")

    def test_bridge_health_uses_optional_session_header_without_printing_it(self):
        observed = {}

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                return

            def do_GET(self):
                observed["path"] = self.path
                observed["session"] = self.headers.get(
                    "X-Agent-Office-Session", "")
                body = json.dumps({
                    "ok": True,
                    "version": "1.74.0",
                    "stateError": "",
                }).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        token = "ao_bridge_session_9d8c7b6a5f"
        self.env["AGENT_OFFICE_SESSION_TOKEN"] = token
        try:
            url = "http://127.0.0.1:%d" % server.server_address[1]
            result = self.run_cli(
                "--state-dir", str(self.state),
                "--home", str(self.home),
                "--bridge-url", url,
                "--json",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            payload = json.loads(result.stdout)
            check = _find_check(
                payload, "sources", "sources.bridge.health")
            self.assertEqual(check["status"], "ok")
            self.assertEqual(check["details"]["version"], "1.74.0")
            self.assertEqual(observed.get("path"), "/health")
            self.assertEqual(observed.get("session"), token)
            self.assertNotIn(token, result.stdout)
            self.assertNotIn(token, result.stderr)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_bridge_health_failure_is_error(self):
        result = self.run_cli(
            "--state-dir", str(self.state),
            "--home", str(self.home),
            "--bridge-url", "http://127.0.0.1:9",
            "--json",
        )
        self.assertEqual(result.returncode, 2)
        payload = json.loads(result.stdout)
        check = _find_check(
            payload, "sources", "sources.bridge.health")
        self.assertEqual(check["status"], "error")


if __name__ == "__main__":
    unittest.main()
