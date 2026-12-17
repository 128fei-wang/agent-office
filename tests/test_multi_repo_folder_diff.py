#!/usr/bin/env python3
"""Task Folder unified diff, rollup consistency and safe commit tests."""
from __future__ import annotations

import json
import os
import secrets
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

import multi_repo  # noqa: E402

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


class MultiRepoFolderDiffBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="ao-folder-diff-")
        cls.root = Path(cls.tmp.name).resolve()
        cls.state = cls.root / "state"
        cls.state.mkdir(mode=0o700)
        cls.home = cls.root / "home"
        cls.home.mkdir()
        cls.fixtures = cls.root / "fixtures"
        cls.fixtures.mkdir()
        cls.secret = "sk-folder-diff-secret-sentinel-000000"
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

    def api_ok(self, path, method="GET", body=None, expected=200):
        status, payload = self.request(path, method=method, body=body)
        self.assertEqual(status, expected, payload)
        return payload

    def git(self, repo, *args, check=True, cwd=None):
        result = subprocess.run(
            ["git", "-C", str(cwd or repo)] + list(args),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
            env=self.git_env,
        )
        if check and result.returncode != 0:
            raise AssertionError(
                "git %s failed (%d): %s" % (
                    " ".join(args), result.returncode,
                    (result.stderr or result.stdout).strip()))
        return result

    def make_root(self, label):
        root = self.fixtures / ("%s-%s" % (label, secrets.token_hex(4)))
        root.mkdir(parents=True)
        return root.resolve()

    def make_repo(self, parent, name):
        repo = parent / name
        repo.mkdir(parents=True)
        self.git(repo, "init", "-q")
        self.git(repo, "checkout", "-qb", "main")
        self.git(repo, "config", "user.name", "Folder Diff Test")
        self.git(repo, "config", "user.email", "folder-diff@example.test")
        (repo / "README.md").write_text(name + " base\n", encoding="utf-8")
        self.git(repo, "add", "-A")
        self.git(repo, "commit", "-qm", "base")
        return repo.resolve()

    def create_project_and_folder(self, root, repo_names, branch):
        status, scanned = self.request(
            "/multi-repo/scan", "POST", {"root": str(root)})
        self.assertEqual(status, 200, scanned)
        members = [{"name": name} for name in repo_names]
        if any(path.is_dir() and not (path / ".git").exists()
               for path in root.iterdir()):
            for path in root.iterdir():
                if path.is_dir() and not (path / ".git").exists() and \
                        path.name not in repo_names:
                    members.append({"name": path.name})
        status, created_project = self.request(
            "/multi-repo/projects", "POST", {
                "root": str(root), "members": members,
            })
        self.assertEqual(status, 201, created_project)
        project = created_project["project"]
        status, created_folder = self.request(
            "/multi-repo/projects/%s/task-folders" % project["id"],
            "POST", {"branch": branch})
        self.assertEqual(status, 201, created_folder)
        return project, created_folder["taskFolder"], created_folder["workspace"]

    def wait_code_run(self, run_id, timeout=20.0):
        def ready():
            status, payload = self.request("/code/runs/%s" % run_id)
            if status != 200:
                return None
            run = payload["run"]
            if run.get("runnerRunId") and run.get("status") in (
                    "waiting_approval", "done", "failed", "stopped"):
                return run
            return None
        return wait_until(
            ready, timeout=timeout, message="code run " + run_id)

    def test_folder_diff_rollup_code_run_linkage_and_git_compatibility(self):
        root = self.make_root("diff")
        repo_a = self.make_repo(root, "repo-a")
        repo_b = self.make_repo(root, "repo-b")
        docs = root / "shared-docs"
        docs.mkdir()
        (docs / "guide.md").write_text("shared\n", encoding="utf-8")
        _project, folder, workspace = self.create_project_and_folder(
            root, ["repo-a", "repo-b"], "feature/folder-diff")
        members = {item["name"]: item for item in folder["members"]}

        path_a = Path(members["repo-a"]["path"])
        (path_a / "README.md").write_text(
            "repo-a changed\n"
            "token=%s\n" % self.secret,
            encoding="utf-8",
        )
        (path_a / "new.txt").write_text("new file\n", encoding="utf-8")

        path_b = Path(members["repo-b"]["path"])
        (path_b / "README.md").write_text(
            "repo-b committed\n", encoding="utf-8")
        self.git(path_b, "add", "-A", cwd=path_b)
        self.git(path_b, "commit", "-qm", "worker change", cwd=path_b)

        state_file = self.state / "multi-repos.json"
        state_before = state_file.read_bytes()
        diff = self.api_ok(
            "/multi-repo/task-folders/%s/diff" % folder["id"])
        self.assertTrue(diff["ok"])
        self.assertEqual(diff["taskFolderId"], folder["id"])
        self.assertTrue(diff["diff"])
        self.assertNotIn(self.secret, json.dumps(diff))
        self.assertIn("[redacted]", json.dumps(diff))
        self.assertEqual(state_file.read_bytes(), state_before)

        self.assertEqual(diff["summary"]["total"], 3)
        self.assertEqual(diff["summary"]["git"], 2)
        self.assertEqual(diff["summary"]["dir"], 1)
        self.assertEqual(diff["summary"]["dirty"], 1)
        self.assertEqual(diff["summary"]["commits"], 1)
        self.assertEqual(diff["summary"]["changedFiles"], 3)
        self.assertGreater(diff["summary"]["additions"], 0)

        by_name = {item["name"]: item for item in diff["members"]}
        item_a = by_name["repo-a"]
        self.assertTrue(item_a["dirty"])
        self.assertEqual(item_a["branch"], "feature/folder-diff")
        self.assertIn("README.md", item_a["changedFiles"])
        self.assertIn("new.txt", item_a["changedFiles"])
        self.assertIn("new.txt", item_a["untrackedFiles"])
        self.assertIn("README.md", item_a["diffStat"])
        self.assertFalse(item_a["diffTruncated"])
        self.assertIn("repo-a changed", item_a["diff"])
        self.assertNotIn(self.secret, item_a["diff"])

        item_b = by_name["repo-b"]
        self.assertFalse(item_b["dirty"])
        self.assertEqual(item_b["ahead"], 1)
        self.assertIn("README.md", item_b["changedFiles"])
        self.assertIn("README.md", item_b["diffStat"])
        self.assertEqual(by_name["shared-docs"]["status"], "linked")
        self.assertEqual(by_name["shared-docs"]["diff"], "")

        rollup = self.api_ok(
            "/multi-repo/task-folders/%s/pr-rollup" % folder["id"])["rollup"]
        rollup_by_name = {
            item["name"]: item for item in rollup["members"]}
        self.assertEqual(
            rollup_by_name["repo-a"]["changedFiles"],
            item_a["changedFiles"])
        self.assertEqual(
            rollup_by_name["repo-b"]["changedFiles"],
            item_b["changedFiles"])
        self.assertEqual(
            rollup_by_name["repo-b"]["diffStat"], item_b["diffStat"])
        self.assertEqual(rollup_by_name["repo-b"]["commitCount"], 1)
        self.assertFalse(rollup_by_name["repo-b"]["commitsTruncated"])
        self.assertEqual(
            rollup["summary"]["changedFiles"], diff["summary"]["changedFiles"])

        status, code_run = self.request("/code/runs", "POST", {
            "workspaceId": workspace["id"],
            "prompt": "create a folder run marker",
            "agentCmd": "printf 'from run\\n' > repo-a/run-note.txt",
            "permission": "review",
        })
        self.assertEqual(status, 201, code_run)
        run_id = code_run["run"]["id"]
        self.assertEqual(code_run["run"]["taskFolderId"], folder["id"])
        finished = self.wait_code_run(run_id)
        self.assertNotEqual(finished["status"], "failed", finished)

        status, run_detail = self.request("/code/runs/%s" % run_id)
        self.assertEqual(status, 200, run_detail)
        self.assertEqual(run_detail["run"]["taskFolderId"], folder["id"])
        self.assertEqual(
            run_detail["run"]["taskFolder"]["branch"], "feature/folder-diff")

        status, run_diff = self.request(
            "/code/runs/%s/diff?scope=turn" % run_id)
        self.assertEqual(status, 200, run_diff)
        self.assertEqual(run_diff["taskFolderId"], folder["id"])
        self.assertEqual(run_diff["projectMode"], "folder")
        for key in ("ok", "runId", "scope", "scopeLabel", "diff",
                    "diffStat", "stats", "truncated"):
            self.assertIn(key, run_diff)
        multi_diff = run_diff["multiRepo"]
        run_members = {
            item["name"]: item for item in multi_diff["members"]}
        self.assertIn(
            "run-note.txt", run_members["repo-a"]["untrackedFiles"])

        detail = self.api_ok("/multi-repo/task-folders/%s" % folder["id"])
        self.assertIn(
            run_id, [item["id"] for item in detail.get("runs") or []])

        # Single-repository Git diff responses keep their existing shape.
        git_root = self.make_root("single-git")
        git_repo = self.make_repo(git_root, "solo")
        status, git_workspace = self.request(
            "/code/workspaces", "POST", {"path": str(git_repo)})
        self.assertEqual(status, 201, git_workspace)
        status, git_run = self.request("/code/runs", "POST", {
            "workspaceId": git_workspace["workspace"]["id"],
            "prompt": "single repo diff",
            "agentCmd": "printf 'solo change\\n' > README.md",
            "permission": "review",
        })
        self.assertEqual(status, 201, git_run)
        self.wait_code_run(git_run["run"]["id"])
        status, git_diff = self.request(
            "/code/runs/%s/diff?scope=turn" % git_run["run"]["id"])
        self.assertEqual(status, 200, git_diff)
        self.assertTrue(git_diff["ok"])
        self.assertIn("stats", git_diff)
        self.assertNotIn("multiRepo", git_diff)
        self.assertNotIn("taskFolderId", git_diff)

    def test_large_diff_is_bounded_and_redacted(self):
        root = self.make_root("large-diff")
        repo = self.make_repo(root, "large-repo")
        _project, folder, _workspace = self.create_project_and_folder(
            root, ["large-repo"], "feature/large-diff")
        member = next(
            item for item in folder["members"]
            if item["name"] == "large-repo")
        target = Path(member["path"])
        secret_line = "token=%s\n" % self.secret
        body = secret_line + "".join(
            "line %05d 0123456789abcdef0123456789abcdef\n" % index
            for index in range(2500))
        (target / "README.md").write_text(body, encoding="utf-8")

        diff = self.api_ok(
            "/multi-repo/task-folders/%s/diff" % folder["id"])
        self.assertTrue(diff["diffTruncated"])
        self.assertLessEqual(
            len(diff["diff"].encode("utf-8")),
            multi_repo.MAX_FOLDER_DIFF_BYTES)
        item = next(
            row for row in diff["members"] if row["name"] == "large-repo")
        self.assertTrue(item["diffTruncated"])
        self.assertLessEqual(
            len(item["diff"].encode("utf-8")),
            multi_repo.MAX_FOLDER_REPO_DIFF_BYTES)
        self.assertNotIn(self.secret, json.dumps(diff))
        self.assertIn("[redacted]", item["diff"])

    def test_commit_confirm_gate_partial_failure_and_idempotency(self):
        root = self.make_root("commit-gate")
        repo_a = self.make_repo(root, "repo-a")
        repo_b = self.make_repo(root, "repo-b")
        _project, folder, _workspace = self.create_project_and_folder(
            root, ["repo-a", "repo-b"], "feature/commit-gate")
        members = {item["name"]: item for item in folder["members"]}
        path_a = Path(members["repo-a"]["path"])
        path_b = Path(members["repo-b"]["path"])
        (path_a / "a.txt").write_text("a\n", encoding="utf-8")
        (path_b / "b.txt").write_text("b\n", encoding="utf-8")
        head_a = self.git(repo_a, "rev-parse", "HEAD").stdout.strip()
        head_b = self.git(repo_b, "rev-parse", "HEAD").stdout.strip()
        url = "/multi-repo/task-folders/%s/commit" % folder["id"]

        status, payload = self.request(url, "POST", {})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "confirmation_required")
        status, payload = self.request(
            url, "POST", {"confirm": "true"})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "confirmation_required")
        self.assertEqual(
            self.git(repo_a, "rev-parse", "HEAD").stdout.strip(), head_a)
        self.assertEqual(
            self.git(repo_b, "rev-parse", "HEAD").stdout.strip(), head_b)

        hooks = repo_b / ".git" / "hooks"
        hooks.mkdir(parents=True, exist_ok=True)
        hook = hooks / "pre-commit"
        hook.write_text("#!/bin/sh\nexit 1\n", encoding="utf-8")
        hook.chmod(0o755)
        status, payload = self.request(url, "POST", {
            "confirm": True, "message": "bulk commit"})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "commit_failed")
        results = {item["name"]: item for item in payload["results"]}
        self.assertTrue(results["repo-a"]["committed"])
        self.assertFalse(results["repo-b"]["committed"])
        self.assertTrue(results["repo-b"].get("error"))
        self.assertFalse(payload["inspect"]["clean"])

        hook.unlink()
        status, payload = self.request(url, "POST", {
            "confirm": True, "message": "bulk commit"})
        self.assertEqual(status, 200, payload)
        results = {item["name"]: item for item in payload["results"]}
        self.assertEqual(results["repo-a"].get("skipped"), "clean")
        self.assertTrue(results["repo-b"]["committed"])
        self.assertTrue(payload["inspect"]["clean"])
        heads = {
            name: self.git(
                members[name]["sourcePath"], "rev-parse",
                "refs/heads/feature/commit-gate").stdout.strip()
            for name in ("repo-a", "repo-b")
        }
        status, repeated = self.request(url, "POST", {"confirm": True})
        self.assertEqual(status, 200, repeated)
        self.assertTrue(all(
            item.get("skipped") in ("clean", "non_git")
            for item in repeated["results"]))
        self.assertEqual(
            heads,
            {
                name: self.git(
                    members[name]["sourcePath"], "rev-parse",
                    "refs/heads/feature/commit-gate").stdout.strip()
                for name in ("repo-a", "repo-b")
            })
        self.assertEqual(
            self.git(path_a, "log", "-1", "--format=%s").stdout.strip(),
            "bulk commit")
        self.assertEqual(
            self.git(path_b, "log", "-1", "--format=%s").stdout.strip(),
            "bulk commit")


if __name__ == "__main__":
    unittest.main()
