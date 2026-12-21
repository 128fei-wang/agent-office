#!/usr/bin/env python3
"""Regression tests for v1.93 dogfood fixes (T94-0).

Covers:
1. ``orca.yaml`` setup inheritance: empty dispatch/task/run ``setupCommand``
   must not be forwarded as an explicit empty string, explicit values still
   win and ``setupMode: skip`` still skips setup.
2. ``allowEmptyDiff`` for read-only workers: dispatch -> Run/Task/Dispatch ->
   CodeRun -> runner ``--allow-empty-diff``, empty diff review flow and
   acceptance.
"""
import http.client
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BRIDGE = ROOT / "bridge.py"
RUNNER = ROOT / "runner.py"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import code_workspace  # noqa: E402
import orchestration  # noqa: E402
import project_config  # noqa: E402

DEFAULT_ORIGIN = "http://127.0.0.1:5173"

FAKE_CLAUDE_SOURCE = r'''
import sys

if "--version" in sys.argv[1:]:
    print("fake-claude 9.0.0")
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "auth":
    print("{}")
    sys.exit(0)
print("read-only analysis complete")
sys.exit(0)
'''


def free_port():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def make_git_repo(path):
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "GIT_AUTHOR_NAME": "Test",
           "GIT_AUTHOR_EMAIL": "t@example.test",
           "GIT_COMMITTER_NAME": "Test",
           "GIT_COMMITTER_EMAIL": "t@example.test"}
    subprocess.run(["git", "-C", str(path), "init", "-q"], check=True, env=env)
    subprocess.run(["git", "-C", str(path), "config", "user.name", "Test"],
                   check=True, env=env)
    subprocess.run(["git", "-C", str(path), "config", "user.email",
                    "t@example.test"], check=True, env=env)
    (path / "README.md").write_text("base\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(path), "add", "-A"], check=True, env=env)
    subprocess.run(["git", "-C", str(path), "commit", "-qm", "base"],
                   check=True, env=env)
    return path


def write_fake_cli(directory, name="claude", source=FAKE_CLAUDE_SOURCE):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    script = directory / name
    script.write_text("#!" + sys.executable + "\n" + source, encoding="utf-8")
    script.chmod(0o755)
    return script


class StoreFakeRunnerMixin:
    """Temporary git repo + fake runner that records argv."""

    def make_store_env(self, prefix, orca_config=None):
        self.tmp = Path(tempfile.mkdtemp(prefix=prefix))
        self.repo = make_git_repo(self.tmp / "repo")
        if orca_config is not None:
            (self.repo / project_config.PROJECT_CONFIG_FILENAME).write_text(
                orca_config, encoding="utf-8")
            subprocess.run(["git", "-C", str(self.repo), "add", "-A"],
                           check=True, capture_output=True)
            subprocess.run(["git", "-C", str(self.repo), "commit", "-qm",
                            "orca config"], check=True, capture_output=True)
        self.state = self.tmp / "state"
        self.runner_log = self.tmp / "runner-args.json"
        self.fake_runner = self.tmp / "fake-runner.py"
        self.fake_runner.write_text(
            "import json, pathlib, sys\n"
            "pathlib.Path(%r).write_text(json.dumps(sys.argv), "
            "encoding='utf-8')\n" % str(self.runner_log),
            encoding="utf-8")
        self.cw = code_workspace.CodeWorkspaceStore(
            self.state, runner_path=self.fake_runner)
        self.workspace = self.cw.add_workspace(str(self.repo), "Dogfood Repo")
        self.orch = orchestration.OrchestrationStore(
            self.tmp / "orchestration.json")
        self.pids = []

    def cleanup_store_env(self):
        for pid in self.pids:
            if not pid:
                continue
            try:
                os.waitpid(pid, 0)
            except (ChildProcessError, OSError):
                pass
        shutil.rmtree(self.tmp, ignore_errors=True)

    def start_code_run(self, body):
        run = self.cw.start_run(self.workspace["id"], body)
        self.pids.append(int(run.get("pid") or 0))
        return run

    def wait_fake_runner(self, run):
        procs = getattr(self.cw, "_runner_procs", None)
        proc = procs.pop(run.get("id"), None) if isinstance(procs, dict) else None
        if proc is not None:
            try:
                proc.wait(timeout=5)
            except Exception:
                pass
        else:
            pid = int(run.get("pid") or 0)
            if pid:
                try:
                    os.waitpid(pid, 0)
                except (ChildProcessError, OSError):
                    pass
        deadline = time.time() + 5
        while time.time() < deadline and not self.runner_log.is_file():
            time.sleep(0.02)

    def read_runner_argv(self):
        deadline = time.time() + 5
        while time.time() < deadline:
            if self.runner_log.is_file():
                return json.loads(self.runner_log.read_text("utf-8"))
            time.sleep(0.02)
        self.fail("fake runner did not record argv")


class SetupInheritanceStoreTest(StoreFakeRunnerMixin, unittest.TestCase):
    ORCA_SETUP = "printf ok > setup-ran.txt"

    def setUp(self):
        self.make_store_env(
            "ao-dogfood-setup-",
            orca_config='setup: "%s"\n' % self.ORCA_SETUP)

    def tearDown(self):
        self.cleanup_store_env()

    def bridge_like_body(self, dispatch, task, run):
        """Mirror the body assembled by ``_start_orchestration_worker``."""
        setup_command = (
            dispatch.get("setupCommand") or task.get("setupCommand") or
            run.get("setupCommand") or "")
        allow_empty_diff = bool(dispatch.get(
            "allowEmptyDiff",
            task.get("allowEmptyDiff", run.get("allowEmptyDiff"))))
        body = {
            "prompt": "read-only task",
            "preservePrompt": True,
            "agentCmd": "true",
            "executor": "cli",
            "providerId": "nvidia",
            "provider": "nvidia",
            "permission": "review",
            "permissionMode": "auto-edits",
            "testCommand": dispatch.get("testCommand") or
                           run.get("testCommand") or "",
            "baseBranch": "",
            "base": "",
            "setupMode": (dispatch.get("setupMode") or
                          task.get("setupMode") or
                          run.get("setupMode") or "run"),
            "setupKey": dispatch.get("setupKey") or dispatch["id"],
            "expectedPaths": [],
            "timeout": 60,
            "allowEmptyDiff": allow_empty_diff,
        }
        if setup_command:
            body["setupCommand"] = setup_command
        return body

    def create_bridge_dispatch(self, run_extra=None, task_extra=None,
                               dispatch_extra=None):
        run = self.orch.create_run({
            "objective": "dogfood setup", "workspaceId": self.workspace["id"],
            "agentCmd": "true", "agentName": "tester",
            **(run_extra or {}),
        })
        task = self.orch.add_task(run["id"], {
            "title": "setup inheritance", **(task_extra or {}),
        })
        dispatch = self.orch.create_dispatch(task["id"], {
            "worktreeMode": "new-top-level", **(dispatch_extra or {}),
        })
        return run, task, dispatch

    def test_orca_yaml_setup_is_inherited_when_setup_command_is_empty(self):
        run, task, dispatch = self.create_bridge_dispatch()
        body = self.bridge_like_body(dispatch, task, run)
        self.assertNotIn("setupCommand", body)
        self.assertFalse(dispatch["setupCommand"])
        started = self.start_code_run(body)
        self.wait_fake_runner(started)
        self.assertEqual(started["setupCommand"], self.ORCA_SETUP)
        self.assertEqual(started["setupMode"], "run")
        self.assertTrue(started["setupExecuted"])
        self.assertEqual(started["setupStatus"], "succeeded")
        worktree = Path(started["worktree"])
        self.assertEqual(
            (worktree / "setup-ran.txt").read_text("utf-8"), "ok")
        argv = self.read_runner_argv()
        self.assertEqual(
            argv[argv.index("--worktree") + 1], str(worktree))

    def test_explicit_setup_command_wins_across_run_task_dispatch(self):
        cases = [
            ("run", "printf run > run-setup.txt", "run-setup.txt", "run"),
            ("task", "printf task > task-setup.txt", "task-setup.txt", "task"),
            ("dispatch", "printf dispatch > dispatch-setup.txt",
             "dispatch-setup.txt", "dispatch"),
        ]
        for layer, command, filename, payload in cases:
            run_extra = {"setupCommand": command} if layer == "run" else {}
            task_extra = {"setupCommand": command} if layer == "task" else {}
            dispatch_extra = (
                {"setupCommand": command} if layer == "dispatch" else {})
            run, task, dispatch = self.create_bridge_dispatch(
                run_extra=run_extra, task_extra=task_extra,
                dispatch_extra=dispatch_extra)
            body = self.bridge_like_body(dispatch, task, run)
            self.assertIn("setupCommand", body, layer)
            self.assertEqual(body["setupCommand"], command, layer)
            started = self.start_code_run(body)
            self.wait_fake_runner(started)
            self.assertEqual(started["setupCommand"], command, layer)
            self.assertTrue(started["setupExecuted"], layer)
            worktree = Path(started["worktree"])
            self.assertEqual(
                (worktree / filename).read_text("utf-8"), payload, layer)
            self.assertFalse((worktree / "setup-ran.txt").exists(), layer)

    def test_setup_mode_skip_still_skips_setup(self):
        run, task, dispatch = self.create_bridge_dispatch(dispatch_extra={
            "setupCommand": "printf skipped > skipped.txt",
            "setupMode": "skip",
        })
        body = self.bridge_like_body(dispatch, task, run)
        self.assertEqual(body["setupMode"], "skip")
        started = self.start_code_run(body)
        self.wait_fake_runner(started)
        self.assertEqual(started["setupMode"], "skip")
        self.assertFalse(started["setupExecuted"])
        self.assertEqual(started["setupStatus"], "skipped")
        worktree = Path(started["worktree"])
        self.assertFalse((worktree / "skipped.txt").exists())

        # Explicit skip also suppresses an inherited orca.yaml setup.
        run2, task2, dispatch2 = self.create_bridge_dispatch(
            dispatch_extra={"setupMode": "skip"})
        body2 = self.bridge_like_body(dispatch2, task2, run2)
        self.assertNotIn("setupCommand", body2)
        self.assertEqual(body2["setupMode"], "skip")
        started2 = self.start_code_run(body2)
        self.wait_fake_runner(started2)
        self.assertEqual(started2["setupMode"], "skip")
        self.assertFalse(started2["setupExecuted"])
        self.assertEqual(started2["setupStatus"], "skipped")
        self.assertFalse(
            (Path(started2["worktree"]) / "setup-ran.txt").exists())


class AllowEmptyDiffRecordTest(StoreFakeRunnerMixin, unittest.TestCase):
    def setUp(self):
        self.make_store_env("ao-dogfood-record-")

    def tearDown(self):
        self.cleanup_store_env()

    def test_orchestration_records_and_public_outputs_keep_flag(self):
        default_run = self.orch.create_run({
            "objective": "default", "workspaceId": "ws-1",
            "agentCmd": "printf worker",
        })
        self.assertFalse(self.orch._run(default_run["id"])["allowEmptyDiff"])
        self.assertFalse(default_run["allowEmptyDiff"])

        run = self.orch.create_run({
            "objective": "read-only", "workspaceId": "ws-1",
            "agentCmd": "printf worker", "allowEmptyDiff": True,
        })
        self.assertTrue(self.orch._run(run["id"])["allowEmptyDiff"])
        self.assertTrue(run["allowEmptyDiff"])

        task = self.orch.add_task(run["id"], {
            "title": "read-only task", "allowEmptyDiff": True,
        })
        self.assertTrue(self.orch._task(task["id"])["allowEmptyDiff"])
        self.assertTrue(task["allowEmptyDiff"])

        dispatch = self.orch.create_dispatch(task["id"])
        self.assertTrue(self.orch._dispatch(dispatch["id"])["allowEmptyDiff"])
        self.assertTrue(dispatch["allowEmptyDiff"])

        # Run-level default flows through a task that did not set the flag.
        inherited_task = self.orch.add_task(run["id"], {"title": "inherited"})
        self.assertNotIn("allowEmptyDiff", self.orch._task(inherited_task["id"]))
        inherited = self.orch.create_dispatch(inherited_task["id"])
        self.assertTrue(inherited["allowEmptyDiff"])
        self.assertTrue(self.orch._dispatch(inherited["id"])["allowEmptyDiff"])

        # An explicit False on the dispatch overrides the task/run default.
        second_task = self.orch.add_task(run["id"], {
            "title": "explicit false", "allowEmptyDiff": True,
        })
        explicit_false = self.orch.create_dispatch(
            second_task["id"], {"allowEmptyDiff": False})
        self.assertFalse(explicit_false["allowEmptyDiff"])

        legacy = self.orch.create_run({
            "objective": "legacy", "workspaceId": "ws-1",
            "agentCmd": "printf worker",
        })
        legacy_task = self.orch.add_task(legacy["id"], {"title": "legacy"})
        legacy_dispatch = self.orch.create_dispatch(legacy_task["id"])
        for record in (
                self.orch._run(legacy["id"]),
                self.orch._task(legacy_task["id"]),
                self.orch._dispatch(legacy_dispatch["id"])):
            record.pop("allowEmptyDiff", None)
        self.assertFalse(
            self.orch.public_run(self.orch._run(legacy["id"]))
            ["allowEmptyDiff"])
        self.assertFalse(
            self.orch.public_task(self.orch._task(legacy_task["id"]))
            ["allowEmptyDiff"])
        self.assertFalse(
            self.orch.public_dispatch(
                self.orch._dispatch(legacy_dispatch["id"]))
            ["allowEmptyDiff"])

    def test_retry_preserves_allow_empty_diff(self):
        run = self.orch.create_run({
            "objective": "retry read-only", "workspaceId": "ws-1",
            "agentCmd": "printf worker", "allowEmptyDiff": True,
        })
        task = self.orch.add_task(run["id"], {
            "title": "retry", "allowEmptyDiff": True,
        })
        dispatch = self.orch.create_dispatch(task["id"])
        self.orch.settle_dispatch(dispatch["id"], "failed", {"id": "cr-1"})
        retry = self.orch.retry_dispatch(dispatch["id"])
        self.assertTrue(retry["allowEmptyDiff"])
        self.assertTrue(self.orch._dispatch(retry["id"])["allowEmptyDiff"])

    def test_code_workspace_records_flag_and_passes_runner_arg(self):
        run = self.start_code_run({
            "prompt": "read-only", "agentCmd": "true", "permission": "review",
            "allowEmptyDiff": True,
        })
        self.wait_fake_runner(run)
        self.assertTrue(run["allowEmptyDiff"])
        raw = next(row for row in self.cw.data["runs"]
                   if row["id"] == run["id"])
        self.assertIs(raw["allowEmptyDiff"], True)
        self.assertTrue(self.cw.get_run(run["id"])["allowEmptyDiff"])
        argv = self.read_runner_argv()
        self.assertIn("--allow-empty-diff", argv)

        self.runner_log.unlink()
        default = self.start_code_run({
            "prompt": "default", "agentCmd": "true", "permission": "review",
        })
        self.wait_fake_runner(default)
        self.assertFalse(default["allowEmptyDiff"])
        self.assertNotIn("--allow-empty-diff", self.read_runner_argv())


class RunnerAllowEmptyDiffTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-dogfood-runner-"))
        self.repo = make_git_repo(self.tmp / "repo")
        self.state = self.tmp / "state"
        self.state.mkdir()
        self.base = subprocess.run(
            ["git", "-C", str(self.repo), "rev-parse", "HEAD"],
            capture_output=True, text=True, check=True).stdout.strip()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_runner(self, task_id, *extra):
        env = dict(os.environ)
        env["BRIDGE_STATE_DIR"] = str(self.state)
        proc = subprocess.run(
            [sys.executable, str(RUNNER),
             "--task-id", task_id,
             "--worktree", str(self.repo),
             "--base-commit", self.base,
             "--agent-cmd", "true",
             "--output-log", str(self.tmp / ("%s.log" % task_id)),
             *extra],
            env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(proc.returncode, 0, proc.stderr or proc.stdout)
        lines = [line for line in proc.stdout.splitlines() if line.strip()]
        return json.loads(lines[-1])

    def test_empty_diff_gate_matrix(self):
        without_flag = self.run_runner("task-empty")
        self.assertEqual(without_flag["status"], "failed")
        self.assertEqual(without_flag["fail_reason"], "empty_run")
        self.assertFalse(without_flag["has_diff"])

        allowed = self.run_runner("task-allowed", "--allow-empty-diff")
        self.assertEqual(allowed["status"], "waiting_approval")
        self.assertEqual(allowed["review_reason"], "no_change_allowed")
        self.assertFalse(allowed["has_diff"])

        claim_only = self.run_runner(
            "task-claim", "--claim", '{"noChange": true}')
        self.assertEqual(claim_only["status"], "waiting_approval")
        self.assertEqual(claim_only["review_reason"], "no_change_claim")

        both = self.run_runner(
            "task-both", "--allow-empty-diff",
            "--claim", '{"noChange": true}')
        self.assertEqual(both["status"], "waiting_approval")
        self.assertEqual(both["review_reason"], "no_change_claim")

        test_failed = self.run_runner(
            "task-test-fail", "--allow-empty-diff",
            "--test-command", "python3 -m unittest no_such_module_xyz")
        self.assertEqual(test_failed["status"], "failed")
        self.assertEqual(test_failed["fail_reason"], "test_failed")


class BridgeDogfoodIntegrationTest(unittest.TestCase):
    """Real temporary bridge + fake claude CLI end-to-end."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-dogfood-bridge-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.workspace = make_git_repo(self.root / "repo")
        self.bin = self.root / "bin"
        write_fake_cli(self.bin, "claude")
        self.session_token = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session_token + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        self.providers = self.state / "providers.json"
        self.providers.write_text(
            json.dumps({"anthropic": {"apiKey": "test-ant-key"}}),
            encoding="utf-8")
        self.providers.chmod(0o600)
        self.port = free_port()
        self.proc = None
        self.log = self.root / "bridge.log"
        self.created_ids = []
        self.start_bridge()

    def env(self):
        return {
            "HOME": str(self.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.providers),
            "AGENT_OFFICE_BRIDGE_URL": "http://127.0.0.1:%d" % self.port,
            "AO_PR_WATCH_AUTOPOLL": "0",
            "PATH": str(self.bin) + ":/usr/bin:/bin",
        }

    def start_bridge(self):
        with self.log.open("ab") as handle:
            self.proc = subprocess.Popen(
                [sys.executable, "-B", "-I", str(BRIDGE),
                 "--port", str(self.port)],
                cwd=str(self.root), env=self.env(),
                stdout=handle, stderr=subprocess.STDOUT)
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                status, _ = self.request("/health", session=False, origin=None)
                if status == 200:
                    return
            except Exception:
                pass
            time.sleep(0.05)
        self.fail("bridge did not start rc=%r: %s" % (
            self.proc.poll() if self.proc else None,
            self.log.read_text(encoding="utf-8", errors="replace")[-1800:]))

    def stop_bridge(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=4)
        self.proc = None

    def tearDown(self):
        for sid in self.created_ids:
            try:
                self.request("/agent-sessions/%s/stop" % sid,
                             method="POST", body={})
            except Exception:
                pass
        self.stop_bridge()
        time.sleep(0.25)
        self.tmp.cleanup()

    def request(self, path, method="GET", body=None, session=True,
                origin=DEFAULT_ORIGIN):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"}
        if session:
            headers["X-Agent-Office-Session"] = self.session_token
        if origin:
            headers["Origin"] = origin
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else None
            return resp.status, payload
        finally:
            conn.close()

    def git(self, *args):
        result = subprocess.run(
            ["git", "-C", str(self.workspace), *args],
            capture_output=True, text=True, check=True)
        return result.stdout.strip()

    def create_workspace_and_session(self):
        status, workspace = self.request(
            "/code/workspaces", method="POST",
            body={"path": str(self.workspace), "name": "Dogfood Repo"})
        self.assertEqual(status, 201, workspace)
        workspace_id = workspace["workspace"]["id"]
        status, created = self.request(
            "/agent-sessions", method="POST",
            body={"workspaceId": workspace_id, "agentKind": "claude",
                  "title": "Dogfood Session",
                  "permissionMode": "supervised"})
        self.assertEqual(status, 201, created)
        sid = created["session"]["id"]
        self.created_ids.append(sid)
        return workspace_id, sid

    def wait_worker(self, sid, dispatch_id, predicate, timeout=30.0):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            status, payload = self.request("/agent-sessions/%s/workers" % sid)
            last = (status, payload)
            if status == 200:
                row = next((item for item in payload.get("workers") or []
                            if item.get("dispatchId") == dispatch_id), None)
                if row and predicate(row):
                    return row
            time.sleep(0.15)
        self.fail("worker condition not reached for %s: %r" % (
            dispatch_id, last))

    def wait_code_run(self, run_id, predicate, timeout=30.0):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            status, payload = self.request("/code/runs/%s" % run_id)
            last = (status, payload)
            if status == 200 and payload and predicate(payload["run"]):
                return payload["run"]
            time.sleep(0.15)
        self.fail("code run condition not reached for %s: %r" % (
            run_id, last))

    def test_worker_dispatch_inherits_orca_yaml_setup(self):
        orca = self.workspace / project_config.PROJECT_CONFIG_FILENAME
        orca.write_text('setup: "printf ok > setup-ran.txt"\n',
                        encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-qm", "add orca config")
        _workspace_id, sid = self.create_workspace_and_session()

        status, created = self.request(
            "/agent-sessions/%s/workers" % sid, method="POST",
            body={"title": "只读 setup 继承", "spec": "验证 orca.yaml setup 继承",
                  "agentKind": "claude"})
        self.assertEqual(status, 201, created)
        dispatch_id = created["dispatch"]["id"]
        code_run_id = created["codeRun"]["id"]

        run = self.wait_code_run(
            code_run_id,
            lambda row: row.get("status") not in ("starting", "running",
                                                  "queued"))
        self.assertEqual(run["setupCommand"], "printf ok > setup-ran.txt")
        self.assertEqual(run["setupStatus"], "succeeded")
        self.assertTrue(run["setupExecuted"])
        self.assertFalse(run["allowEmptyDiff"])
        worktree = Path(run["worktree"])
        self.assertEqual(
            (worktree / "setup-ran.txt").read_text("utf-8"), "ok")
        self.wait_worker(
            sid, dispatch_id, lambda row: row.get("status") == "completed")

    def test_allow_empty_diff_failure_and_accept_flow(self):
        _workspace_id, sid = self.create_workspace_and_session()

        status, plain = self.request(
            "/agent-sessions/%s/workers" % sid, method="POST",
            body={"title": "只读任务未开启", "spec": "只输出文本不改文件",
                  "agentKind": "claude"})
        self.assertEqual(status, 201, plain)
        self.assertFalse(plain["dispatch"]["allowEmptyDiff"])
        plain_row = self.wait_worker(
            sid, plain["dispatch"]["id"],
            lambda row: row.get("status") in ("completed", "failed",
                                              "stopped"))
        self.assertEqual(plain_row["status"], "failed")
        self.assertIn("empty_run", plain_row["error"])
        plain_run = self.request(
            "/code/runs/%s" % plain["codeRun"]["id"])[1]["run"]
        self.assertEqual(plain_run["status"], "failed")
        self.assertEqual(plain_run["failReason"], "empty_run")
        self.assertFalse(plain_run["allowEmptyDiff"])

        status, allowed = self.request(
            "/agent-sessions/%s/workers" % sid, method="POST",
            body={"title": "只读任务开启", "spec": "只输出文本不改文件",
                  "agentKind": "claude", "allowEmptyDiff": True})
        self.assertEqual(status, 201, allowed)
        dispatch_id = allowed["dispatch"]["id"]
        task_id = allowed["task"]["id"]
        code_run_id = allowed["codeRun"]["id"]
        self.assertTrue(allowed["dispatch"]["allowEmptyDiff"])

        row = self.wait_worker(
            sid, dispatch_id,
            lambda item: (item.get("status") == "completed" and
                          item.get("taskStatus") == "review"))
        self.assertTrue(row["reviewReady"])

        status, detail = self.request(
            "/agent-sessions/%s/workers/%s" % (sid, dispatch_id))
        self.assertEqual(status, 200, detail)
        self.assertTrue(detail["worker"]["reviewReady"])
        self.assertTrue(detail["detail"]["dispatch"]["allowEmptyDiff"])

        code_run = self.request("/code/runs/%s" % code_run_id)[1]["run"]
        self.assertEqual(code_run["status"], "waiting_approval")
        self.assertEqual(code_run["reviewReason"], "no_change_allowed")
        self.assertTrue(code_run["allowEmptyDiff"])

        base_head = self.git("rev-parse", "HEAD")
        self.assertEqual(self.git("status", "--porcelain"), "")
        status, accepted = self.request(
            "/orchestration/tasks/%s/accept" % task_id, method="POST",
            body={"note": "read-only accepted"})
        self.assertEqual(status, 200, accepted)
        self.assertTrue(accepted["mergedToBase"])
        self.assertEqual(accepted["task"]["status"], "done")
        self.assertEqual(self.git("rev-parse", "HEAD"), base_head)
        self.assertEqual(self.git("status", "--porcelain"), "")


if __name__ == "__main__":
    unittest.main()
