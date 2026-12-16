#!/usr/bin/env python3
"""多仓项目与 Task Folder 的真实 bridge HTTP 集成测试。"""
from __future__ import annotations

import json
import os
import secrets
import socket
import stat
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


def wait_until(predicate, timeout=20.0, interval=0.1, message="condition"):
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


class MultiRepoBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="ao-multi-repo-")
        cls.root = Path(cls.tmp.name).resolve()
        cls.state = cls.root / "state"
        cls.state.mkdir(mode=0o700)
        cls.home = cls.root / "home"
        cls.home.mkdir()
        cls.fixtures = cls.root / "fixtures"
        cls.fixtures.mkdir()
        cls.secret = "sk-multi-repo-secret-sentinel-000000"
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
        cli_env = dict(cls.git_env)
        cli_env.update({
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(cls.state),
            "BRIDGE_STATE": str(cls.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(providers_path),
            "AGENT_OFFICE_BRIDGE_URL": cls.base,
            "AGENT_OFFICE_SESSION_HOST_DIR": str(cls.state / "session-host"),
            "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART": "1",
            "AO_RUNNER_HEARTBEAT_SEC": "0.2",
            "AO_SESSION_HOST_IDLE_EXIT": "1",
            "OPENAI_API_KEY": cls.secret,
            "ANTHROPIC_AUTH_TOKEN": cls.secret,
        })
        cls.bridge_log = cls.root / "bridge.log"
        with cls.bridge_log.open("ab") as log:
            cls.proc = subprocess.Popen(
                [sys.executable, "-I", str(BRIDGE),
                 "--port", str(cls.port)],
                cwd=str(cls.root),
                env=cli_env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )

        def healthy():
            with OPENER.open(cls.base + "/health", timeout=1.0) as response:
                return response.status == 200

        try:
            wait_until(healthy, timeout=30.0, message="bridge health")
        except Exception:
            if cls.proc.poll() is None:
                cls.proc.kill()
                cls.proc.wait(timeout=5)
            raise

    @classmethod
    def _base_env(cls):
        env = {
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
        return env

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

    # ------------------------------------------------------------- helpers

    @classmethod
    def request(cls, path, method="GET", body=None, headers=None,
                timeout=25, session=True, raw_body=None):
        if raw_body is not None:
            data = raw_body
        else:
            data = None if body is None else json.dumps(body).encode("utf-8")
        request_headers = {
            "Content-Type": "application/json",
            "Origin": "http://127.0.0.1:5173",
        }
        if session is True:
            request_headers["X-Agent-Office-Session"] = cls.session
        elif isinstance(session, str) and session:
            request_headers["X-Agent-Office-Session"] = session
        request_headers.update(headers or {})
        req = urllib.request.Request(
            cls.base + path,
            data=data,
            method=method,
            headers=request_headers,
        )
        try:
            with OPENER.open(req, timeout=timeout) as response:
                raw = response.read().decode("utf-8")
                payload = (
                    json.loads(raw) if raw.startswith(("{", "[")) else raw)
                return response.status, payload, dict(response.headers.items())
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            payload = (
                json.loads(raw) if raw.startswith(("{", "[")) else raw)
            return exc.code, payload, dict(exc.headers.items())

    def api(self, path, method="GET", body=None, **kwargs):
        status, payload, _headers = self.request(
            path, method=method, body=body, **kwargs)
        return status, payload

    def assert_api_error(self, result, status, code):
        actual_status, payload = result
        self.assertEqual(actual_status, status, payload)
        self.assertIsInstance(payload, dict, payload)
        self.assertEqual(payload.get("code"), code, payload)
        self.assertTrue(payload.get("error"), payload)
        return payload

    def git(self, repo, *args, check=True, timeout=30):
        result = subprocess.run(
            ["git", "-C", str(repo)] + list(args),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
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

    def make_dir(self, parent, name, files=None):
        path = parent / name
        path.mkdir(parents=True)
        for filename, content in (files or {"README.md": name + "\n"}).items():
            target = path / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
        return path

    def make_repo(self, parent, name, branch="main", remotes=None,
                  initial_commit=True, configure_user=True):
        repo = parent / name
        repo.mkdir(parents=True)
        self.git(repo, "init", "-q")
        self.git(repo, "checkout", "-qb", branch)
        if configure_user:
            self.git(repo, "config", "user.name", "Multi Repo Test")
            self.git(repo, "config", "user.email", "multi-repo@example.test")
        if remotes is None:
            remotes = ["origin"]
        for remote in remotes:
            self.git(repo, "remote", "add", remote,
                     "https://example.invalid/%s.git" % name)
        if initial_commit:
            (repo / "README.md").write_text(
                name + " base\n", encoding="utf-8")
            self.git(repo, "add", "-A")
            self.git(repo, "commit", "-qm", "base")
        return repo.resolve()

    def create_project(self, root, members, name=None):
        body = {"root": str(root), "members": members}
        if name is not None:
            body["name"] = name
        status, payload = self.api(
            "/multi-repo/projects", "POST", body)
        self.assertEqual(status, 201, payload)
        return payload["project"]

    def create_task_folder(self, project_id, branch, name=None):
        body = {"branch": branch}
        if name is not None:
            body["name"] = name
        status, payload = self.api(
            "/multi-repo/projects/%s/task-folders" % project_id,
            "POST", body)
        self.assertEqual(status, 201, payload)
        return payload

    def worktree_paths(self, repo):
        output = self.git(repo, "worktree", "list", "--porcelain").stdout
        paths = []
        for line in output.splitlines():
            if line.startswith("worktree "):
                paths.append(str(Path(line[len("worktree "):]).resolve()))
        return paths

    def branch_ref_exists(self, repo, branch):
        result = self.git(
            repo, "show-ref", "--verify", "--quiet",
            "refs/heads/" + branch, check=False)
        return result.returncode == 0

    # --------------------------------------------------------------- tests

    def test_01_scan_is_sorted_read_only_and_bounded(self):
        root = self.make_root("scan")
        self.make_repo(root, "zeta", branch="work/zeta", remotes=["origin"])
        self.make_repo(root, "alpha", branch="trunk", remotes=["upstream"])
        detached = self.make_repo(
            root, "detached", branch="temp", remotes=["origin"])
        self.git(detached, "checkout", "--detach", "HEAD")
        docs = self.make_dir(root, "docs")
        (root / ".hidden").mkdir()
        (root / "node_modules").mkdir()
        (root / "__pycache__").mkdir()
        (root / "ordinary.txt").write_text("file\n", encoding="utf-8")
        os.symlink(str(docs), str(root / "linked-docs"))
        state_file = self.state / "multi-repos.json"
        state_before = (
            state_file.read_bytes() if state_file.exists() else None)
        children_before = sorted(path.name for path in root.iterdir())

        status, payload = self.api(
            "/multi-repo/scan", "POST", {"root": str(root)})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["root"], str(root))
        self.assertEqual(
            [item["name"] for item in payload["members"]],
            ["alpha", "detached", "docs", "zeta"])
        by_name = {item["name"]: item for item in payload["members"]}
        self.assertEqual(by_name["alpha"]["kind"], "git")
        self.assertEqual(by_name["alpha"]["baseBranch"], "trunk")
        self.assertEqual(by_name["alpha"]["remote"], "upstream")
        self.assertEqual(by_name["zeta"]["kind"], "git")
        self.assertEqual(by_name["zeta"]["baseBranch"], "work/zeta")
        self.assertEqual(by_name["zeta"]["remote"], "origin")
        self.assertEqual(by_name["detached"]["kind"], "git")
        self.assertEqual(by_name["detached"]["baseBranch"], "")
        self.assertEqual(by_name["detached"]["remote"], "origin")
        self.assertEqual(by_name["docs"]["kind"], "dir")
        self.assertEqual(by_name["docs"]["baseBranch"], "")
        self.assertEqual(by_name["docs"]["remote"], "")
        self.assertNotIn("linked-docs", by_name)
        self.assertEqual(
            sorted(path.name for path in root.iterdir()), children_before)
        state_after = (
            state_file.read_bytes() if state_file.exists() else None)
        self.assertEqual(state_after, state_before)

        empty = self.make_root("empty")
        status, payload = self.api(
            "/multi-repo/scan", "POST", {"root": str(empty)})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["members"], [])

        many = self.make_root("many")
        for index in range(103):
            (many / ("m%03d" % index)).mkdir()
        status, payload = self.api(
            "/multi-repo/scan", "POST", {"root": str(many)})
        self.assertEqual(status, 200, payload)
        self.assertEqual(len(payload["members"]), 100)
        self.assertEqual(payload["members"][0]["name"], "m000")
        self.assertEqual(payload["members"][-1]["name"], "m099")

        ordinary = root / "ordinary.txt"
        self.assert_api_error(
            self.api("/multi-repo/scan", "POST", {"root": str(ordinary)}),
            400, "root_not_directory")
        self.assert_api_error(
            self.api(
                "/multi-repo/scan", "POST",
                {"root": str(root / "missing-root")}),
            404, "bad_path")
        self.assert_api_error(
            self.api("/multi-repo/scan", "POST", {"root": "relative/path"}),
            400, "bad_path")

    def test_02_project_create_list_detail_delete_and_validation(self):
        root = self.make_root("projects")
        repo_a = self.make_repo(
            root, "repo-a", branch="main", remotes=["origin", "upstream"])
        repo_b = self.make_repo(
            root, "repo-b", branch="work", remotes=["upstream"])
        shared = self.make_dir(root, "shared")

        project = self.create_project(root, [
            {"name": "repo-a", "kind": "git"},
            {"name": "shared", "baseBranch": "ignored", "remote": "bad/remote"},
            {"name": "repo-b"},
        ])
        self.assertRegex(project["id"], r"^mp-[0-9a-f]{32}$")
        self.assertEqual(project["name"], root.name)
        self.assertEqual(project["root"], str(root))
        self.assertEqual(project["activeTaskFolderCount"], 0)
        by_name = {item["name"]: item for item in project["members"]}
        self.assertEqual(by_name["repo-a"]["baseBranch"], "main")
        self.assertEqual(by_name["repo-a"]["remote"], "origin")
        self.assertEqual(by_name["repo-b"]["baseBranch"], "work")
        self.assertEqual(by_name["repo-b"]["remote"], "upstream")
        self.assertEqual(by_name["shared"]["kind"], "dir")
        self.assertEqual(by_name["shared"]["baseBranch"], "")
        self.assertEqual(by_name["shared"]["remote"], "")

        custom = self.create_project(root, [{
            "name": "repo-a",
            "kind": "git",
            "baseBranch": "main",
            "remote": "upstream",
        }], name="  Custom Project  ")
        self.assertEqual(custom["name"], "Custom Project")
        self.assertEqual(custom["members"][0]["remote"], "upstream")

        status, listing = self.api("/multi-repo/projects")
        self.assertEqual(status, 200, listing)
        ids = {row["id"] for row in listing["projects"]}
        self.assertIn(project["id"], ids)
        self.assertIn(custom["id"], ids)

        status, detail = self.api(
            "/multi-repo/projects/%s" % project["id"])
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail["project"]["id"], project["id"])

        self.assert_api_error(
            self.api("/multi-repo/projects", "POST", {
                "root": str(root), "members": []}),
            400, "members_required")
        self.assert_api_error(
            self.api("/multi-repo/projects", "POST", {
                "root": str(root), "members": {"name": "repo-a"}}),
            400, "members_required")
        for bad_name in ("../repo-a", "a/b", ".", "..", "bad name",
                         "x" * 81):
            self.assert_api_error(
                self.api("/multi-repo/projects", "POST", {
                    "root": str(root),
                    "members": [{"name": bad_name}],
                }),
                400, "bad_member_name")
        self.assert_api_error(
            self.api("/multi-repo/projects", "POST", {
                "root": str(root),
                "members": [{"name": "repo-a"}, {"name": "repo-a"}],
            }),
            400, "duplicate_member")
        self.assert_api_error(
            self.api("/multi-repo/projects", "POST", {
                "root": str(root),
                "members": [{"name": "nested/repo-a"}],
            }),
            400, "bad_member_name")
        self.assert_api_error(
            self.api("/multi-repo/projects", "POST", {
                "root": str(root),
                "members": [{"name": "not-present"}],
            }),
            400, "member_not_found")
        self.assert_api_error(
            self.api("/multi-repo/projects", "POST", {
                "root": str(root),
                "members": [{"name": "shared", "kind": "git"}],
            }),
            409, "member_kind_mismatch")
        self.assert_api_error(
            self.api("/multi-repo/projects", "POST", {
                "root": str(root),
                "members": [{"name": "repo-a", "remote": "bad/remote"}],
            }),
            400, "bad_remote")
        self.assert_api_error(
            self.api("/multi-repo/projects", "POST", {
                "root": str(root),
                "members": [{
                    "name": "repo-a",
                    "baseBranch": "missing-branch",
                }],
            }),
            409, "base_branch_missing")

        unborn_root = self.make_root("unborn")
        self.make_repo(
            unborn_root, "empty-repo", initial_commit=False)
        self.assert_api_error(
            self.api("/multi-repo/projects", "POST", {
                "root": str(unborn_root),
                "members": [{"name": "empty-repo"}],
            }),
            409, "repo_unborn")

        detached_root = self.make_root("detached")
        detached_repo = self.make_repo(
            detached_root, "detached-repo", branch="main")
        self.git(detached_repo, "checkout", "--detach", "HEAD")
        detached_project = self.create_project(
            detached_root, [{"name": "detached-repo"}])
        self.assertEqual(
            detached_project["members"][0]["baseBranch"], "HEAD")
        detached_folder = self.create_task_folder(
            detached_project["id"], "detached/task")["taskFolder"]
        self.assertEqual(
            detached_folder["members"][0]["baseBranch"], "HEAD")

        status, deleted = self.api(
            "/multi-repo/projects/%s" % custom["id"], "DELETE")
        self.assertEqual(status, 200, deleted)
        self.assertTrue(deleted["ok"])
        self.assert_api_error(
            self.api("/multi-repo/projects/%s" % custom["id"]),
            404, "not_found")
        self.assertTrue(repo_a.is_dir())
        self.assertTrue(repo_b.is_dir())
        self.assertTrue(shared.is_dir())

    def test_03_task_folder_create_workspace_links_and_prechecks(self):
        root = self.make_root("task-folders")
        repo_one = self.make_repo(root, "repo-one", branch="main")
        repo_two = self.make_repo(root, "repo-two", branch="main")
        repo_three = self.make_repo(root, "repo-three", branch="main")
        shared = self.make_dir(root, "shared")
        project = self.create_project(root, [
            {"name": "repo-one"},
            {"name": "repo-two"},
            {"name": "shared"},
            {"name": "repo-three"},
        ])
        branch = "feature/task-one"
        created = self.create_task_folder(project["id"], branch)
        folder = created["taskFolder"]
        workspace = created["workspace"]
        self.assertRegex(folder["id"], r"^tf-[0-9a-f]{32}$")
        self.assertEqual(folder["status"], "active")
        self.assertEqual(folder["projectId"], project["id"])
        self.assertEqual(folder["branch"], branch)
        self.assertEqual(workspace["id"], folder["workspaceId"])
        self.assertEqual(workspace["projectMode"], "folder")
        self.assertFalse(workspace["worktreeRequired"])
        self.assertEqual(
            workspace["name"], project["name"] + " · " + branch)
        self.assertEqual(workspace["path"], folder["path"])
        tf_root = Path(folder["path"])
        self.assertTrue(tf_root.is_dir())
        self.assertEqual(stat.S_IMODE(tf_root.stat().st_mode), 0o700)

        for member, repo in (("repo-one", repo_one),
                             ("repo-two", repo_two),
                             ("repo-three", repo_three)):
            record = next(
                item for item in folder["members"]
                if item["name"] == member)
            member_path = Path(record["path"])
            self.assertEqual(member_path.parent, tf_root)
            self.assertTrue(member_path.is_dir())
            self.assertTrue((member_path / ".git").is_file())
            self.assertEqual(
                self.git(member_path, "symbolic-ref", "--short", "HEAD")
                .stdout.strip(),
                branch)
            self.assertIn(
                str(member_path.resolve()), self.worktree_paths(repo))
            self.assertTrue(self.branch_ref_exists(repo, branch))
            self.assertEqual(record["branch"], branch)
            self.assertEqual(
                record["baseCommit"],
                self.git(repo, "rev-parse", "main^{commit}").stdout.strip())

        dir_record = next(
            item for item in folder["members"] if item["name"] == "shared")
        link_path = Path(dir_record["path"])
        self.assertTrue(link_path.is_symlink())
        self.assertEqual(link_path.resolve(), shared.resolve())
        self.assertEqual(dir_record["sourcePath"], str(shared))

        status, workspaces = self.api("/code/workspaces")
        self.assertEqual(status, 200, workspaces)
        listed = next(
            row for row in workspaces["workspaces"]
            if row["id"] == workspace["id"])
        self.assertEqual(listed["projectMode"], "folder")
        self.assertEqual(listed["path"], folder["path"])

        status, listed_tf = self.api(
            "/multi-repo/projects/%s/task-folders" % project["id"])
        self.assertEqual(status, 200, listed_tf)
        self.assertEqual(listed_tf["taskFolders"][0]["id"], folder["id"])

        status, detail = self.api(
            "/multi-repo/task-folders/%s" % folder["id"])
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail["taskFolder"]["id"], folder["id"])
        self.assertIn("inspect", detail)

        self.assert_api_error(
            self.api(
                "/multi-repo/projects/%s" % project["id"], "DELETE"),
            409, "project_has_active_task_folders")
        self.assert_api_error(
            self.api(
                "/multi-repo/projects/%s/task-folders" % project["id"],
                "POST", {"branch": branch}),
            409, "task_folder_exists")

        # 分支已存在但未检出 -> branch_exists
        exists_root = self.make_root("branch-exists")
        exists_repo = self.make_repo(exists_root, "repo", branch="main")
        self.git(exists_repo, "branch", "seeded")
        exists_project = self.create_project(
            exists_root, [{"name": "repo"}])
        payload = self.assert_api_error(
            self.api(
                "/multi-repo/projects/%s/task-folders" %
                exists_project["id"],
                "POST", {"branch": "seeded"}),
            409, "branch_exists")
        self.assertEqual(payload["details"]["member"], "repo")

        # 分支已被其他 worktree 检出 -> branch_in_use
        busy_root = self.make_root("branch-busy")
        busy_repo = self.make_repo(busy_root, "repo", branch="busy")
        busy_project = self.create_project(
            busy_root, [{"name": "repo", "baseBranch": "busy"}])
        payload = self.assert_api_error(
            self.api(
                "/multi-repo/projects/%s/task-folders" %
                busy_project["id"],
                "POST", {"branch": "busy"}),
            409, "branch_in_use")
        self.assertEqual(payload["details"]["member"], "repo")

        # 项目记录后基础分支消失 -> base_branch_missing
        missing_root = self.make_root("base-missing")
        missing_repo = self.make_repo(
            missing_root, "repo", branch="main")
        self.git(missing_repo, "checkout", "-qb", "oldbase")
        missing_project = self.create_project(
            missing_root, [{"name": "repo"}])
        self.git(missing_repo, "checkout", "-q", "main")
        self.git(missing_repo, "branch", "-D", "oldbase")
        self.assert_api_error(
            self.api(
                "/multi-repo/projects/%s/task-folders" %
                missing_project["id"],
                "POST", {"branch": "new/task"}),
            409, "base_branch_missing")
        status, missing_list = self.api(
            "/multi-repo/projects/%s/task-folders" %
            missing_project["id"])
        self.assertEqual(status, 200, missing_list)
        self.assertEqual(missing_list["taskFolders"], [])

        # 第二个成员失败时回滚第一个成员的 worktree、分支与根目录。
        rollback_root = self.make_root("rollback")
        first_repo = self.make_repo(
            rollback_root, "first-repo", branch="main")
        second_repo = self.make_repo(
            rollback_root, "second-repo", branch="main")
        self.git(first_repo, "checkout", "-qb", "tempbase")
        self.git(second_repo, "checkout", "-qb", "tempbase")
        self.make_dir(rollback_root, "docs")
        rollback_project = self.create_project(rollback_root, [
            {"name": "first-repo", "baseBranch": "tempbase"},
            {"name": "second-repo", "baseBranch": "tempbase"},
            {"name": "docs"},
        ])
        self.git(second_repo, "checkout", "-q", "main")
        self.git(second_repo, "branch", "-D", "tempbase")
        payload = self.assert_api_error(
            self.api(
                "/multi-repo/projects/%s/task-folders" %
                rollback_project["id"],
                "POST", {"branch": "rollback/task"}),
            409, "base_branch_missing")
        self.assertNotIn("rollbackErrors", payload.get("details") or {})
        self.assertFalse(
            self.branch_ref_exists(first_repo, "rollback/task"))
        for path in self.worktree_paths(first_repo):
            self.assertFalse(
                path.startswith(
                    str(self.state / "multi" / rollback_project["id"])))
        expected_root = (
            self.state / "multi" / rollback_project["id"])
        if expected_root.exists():
            self.assertEqual(list(expected_root.iterdir()), [])
        status, rollback_list = self.api(
            "/multi-repo/projects/%s/task-folders" %
            rollback_project["id"])
        self.assertEqual(status, 200, rollback_list)
        self.assertEqual(rollback_list["taskFolders"], [])

        # 非 Git 成员在创建前变成指向 root 外的符号链接 -> 拒绝。
        escape_root = self.make_root("escape")
        self.make_repo(escape_root, "repo", branch="main")
        changed = self.make_dir(escape_root, "shared")
        outside = self.make_dir(self.fixtures, "outside")
        escape_project = self.create_project(escape_root, [
            {"name": "repo"}, {"name": "shared"}])
        changed.rename(escape_root / "shared-original")
        os.symlink(str(outside), str(changed))
        self.assert_api_error(
            self.api(
                "/multi-repo/projects/%s/task-folders" %
                escape_project["id"],
                "POST", {"branch": "escape/task"}),
            400, "member_symlink_outside_root")

        # 非法分支与 ID 注入。
        for bad_branch in (
                "", "-x", "a..b", "a@{b", "a//b", ".lead", "trail.",
                "/leading", "trailing/", "a b", "x" * 121):
            self.assert_api_error(
                self.api(
                    "/multi-repo/projects/%s/task-folders" %
                    project["id"],
                    "POST", {"branch": bad_branch}),
                400, "bad_branch")
        self.assert_api_error(
            self.api(
                "/multi-repo/projects/%s/task-folders" % project["id"],
                "POST", {"branch": "feature/valid-name", "name": 123}),
            400, "bad_name")
        self.assert_api_error(
            self.api("/multi-repo/projects/mp-not-a-valid-id"),
            400, "bad_id")
        self.assert_api_error(
            self.api("/multi-repo/projects/..%2Fescape"),
            400, "bad_id")
        self.assert_api_error(
            self.api(
                "/multi-repo/projects/mp-not-a-valid-id/task-folders",
                "POST", {"branch": "feature/valid"}),
            400, "bad_id")

    def test_04_inspect_clean_dirty_ahead_and_missing(self):
        root = self.make_root("inspect")
        repo_a = self.make_repo(root, "repo-a", branch="main")
        repo_b = self.make_repo(root, "repo-b", branch="main")
        self.make_dir(root, "shared")
        project = self.create_project(root, [
            {"name": "repo-a"}, {"name": "repo-b"}, {"name": "shared"}])
        created = self.create_task_folder(
            project["id"], "inspect/clean")
        folder = created["taskFolder"]
        path_by_name = {
            item["name"]: Path(item["path"]) for item in folder["members"]}

        status, detail = self.api(
            "/multi-repo/task-folders/%s" % folder["id"])
        self.assertEqual(status, 200, detail)
        inspect = detail["inspect"]
        self.assertTrue(inspect["clean"])
        self.assertEqual(inspect["taskFolderId"], folder["id"])
        for item in inspect["members"]:
            self.assertTrue(item["exists"], item)
            if item["kind"] == "git":
                self.assertEqual(item["status"], "worktree")
                self.assertFalse(item["dirty"])
                self.assertEqual(item["dirtyFiles"], [])
                self.assertEqual(item["ahead"], 0)
                self.assertEqual(item["diffStat"], "")
                self.assertTrue(item["head"])
            else:
                self.assertEqual(item["status"], "linked")

        worktree_a = path_by_name["repo-a"]
        (worktree_a / "README.md").write_text(
            "changed\n", encoding="utf-8")
        (worktree_a / "new.txt").write_text("new\n", encoding="utf-8")
        status, detail = self.api(
            "/multi-repo/task-folders/%s" % folder["id"])
        self.assertEqual(status, 200, detail)
        inspect = detail["inspect"]
        self.assertFalse(inspect["clean"])
        by_name = {item["name"]: item for item in inspect["members"]}
        self.assertTrue(by_name["repo-a"]["dirty"])
        self.assertIn("README.md", by_name["repo-a"]["dirtyFiles"])
        self.assertIn("new.txt", by_name["repo-a"]["dirtyFiles"])
        self.assertIn("README.md", by_name["repo-a"]["diffStat"])
        self.assertFalse(by_name["repo-b"]["dirty"])

        old_head = by_name["repo-a"]["head"]
        self.git(worktree_a, "add", "-A")
        self.git(worktree_a, "commit", "-qm", "inspect ahead commit")
        status, detail = self.api(
            "/multi-repo/task-folders/%s" % folder["id"])
        self.assertEqual(status, 200, detail)
        inspect = detail["inspect"]
        by_name = {item["name"]: item for item in inspect["members"]}
        self.assertTrue(inspect["clean"])
        self.assertEqual(by_name["repo-a"]["ahead"], 1)
        self.assertNotEqual(by_name["repo-a"]["head"], old_head)
        self.assertIn("README.md", by_name["repo-a"]["diffStat"])
        self.assertEqual(by_name["repo-b"]["ahead"], 0)

        worktree_b = path_by_name["repo-b"]
        missing_marker = worktree_b.with_name(worktree_b.name + "-gone")
        worktree_b.rename(missing_marker)
        link_path = path_by_name["shared"]
        link_marker = link_path.with_name(link_path.name + "-gone")
        os.rename(link_path, link_marker)
        status, detail = self.api(
            "/multi-repo/task-folders/%s" % folder["id"])
        self.assertEqual(status, 200, detail)
        inspect = detail["inspect"]
        self.assertFalse(inspect["clean"])
        by_name = {item["name"]: item for item in inspect["members"]}
        self.assertEqual(by_name["repo-b"]["status"], "missing")
        self.assertFalse(by_name["repo-b"]["exists"])
        self.assertEqual(by_name["shared"]["status"], "missing")
        self.assertFalse(by_name["shared"]["exists"])

        # 读操作不应改写 taskFolder 状态。
        self.assertEqual(
            detail["taskFolder"]["status"], "active")
        self.assertTrue(repo_a.is_dir())
        self.assertTrue(repo_b.is_dir())

    def test_05_commit_confirm_identity_hooks_partial_and_success(self):
        root = self.make_root("commit")
        repo_a = self.make_repo(root, "repo-a", branch="main")
        repo_b = self.make_repo(root, "repo-b", branch="main")
        repo_c = self.make_repo(root, "repo-c", branch="main")
        self.make_dir(root, "shared")
        project = self.create_project(root, [
            {"name": "repo-a"}, {"name": "repo-b"},
            {"name": "repo-c"}, {"name": "shared"}])
        folder = self.create_task_folder(
            project["id"], "commit/task")["taskFolder"]
        path_by_name = {
            item["name"]: Path(item["path"]) for item in folder["members"]}
        commit_url = "/multi-repo/task-folders/%s/commit" % folder["id"]

        self.assert_api_error(
            self.api(commit_url, "POST", {}),
            409, "confirmation_required")
        self.assert_api_error(
            self.api(commit_url, "POST", {"confirm": "true"}),
            409, "confirmation_required")
        for bad_message in ("   ", "x" * 501, 123, None):
            body = {"confirm": True}
            if bad_message is not None:
                body["message"] = bad_message
            else:
                body["message"] = ""
            self.assert_api_error(
                self.api(commit_url, "POST", body),
                400, "bad_message")

        (path_by_name["repo-a"] / "a.txt").write_text("a\n", encoding="utf-8")
        (path_by_name["repo-b"] / "b.txt").write_text("b\n", encoding="utf-8")
        head_a = self.git(repo_a, "rev-parse", "HEAD").stdout.strip()
        head_b = self.git(repo_b, "rev-parse", "HEAD").stdout.strip()
        head_c = self.git(repo_c, "rev-parse", "HEAD").stdout.strip()

        self.git(path_by_name["repo-a"], "config", "--unset", "user.name")
        self.git(path_by_name["repo-a"], "config", "--unset", "user.email")
        self.git(path_by_name["repo-a"], "config",
                 "user.useConfigOnly", "true")
        payload = self.assert_api_error(
            self.api(commit_url, "POST", {
                "confirm": True, "message": "ship task"}),
            409, "git_identity_missing")
        self.assertIn("repo-a", payload["details"]["members"])
        self.assertEqual(
            self.git(repo_a, "rev-parse", "HEAD").stdout.strip(), head_a)
        self.assertEqual(
            self.git(repo_b, "rev-parse", "HEAD").stdout.strip(), head_b)

        self.git(path_by_name["repo-a"], "config",
                 "user.name", "Multi Repo Test")
        self.git(path_by_name["repo-a"], "config",
                 "user.email", "multi-repo@example.test")
        self.git(path_by_name["repo-a"], "config",
                 "--unset", "user.useConfigOnly")

        hooks_dir = repo_b / ".git" / "hooks"
        hooks_dir.mkdir(parents=True, exist_ok=True)
        hook = hooks_dir / "pre-commit"
        hook.write_text(
            "#!/bin/sh\n"
            "echo 'token=%s' >&2\n"
            "exit 1\n" % self.secret,
            encoding="utf-8",
        )
        hook.chmod(0o755)
        payload = self.assert_api_error(
            self.api(commit_url, "POST", {
                "confirm": True, "message": "ship task"}),
            409, "commit_failed")
        self.assertNotIn(self.secret, json.dumps(payload))
        results = {item["name"]: item for item in payload["results"]}
        self.assertTrue(results["repo-a"]["committed"])
        self.assertRegex(results["repo-a"]["sha"], r"^[0-9a-f]{40}$")
        self.assertFalse(results["repo-b"]["committed"])
        self.assertTrue(results["repo-b"].get("error"))
        self.assertEqual(results["repo-c"].get("skipped"), "clean")
        self.assertEqual(results["shared"].get("skipped"), "non_git")
        self.assertEqual(payload["taskFolder"]["status"], "active")
        self.assertNotIn("lastCommitAt", payload["taskFolder"])
        self.assertEqual(
            self.git(
                path_by_name["repo-a"], "log", "-1", "--format=%s"
            ).stdout.strip(),
            "ship task")
        self.assertEqual(
            self.git(repo_b, "rev-parse", "HEAD").stdout.strip(), head_b)
        self.assertFalse(payload["inspect"]["clean"])

        hook.unlink()
        status, payload = self.api(commit_url, "POST", {
            "confirm": True, "message": "  ship rest  "})
        self.assertEqual(status, 200, payload)
        results = {item["name"]: item for item in payload["results"]}
        self.assertTrue(results["repo-a"].get("skipped") == "clean")
        self.assertTrue(results["repo-b"]["committed"])
        self.assertRegex(results["repo-b"]["sha"], r"^[0-9a-f]{40}$")
        self.assertEqual(results["repo-c"].get("skipped"), "clean")
        self.assertEqual(results["shared"].get("skipped"), "non_git")
        self.assertEqual(payload["taskFolder"]["lastCommitMessage"],
                         "ship rest")
        self.assertTrue(payload["taskFolder"].get("lastCommitAt"))
        self.assertTrue(payload["inspect"]["clean"])
        inspect_by_name = {
            item["name"]: item for item in payload["inspect"]["members"]}
        self.assertEqual(inspect_by_name["repo-a"]["ahead"], 1)
        self.assertEqual(inspect_by_name["repo-b"]["ahead"], 1)
        self.assertEqual(inspect_by_name["repo-c"]["ahead"], 0)

        heads_before_repeat = {
            name: self.git(path_by_name[name], "rev-parse", "HEAD")
            .stdout.strip()
            for name in ("repo-a", "repo-b", "repo-c")
        }
        status, payload = self.api(commit_url, "POST", {"confirm": True})
        self.assertEqual(status, 200, payload)
        self.assertTrue(all(
            item.get("skipped") in ("clean", "non_git")
            for item in payload["results"]))
        for name, expected in heads_before_repeat.items():
            self.assertEqual(
                self.git(path_by_name[name], "rev-parse", "HEAD")
                .stdout.strip(),
                expected)
        self.assertEqual(payload["taskFolder"]["lastCommitMessage"],
                         "ship rest")

    def test_06_release_guards_force_retention_and_idempotency(self):
        root = self.make_root("release")
        repo_a = self.make_repo(root, "repo-a", branch="main")
        repo_b = self.make_repo(root, "repo-b", branch="main")
        shared = self.make_dir(root, "shared", {"keep.txt": "keep\n"})
        project = self.create_project(root, [
            {"name": "repo-a"}, {"name": "repo-b"}, {"name": "shared"}])
        folder = self.create_task_folder(
            project["id"], "release/one")["taskFolder"]
        path_by_name = {
            item["name"]: Path(item["path"]) for item in folder["members"]}
        release_url = "/multi-repo/task-folders/%s/release" % folder["id"]

        self.assert_api_error(
            self.api(release_url, "POST", {}),
            409, "confirmation_required")
        self.assert_api_error(
            self.api(release_url, "POST", {
                "confirm": True, "force": "yes"}),
            400, "bad_force")

        (path_by_name["repo-a"] / "dirty.txt").write_text(
            "dirty\n", encoding="utf-8")
        payload = self.assert_api_error(
            self.api(release_url, "POST", {
                "confirm": True, "force": True}),
            409, "worktree_dirty")
        self.assertIn("repo-a", payload["details"]["members"])
        self.assertTrue((path_by_name["repo-a"] / "dirty.txt").exists())
        self.assertTrue((path_by_name["repo-a"] / ".git").exists())
        self.assertTrue(path_by_name["shared"].is_symlink())
        status, detail = self.api(
            "/multi-repo/task-folders/%s" % folder["id"])
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail["taskFolder"]["status"], "active")

        self.git(path_by_name["repo-a"], "add", "-A")
        self.git(path_by_name["repo-a"], "commit", "-qm", "task commit")
        task_sha = self.git(
            path_by_name["repo-a"], "rev-parse", "HEAD").stdout.strip()
        payload = self.assert_api_error(
            self.api(release_url, "POST", {"confirm": True}),
            409, "unmerged_commits")
        self.assertIn("repo-a", payload["details"]["members"])
        self.assertTrue((path_by_name["repo-a"] / ".git").exists())

        root_note = Path(folder["path"]) / "user-note.txt"
        root_note.write_text("keep me\n", encoding="utf-8")
        status, payload = self.api(release_url, "POST", {
            "confirm": True, "force": True})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["released"])
        self.assertTrue(payload["residual"])
        self.assertEqual(payload["taskFolder"]["status"], "released")
        released_at = payload["taskFolder"]["releasedAt"]
        self.assertTrue(released_at)
        self.assertTrue(root_note.exists())
        self.assertTrue(Path(folder["path"]).is_dir())
        self.assertFalse(path_by_name["repo-a"].exists())
        self.assertFalse(path_by_name["repo-b"].exists())
        self.assertNotIn(
            str(path_by_name["repo-a"].resolve()),
            self.worktree_paths(repo_a))
        self.assertNotIn(
            str(path_by_name["repo-b"].resolve()),
            self.worktree_paths(repo_b))
        self.assertTrue(self.branch_ref_exists(repo_a, "release/one"))
        self.assertEqual(
            self.git(repo_a, "rev-parse", "refs/heads/release/one")
            .stdout.strip(),
            task_sha)
        self.assertTrue(self.branch_ref_exists(repo_b, "release/one"))
        self.assertFalse(path_by_name["shared"].exists())
        self.assertTrue((shared / "keep.txt").exists())

        status, idempotent = self.api(release_url, "POST", {
            "confirm": True, "force": False})
        self.assertEqual(status, 200, idempotent)
        self.assertTrue(idempotent["released"])
        self.assertTrue(idempotent["residual"])
        self.assertEqual(
            idempotent["taskFolder"]["releasedAt"], released_at)
        self.assertTrue(root_note.exists())

        status, history = self.api(
            "/multi-repo/projects/%s/task-folders" % project["id"])
        self.assertEqual(status, 200, history)
        released_row = next(
            row for row in history["taskFolders"]
            if row["id"] == folder["id"])
        self.assertEqual(released_row["status"], "released")

        self.assert_api_error(
            self.api(
                "/multi-repo/task-folders/%s/commit" % folder["id"],
                "POST", {"confirm": True}),
            409, "task_folder_released")

        status, deleted = self.api(
            "/multi-repo/projects/%s" % project["id"], "DELETE")
        self.assertEqual(status, 200, deleted)
        self.assertTrue(repo_a.is_dir())

    def test_07_release_clean_midway_failure_and_retry(self):
        clean_root = self.make_root("release-clean")
        self.make_repo(clean_root, "repo", branch="main")
        shared = self.make_dir(clean_root, "shared")
        clean_project = self.create_project(
            clean_root, [{"name": "repo"}, {"name": "shared"}])
        clean_folder = self.create_task_folder(
            clean_project["id"], "release/clean")["taskFolder"]
        clean_root_path = Path(clean_folder["path"])
        clean_repo_member = next(
            item for item in clean_folder["members"]
            if item["name"] == "repo")
        clean_link = next(
            item for item in clean_folder["members"]
            if item["name"] == "shared")
        status, payload = self.api(
            "/multi-repo/task-folders/%s/release" % clean_folder["id"],
            "POST", {"confirm": True})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["released"])
        self.assertFalse(payload["residual"])
        self.assertTrue(clean_root_path.is_dir())
        self.assertEqual(list(clean_root_path.iterdir()), [])
        self.assertFalse(Path(clean_repo_member["path"]).exists())
        self.assertFalse(Path(clean_link["path"]).exists())
        self.assertTrue(shared.is_dir())
        self.assertTrue(
            self.branch_ref_exists(Path(clean_repo_member["sourcePath"]),
                                   "release/clean"))

        locked_root = self.make_root("release-locked")
        repo_one = self.make_repo(locked_root, "repo-one", branch="main")
        repo_two = self.make_repo(locked_root, "repo-two", branch="main")
        self.make_dir(locked_root, "shared")
        project = self.create_project(locked_root, [
            {"name": "repo-one"}, {"name": "repo-two"}, {"name": "shared"}])
        folder = self.create_task_folder(
            project["id"], "release/locked")["taskFolder"]
        path_by_name = {
            item["name"]: Path(item["path"]) for item in folder["members"]}
        self.git(repo_two, "worktree", "lock",
                 str(path_by_name["repo-two"]))
        release_url = "/multi-repo/task-folders/%s/release" % folder["id"]
        payload = self.assert_api_error(
            self.api(release_url, "POST", {"confirm": True}),
            502, "release_failed")
        self.assertFalse(payload["released"])
        self.assertIn("repo-one", payload.get("removed") or [])
        self.assertIn("repo-two", payload.get("remaining") or [])
        self.assertFalse(path_by_name["repo-one"].exists())
        self.assertTrue(path_by_name["repo-two"].exists())
        self.assertTrue(path_by_name["shared"].is_symlink())
        self.assertEqual(payload["taskFolder"]["status"], "active")
        self.assertTrue(self.branch_ref_exists(repo_one, "release/locked"))
        self.assertTrue(self.branch_ref_exists(repo_two, "release/locked"))

        self.git(repo_two, "worktree", "unlock",
                 str(path_by_name["repo-two"]))
        status, payload = self.api(release_url, "POST", {"confirm": True})
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload["released"])
        self.assertFalse(payload["residual"])
        self.assertFalse(path_by_name["repo-two"].exists())
        self.assertFalse(path_by_name["shared"].exists())
        self.assertEqual(payload["taskFolder"]["status"], "released")

    def test_08_auth_unknown_routes_and_state_file_security(self):
        self.assert_api_error(
            self.api("/multi-repo/projects", session=False),
            401, "unauthorized")
        self.assert_api_error(
            self.api(
                "/multi-repo/projects", session=secrets.token_hex(32)),
            401, "unauthorized")
        self.assert_api_error(
            self.api(
                "/multi-repo/scan", "POST", {"root": str(self.root)},
                session=False),
            401, "unauthorized")

        status, payload, headers = self.request(
            "/multi-repo/scan", "POST", {"root": str(self.root)},
            raw_body=b"{not-json")
        self.assertEqual(status, 400, payload)
        self.assertEqual(payload.get("code"), "bad_request")
        self.assertEqual(
            headers.get("Access-Control-Allow-Origin"),
            "http://127.0.0.1:5173")
        self.assert_api_error(
            self.api("/multi-repo/scan", "POST", raw_body=b"[]"),
            400, "bad_request")

        missing_project = "mp-" + "0" * 32
        missing_folder = "tf-" + "0" * 32
        self.assert_api_error(
            self.api("/multi-repo/projects/%s" % missing_project),
            404, "not_found")
        self.assert_api_error(
            self.api("/multi-repo/task-folders/%s" % missing_folder),
            404, "not_found")
        self.assert_api_error(
            self.api("/multi-repo/unknown"),
            404, "not_found")
        self.assert_api_error(
            self.api(
                "/multi-repo/projects/%s" % "mp-invalid", "DELETE"),
            400, "bad_id")
        self.assert_api_error(
            self.api(
                "/multi-repo/task-folders/-x/release", "POST",
                {"confirm": True}),
            400, "bad_id")
        self.assert_api_error(
            self.api(
                "/multi-repo/task-folders/tf-invalid/commit", "POST",
                {"confirm": True}),
            400, "bad_id")

        security_root = self.make_root("state-security")
        self.make_dir(security_root, "docs")
        self.create_project(
            security_root, [{"name": "docs"}], name="State Security")
        state_file = self.state / "multi-repos.json"
        self.assertTrue(state_file.is_file())
        self.assertEqual(
            stat.S_IMODE(state_file.stat().st_mode), 0o600)
        raw = json.loads(state_file.read_text(encoding="utf-8"))
        self.assertEqual(raw.get("version"), 1)
        self.assertIsInstance(raw.get("projects"), list)
        self.assertIsInstance(raw.get("taskFolders"), list)
        self.assertNotIn(self.secret, state_file.read_text(encoding="utf-8"))
        self.assertEqual(stat.S_IMODE(self.state.stat().st_mode), 0o700)

    def test_09_workspace_attach_failure_rolls_back_and_redacts(self):
        root = self.make_root("attach-failure")
        repo = self.make_repo(root, "repo", branch="main")
        self.make_dir(root, "shared")
        store_state = self.root / ("store-" + secrets.token_hex(4))
        store_state.mkdir(mode=0o700)

        class FailingWorkspace:
            def __init__(self, secret):
                self.secret = secret

            def add_workspace(self, path, name="", project_mode=""):
                raise RuntimeError("token=" + self.secret)

        store = multi_repo.MultiRepoStore(
            store_state, code_workspaces=FailingWorkspace(self.secret))
        project = store.create_project({
            "root": str(root),
            "members": [{"name": "repo"}, {"name": "shared"}],
        })["project"]
        with self.assertRaises(multi_repo.MultiRepoError) as raised:
            store.create_task_folder(
                project["id"], {"branch": "attach/failure"})
        self.assertEqual(raised.exception.code, "workspace_attach_failed")
        self.assertEqual(raised.exception.status, 502)
        self.assertNotIn(self.secret, str(raised.exception))
        self.assertEqual(
            store.list_task_folders(project["id"])["taskFolders"], [])
        self.assertFalse(self.branch_ref_exists(repo, "attach/failure"))
        self.assertFalse(any(
            str(Path(path).resolve()).startswith(
                str((store_state / "multi" / project["id"]).resolve()))
            for path in self.worktree_paths(repo)))
        project_storage = store_state / "multi" / project["id"]
        if project_storage.exists():
            self.assertEqual(list(project_storage.iterdir()), [])
        self.assertTrue((root / "shared").is_dir())


if __name__ == "__main__":
    unittest.main()
