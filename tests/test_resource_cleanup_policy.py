#!/usr/bin/env python3
"""Resource ledger, auto-release policy, cleanup protection and orca.yaml tests."""
from __future__ import annotations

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
import urllib.error
import urllib.request
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "bridge.py"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import code_workspace  # noqa: E402
import orchestration  # noqa: E402
import project_config  # noqa: E402

OPENER = build_opener(ProxyHandler({}))
SENSITIVE_PREFIXES = (
    "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
    "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
    "ARK_", "WORKBUDDY_", "OLLAMA_",
)


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=25.0, interval=0.1, message="condition"):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as exc:  # noqa: BLE001
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("%s: %r" % (message, last_error))
    raise AssertionError("timed out waiting for " + message)


class OrcaConfigAndPolicyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-rc-policy-"))
        self.state = self.tmp / "state"
        self.git_env = {
            key: value for key, value in os.environ.items()
            if not key.startswith(SENSITIVE_PREFIXES)
        }
        self.git_env.update({
            "HOME": str(self.tmp / "home"),
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "LC_ALL": "C",
            "LANG": "C",
            "GIT_TERMINAL_PROMPT": "0",
        })
        Path(self.git_env["HOME"]).mkdir()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def git(self, repo, *args, check=True):
        result = subprocess.run(
            ["git", "-C", str(repo)] + list(args),
            capture_output=True, text=True, encoding="utf-8",
            errors="replace", timeout=30, env=self.git_env)
        if check and result.returncode != 0:
            raise AssertionError(result.stderr or result.stdout)
        return result

    def make_repo(self, name="repo"):
        repo = self.tmp / name
        repo.mkdir()
        self.git(repo, "init", "-q")
        self.git(repo, "checkout", "-qb", "main")
        self.git(repo, "config", "user.name", "Policy Test")
        self.git(repo, "config", "user.email", "policy@example.test")
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        self.git(repo, "add", "-A")
        self.git(repo, "commit", "-qm", "base")
        return repo

    def test_orca_run_command_and_save_policy_parse_validate_and_expose(self):
        repo = self.make_repo()
        marker = repo / "must-not-run.txt"
        (repo / "orca.yaml").write_text(
            "runCommand: \"touch %s\"\n"
            "savePolicy: ON_ACCEPT\n" % marker.name,
            encoding="utf-8",
        )
        loaded = project_config.load_project_config(repo)
        self.assertEqual(loaded["errors"], [])
        self.assertEqual(loaded["unknownKeys"], [])
        self.assertEqual(loaded["config"]["runCommand"],
                         "touch " + marker.name)
        self.assertEqual(loaded["config"]["savePolicy"], "on_accept")

        defaults = project_config.config_defaults_for_run(
            loaded["config"], {})
        self.assertEqual(defaults["runCommand"], "touch " + marker.name)
        self.assertEqual(defaults["savePolicy"], "on_accept")
        overridden = project_config.config_defaults_for_run(
            loaded["config"], {"runCommand": "custom", "savePolicy": "never"})
        self.assertEqual(overridden, {})

        (repo / "orca.yaml").write_text(
            "savePolicy: automatic\n", encoding="utf-8")
        invalid = project_config.load_project_config(repo)
        self.assertEqual(invalid["config"], {})
        self.assertEqual(invalid["errors"][0]["code"], "bad_save_policy")
        (repo / "orca.yaml").write_text(
            "runCommand: [echo, no]\n", encoding="utf-8")
        invalid_command = project_config.load_project_config(repo)
        self.assertEqual(invalid_command["config"], {})
        self.assertEqual(
            invalid_command["errors"][0]["code"], "bad_config_type")

        (repo / "orca.yaml").write_text(
            "runCommand: \"touch %s\"\n"
            "savePolicy: on_accept\n" % marker.name,
            encoding="utf-8",
        )
        runner = self.tmp / "fake-runner.py"
        runner.write_text("import sys\nsys.exit(0)\n", encoding="utf-8")
        store = code_workspace.CodeWorkspaceStore(
            self.state, runner_path=runner)
        workspace = store.add_workspace(str(repo), "Policy Repo")
        run = store.start_run(workspace["id"], {
            "prompt": "config exposure",
            "agentCmd": "true",
            "permission": "review",
        })
        pid = int(run.get("pid") or 0)
        if pid:
            try:
                os.waitpid(pid, 0)
            except (ChildProcessError, OSError):
                pass
        self.assertEqual(run["runCommand"], "touch " + marker.name)
        self.assertEqual(run["savePolicy"], "on_accept")
        try:
            store.release_run_worktree(run["id"], reason="test")
        except Exception:
            pass
        self.assertFalse(marker.exists())

        with self.assertRaises(code_workspace.CodeWorkspaceError) as raised:
            store.start_run(workspace["id"], {
                "prompt": "bad policy",
                "agentCmd": "true",
                "savePolicy": "automatic",
            })
        self.assertEqual(raised.exception.code, "bad_save_policy")
        self.assertEqual(raised.exception.status, 400)

    def test_auto_release_policy_precedence_and_validation(self):
        store = orchestration.OrchestrationStore(
            self.state / "orchestration.json")
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            store.create_run({
                "objective": "bad policy", "workspaceId": "ws-1",
                "autoReleasePolicy": "force",
            })
        self.assertEqual(raised.exception.code, "bad_auto_release_policy")

        default_run = store.create_run({
            "objective": "default policy", "workspaceId": "ws-1",
            "agentCmd": "true",
        })
        self.assertEqual(default_run["autoReleasePolicy"], "safe")
        retained_run = store.create_run({
            "objective": "retain policy", "workspaceId": "ws-1",
            "agentCmd": "true", "autoReleasePolicy": "retain",
        })
        self.assertEqual(retained_run["autoReleasePolicy"], "retain")

        inherited_task = store.add_task(
            retained_run["id"], {"title": "Inherited"})
        inherited = store.create_dispatch(inherited_task["id"])
        self.assertEqual(inherited["autoReleasePolicy"], "retain")
        self.assertEqual(
            inherited["autoReleasePolicySource"], "run:autoReleasePolicy")

        safe_task = store.add_task(retained_run["id"], {
            "title": "Task safe", "autoReleasePolicy": "safe",
            "autoReleaseSeconds": 0,
        })
        safe_dispatch = store.create_dispatch(safe_task["id"])
        self.assertEqual(safe_dispatch["autoReleasePolicy"], "safe")
        self.assertEqual(
            safe_dispatch["autoReleasePolicySource"],
            "task:autoReleasePolicy")

        explicit_task = store.add_task(
            retained_run["id"], {"title": "Dispatch override"})
        explicit = store.create_dispatch(
            explicit_task["id"], {"autoReleasePolicy": "retain"})
        self.assertEqual(explicit["autoReleasePolicy"], "retain")
        self.assertEqual(
            explicit["autoReleasePolicySource"],
            "dispatch:autoReleasePolicy")
        configured = store.configure_dispatch_lifecycle(
            explicit["id"], {"autoReleasePolicy": "safe"}, actor="tester")
        self.assertEqual(configured["autoReleasePolicy"], "safe")
        self.assertEqual(
            configured["autoReleasePolicySource"],
            "dispatch:autoReleasePolicy")

        updated = store.update_task(
            inherited_task["id"], {"autoReleasePolicy": "safe"})
        self.assertEqual(updated["autoReleasePolicy"], "safe")
        with self.assertRaises(orchestration.OrchestrationError) as raised:
            store.update_task(
                safe_task["id"], {"autoReleasePolicy": "force"})
        self.assertEqual(raised.exception.code, "bad_auto_release_policy")


class ResourceCleanupBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="ao-resource-cleanup-")
        cls.root = Path(cls.tmp.name).resolve()
        cls.state = cls.root / "state"
        cls.state.mkdir(mode=0o700)
        cls.home = cls.root / "home"
        cls.home.mkdir()
        cls.fixtures = cls.root / "fixtures"
        cls.fixtures.mkdir()
        cls.session = secrets.token_hex(32)
        token_path = cls.state / "browser-session.token"
        token_path.write_text(cls.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        providers_path = cls.state / "providers.json"
        providers_path.write_text("{}", encoding="utf-8")
        providers_path.chmod(0o600)
        cls.port = free_port()
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.git_env = cls._base_env()
        cls.git_env.update({
            "HOME": str(cls.home),
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "LC_ALL": "C",
            "LANG": "C",
            "GIT_TERMINAL_PROMPT": "0",
            "GIT_AUTHOR_NAME": "Resource Test",
            "GIT_AUTHOR_EMAIL": "resource@example.test",
            "GIT_COMMITTER_NAME": "Resource Test",
            "GIT_COMMITTER_EMAIL": "resource@example.test",
        })
        env = dict(cls.git_env)
        env.update({
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(cls.state),
            "BRIDGE_STATE": str(cls.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(providers_path),
            "AGENT_OFFICE_BRIDGE_URL": cls.base,
            "AGENT_OFFICE_SESSION_HOST_DIR": str(cls.state / "session-host"),
            "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART": "1",
            "AO_RUNNER_HEARTBEAT_SEC": "0.1",
            "AO_SESSION_HOST_IDLE_EXIT": "1",
        })
        cls.bridge_log = cls.root / "bridge.log"
        with cls.bridge_log.open("ab") as log:
            cls.proc = subprocess.Popen(
                [sys.executable, "-I", str(BRIDGE),
                 "--port", str(cls.port)],
                cwd=str(cls.root),
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
        try:
            wait_until(cls._healthy, timeout=30.0, message="bridge health")
        except Exception:
            if cls.proc.poll() is None:
                cls.proc.kill()
                cls.proc.wait(timeout=5)
            raise

    @classmethod
    def _base_env(cls):
        return {
            key: value for key, value in os.environ.items()
            if not key.startswith(SENSITIVE_PREFIXES) and
            key not in (
                "BRIDGE_TOKEN", "BRIDGE_STATE_DIR", "BRIDGE_STATE",
                "BRIDGE_PROVIDERS", "AGENT_OFFICE_BRIDGE_URL",
                "AGENT_OFFICE_SESSION_HOST_DIR",
                "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
            ) and
            not key.startswith(("GIT_AUTHOR_", "GIT_COMMITTER_")) and
            key != "EMAIL"
        }

    @classmethod
    def _healthy(cls):
        try:
            with OPENER.open(cls.base + "/health", timeout=1.0) as response:
                return response.status == 200
        except Exception:
            return False

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, "proc", None) and cls.proc.poll() is None:
            cls.proc.terminate()
            try:
                cls.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.proc.kill()
                cls.proc.wait(timeout=5)
        cls.tmp.cleanup()

    def request(self, path, method="GET", body=None, timeout=25):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={
                "Content-Type": "application/json",
                "Origin": "http://127.0.0.1:5173",
                "X-Agent-Office-Session": self.session,
            },
        )
        try:
            with OPENER.open(req, timeout=timeout) as response:
                raw = response.read().decode("utf-8")
                return response.status, (
                    json.loads(raw) if raw.startswith(("{", "[")) else raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return exc.code, (
                json.loads(raw) if raw.startswith(("{", "[")) else raw)

    def git(self, repo, *args, check=True):
        result = subprocess.run(
            ["git", "-C", str(repo)] + list(args),
            capture_output=True, text=True, encoding="utf-8",
            errors="replace", timeout=30, env=self.git_env)
        if check and result.returncode != 0:
            raise AssertionError(
                "git %s failed: %s" % (
                    " ".join(args), (result.stderr or result.stdout).strip()))
        return result

    def make_workspace(self, label):
        root = self.fixtures / ("%s-%s" % (label, secrets.token_hex(4)))
        repo = root / "repo"
        remote = root / "origin.git"
        repo.mkdir(parents=True)
        self.git(root, "init", "--bare", "-q", str(remote))
        self.git(repo, "init", "-q")
        self.git(repo, "checkout", "-qb", "main")
        self.git(repo, "config", "user.name", "Resource Test")
        self.git(repo, "config", "user.email", "resource@example.test")
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        self.git(repo, "add", "-A")
        self.git(repo, "commit", "-qm", "base")
        self.git(repo, "remote", "add", "origin", str(remote))
        self.git(repo, "push", "-u", "origin", "main")
        status, payload = self.request("/code/workspaces", "POST", {
            "path": str(repo), "name": label,
        })
        self.assertEqual(status, 201, payload)
        return repo, remote, payload["workspace"]

    def create_run(self, workspace_id, policy="safe"):
        status, payload = self.request("/orchestration/runs", "POST", {
            "objective": "resource cleanup test",
            "workspaceId": workspace_id,
            "workerCmd": "true",
            "agentName": "cleanup-worker",
            "permissionMode": "auto",
            "concurrency": 4,
            "autoReleaseSeconds": 0,
            "autoReleasePolicy": policy,
        })
        self.assertEqual(status, 201, payload)
        return payload["run"]

    def start_dispatch(self, run_id, title, agent_cmd,
                       auto_release_seconds=0, keep_open=False):
        status, task = self.request(
            "/orchestration/runs/%s/tasks" % run_id, "POST", {
                "title": title,
                "spec": "resource cleanup scenario",
                "autoReleaseSeconds": auto_release_seconds,
            })
        self.assertEqual(status, 201, task)
        body = {
            "agentCmd": agent_cmd,
            "autoReleaseSeconds": auto_release_seconds,
            "keepOpen": keep_open,
        }
        status, started = self.request(
            "/orchestration/tasks/%s/dispatch" % task["task"]["id"],
            "POST", body)
        self.assertEqual(status, 201, started)
        return started["dispatch"]["id"]

    def wait_dispatch(self, run_id, dispatch_id, predicate=None,
                      timeout=20.0):
        def inspect():
            status, payload = self.request(
                "/orchestration/runs/%s/workers/%s" % (
                    run_id, dispatch_id))
            if status != 200:
                return None
            dispatch = payload["dispatch"]
            if predicate and not predicate(payload):
                return None
            if predicate is None:
                if dispatch["status"] not in (
                        "completed", "failed", "stopped"):
                    return None
                if payload["liveness"]["state"] != "exited":
                    return None
            return payload
        return wait_until(
            inspect, timeout=timeout,
            message="dispatch " + dispatch_id)

    def resources(self, run_id):
        status, payload = self.request(
            "/orchestration/runs/%s/resources" % run_id)
        self.assertEqual(status, 200, payload)
        return payload

    def cleanup(self, run_id, body):
        return self.request(
            "/orchestration/runs/%s/resources/cleanup" % run_id,
            "POST", body)

    def test_resource_ledger_cleanup_guards_and_idempotency(self):
        repo, _remote, workspace = self.make_workspace("guards")
        run = self.create_run(workspace["id"])
        run_id = run["id"]

        clean_id = self.start_dispatch(
            run_id, "Clean merged pushed",
            "printf 'clean\\n' > clean.txt && "
            "git add clean.txt && git commit -m clean")
        clean = self.wait_dispatch(run_id, clean_id)
        self.assertEqual(clean["dispatch"]["status"], "completed", clean)
        clean_branch = self.resources(run_id)
        clean_resource = next(
            item for item in clean_branch["resources"]
            if item["dispatchId"] == clean_id)
        worktree = Path(clean_resource["worktree"]["path"])
        branch = clean_resource["worktree"]["branch"]
        self.assertTrue(worktree.is_dir())
        self.assertFalse(clean_resource["worktree"]["cleanupEligible"])
        self.assertIn(
            "unmerged_changes",
            clean_resource["worktree"]["retainReasons"])
        self.assertTrue(clean_resource["branchResource"]["exists"])
        self.assertTrue(clean_resource["branchResource"]["unpushed"])
        self.assertFalse(clean_resource["branchResource"]["deleteSafe"])
        self.assertIn(
            "unpushed_commits",
            clean_resource["branchResource"]["retainReasons"])

        branch_head = self.git(
            repo, "rev-parse", "refs/heads/" + branch).stdout.strip()
        self.git(repo, "merge", "--ff-only", branch_head)
        self.git(repo, "push", "origin", branch)
        recovered = next(
            item for item in self.resources(run_id)["resources"]
            if item["dispatchId"] == clean_id)
        self.assertTrue(recovered["worktree"]["cleanupEligible"])
        self.assertTrue(recovered["worktree"]["reclaimable"])
        self.assertTrue(recovered["branchResource"]["merged"])
        self.assertTrue(recovered["branchResource"]["pushed"])
        self.assertFalse(recovered["branchResource"]["unpushed"])
        self.assertTrue(recovered["branchResource"]["deleteSafe"])
        self.assertTrue(recovered["branchResource"]["reclaimable"])
        status, payload = self.cleanup(run_id, {
            "confirm": "true",
            "dispatchIds": [clean_id],
            "deleteBranches": True,
        })
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "confirmation_required")
        self.assertTrue(worktree.is_dir())

        status, payload = self.cleanup(run_id, {
            "confirm": True,
            "dispatchIds": [clean_id],
            "deleteBranches": True,
        })
        self.assertEqual(status, 200, payload)
        result = payload["results"][0]
        self.assertTrue(result["runtimeReleased"])
        self.assertTrue(result["worktreeReleased"])
        self.assertTrue(result["branch"]["deleted"])
        self.assertFalse(worktree.exists())
        check_branch = self.git(
            repo, "show-ref", "--verify", "--quiet",
            "refs/heads/" + branch, check=False)
        self.assertNotEqual(check_branch.returncode, 0)

        status, repeated = self.cleanup(run_id, {
            "confirm": True,
            "dispatchIds": [clean_id],
            "deleteBranches": True,
        })
        self.assertEqual(status, 200, repeated)
        repeat_result = repeated["results"][0]
        self.assertTrue(repeat_result["already"])
        self.assertTrue(repeat_result["branch"]["already"])
        self.assertFalse(repeat_result["branch"]["deleted"])

        dirty_id = self.start_dispatch(
            run_id, "Dirty guard", "printf 'keep me\\n' > dirty.txt")
        dirty = self.wait_dispatch(run_id, dirty_id)
        self.assertEqual(dirty["dispatch"]["status"], "completed", dirty)
        dirty_resource = next(
            item for item in self.resources(run_id)["resources"]
            if item["dispatchId"] == dirty_id)
        dirty_tree = Path(dirty_resource["worktree"]["path"])
        status, payload = self.cleanup(run_id, {
            "confirm": True, "dispatchIds": [dirty_id]})
        self.assertEqual(status, 200, payload)
        result = payload["results"][0]
        self.assertTrue(result["runtimeReleased"])
        self.assertFalse(result["worktreeReleased"])
        self.assertTrue(result["retained"])
        self.assertEqual(result["reason"], "uncommitted_changes")
        self.assertTrue((dirty_tree / "dirty.txt").is_file())

        unmerged_id = self.start_dispatch(
            run_id, "Unmerged guard",
            "printf 'unmerged\\n' > unmerged.txt && "
            "git add unmerged.txt && git commit -m unmerged")
        unmerged_run = self.wait_dispatch(run_id, unmerged_id)
        self.assertEqual(
            unmerged_run["dispatch"]["status"], "completed", unmerged_run)
        unmerged_resource = next(
            item for item in self.resources(run_id)["resources"]
            if item["dispatchId"] == unmerged_id)
        unmerged_tree = Path(unmerged_resource["worktree"]["path"])
        unmerged_branch = unmerged_resource["worktree"]["branch"]
        status, payload = self.cleanup(run_id, {
            "confirm": True,
            "dispatchIds": [unmerged_id],
            "deleteBranches": True,
        })
        self.assertEqual(status, 200, payload)
        result = payload["results"][0]
        self.assertFalse(result["worktreeReleased"])
        self.assertTrue(result["retained"])
        self.assertEqual(result["reason"], "unmerged_changes", payload)
        self.assertTrue((unmerged_tree / "unmerged.txt").is_file())
        still_branch = self.git(
            repo, "show-ref", "--verify", "--quiet",
            "refs/heads/" + unmerged_branch, check=False)
        self.assertEqual(still_branch.returncode, 0)

        unpushed_id = self.start_dispatch(
            run_id, "Merged but unpushed guard",
            "printf 'local-only\\n' > local.txt && "
            "git add local.txt && git commit -m local-only")
        unpushed_run = self.wait_dispatch(run_id, unpushed_id)
        self.assertEqual(
            unpushed_run["dispatch"]["status"], "completed", unpushed_run)
        unpushed_resource = next(
            item for item in self.resources(run_id)["resources"]
            if item["dispatchId"] == unpushed_id)
        unpushed_tree = Path(unpushed_resource["worktree"]["path"])
        unpushed_branch = unpushed_resource["worktree"]["branch"]
        unpushed_head = self.git(
            repo, "rev-parse", "refs/heads/" + unpushed_branch).stdout.strip()
        self.git(repo, "merge", "--ff-only", unpushed_head)
        status, payload = self.cleanup(run_id, {
            "confirm": True,
            "dispatchIds": [unpushed_id],
            "deleteBranches": True,
        })
        self.assertEqual(status, 200, payload)
        result = payload["results"][0]
        self.assertTrue(result["worktreeReleased"], payload)
        self.assertTrue(result["branch"]["retained"], payload)
        self.assertEqual(result["branch"]["reason"], "unpushed_commits", payload)
        self.assertFalse(unpushed_tree.exists())
        kept_branch = self.git(
            repo, "show-ref", "--verify", "--quiet",
            "refs/heads/" + unpushed_branch, check=False)
        self.assertEqual(kept_branch.returncode, 0)

        active_id = self.start_dispatch(
            run_id, "Active guard",
            "python3 -c 'import time; time.sleep(10)'")
        wait_until(
            lambda: any(
                item["dispatchId"] == active_id and
                item["liveness"]["state"] == "live"
                for item in self.resources(run_id)["resources"]),
            timeout=10.0, message="active worker")
        active_resource = next(
            item for item in self.resources(run_id)["resources"]
            if item["dispatchId"] == active_id)
        active_tree = Path(active_resource["worktree"]["path"])
        status, payload = self.cleanup(run_id, {
            "confirm": True, "dispatchIds": [active_id]})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "resource_cleanup_blocked")
        self.assertFalse(payload["results"][0]["runtimeReleased"])
        self.assertEqual(
            payload["results"][0]["reason"], "worker_active")
        self.assertTrue(active_tree.is_dir())
        status, stopped = self.request(
            "/orchestration/dispatches/%s/stop" % active_id,
            "POST", {})
        self.assertEqual(status, 200, stopped)
        self.wait_dispatch(run_id, active_id)
        status, payload = self.cleanup(run_id, {
            "confirm": True, "dispatchIds": [active_id]})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["results"][0]["worktreeReleased"])
        self.assertFalse(active_tree.exists())

    def test_auto_release_retain_policy_and_manual_retry(self):
        _repo, _remote, workspace = self.make_workspace("retain")
        run = self.create_run(workspace["id"], policy="retain")
        self.assertEqual(run["autoReleasePolicy"], "retain")
        dispatch_id = self.start_dispatch(
            run["id"], "Retained auto release", "true",
            auto_release_seconds=1)
        released = self.wait_dispatch(
            run["id"], dispatch_id,
            predicate=lambda payload: bool(
                payload["dispatch"].get("releasedAt")),
            timeout=15.0)
        dispatch = released["dispatch"]
        self.assertTrue(dispatch["released"])
        self.assertEqual(
            dispatch["autoReleasePolicy"], "retain")
        self.assertEqual(dispatch["worktreeState"], "retained")
        self.assertEqual(
            dispatch["worktreeRetainReason"], "cleanup_policy_retain")
        self.assertTrue(Path(dispatch["worktree"]).is_dir())
        resource = released["resource"]
        self.assertEqual(resource["state"], "released")
        self.assertFalse(resource["worktree"]["released"])
        self.assertFalse(resource["worktree"]["reclaimable"])
        self.assertEqual(resource["worktree"]["cleanupPolicy"], "retain")
        self.assertTrue(resource["worktree"]["exists"])

        status, payload = self.cleanup(run["id"], {
            "confirm": True, "dispatchIds": [dispatch_id]})
        self.assertEqual(status, 200, payload)
        result = payload["results"][0]
        self.assertTrue(result["worktreeReleased"])
        self.assertFalse(Path(dispatch["worktree"]).exists())
        # Manual cleanup never removes a branch unless explicitly requested.
        branch = self.git(
            _repo, "show-ref", "--verify", "--quiet",
            "refs/heads/" + dispatch["branch"], check=False)
        self.assertEqual(branch.returncode, 0)


if __name__ == "__main__":
    unittest.main()
