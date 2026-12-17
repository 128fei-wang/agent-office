#!/usr/bin/env python3
"""多仓 PR rollup 的临时仓库、假 gh 与真实 bridge 集成测试。"""
from __future__ import annotations

import http.client
import json
import os
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "bridge.py"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import multi_repo  # noqa: E402


DEFAULT_ORIGIN = "http://127.0.0.1:5173"
SENSITIVE_PREFIXES = (
    "ANTHROPIC_", "OPENAI_", "DEEPSEEK_", "GEMINI_", "GOOGLE_",
    "MOONSHOT_", "KIMI_", "DASHSCOPE_", "QWEN_", "DOUBAO_",
    "ARK_", "WORKBUDDY_", "OLLAMA_",
)


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_until(predicate, timeout=20.0, interval=0.05, message="condition"):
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


class RollupHarness:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-pr-rollup-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)
        self.home = self.root / "home"
        self.home.mkdir()
        self.fixtures = self.root / "fixtures"
        self.fixtures.mkdir()
        self.fake_bin = self.fixtures / "bin"
        self.fake_bin.mkdir()
        self.gh_fixture = self.fixtures / "gh-fixture.json"
        self.gh_log = self.fixtures / "gh-log.jsonl"
        self.gh_fixture.write_text("{}", encoding="utf-8")
        self.secret = "sk-rollup-secret-" + secrets.token_hex(10)
        self.session = secrets.token_hex(32)
        token_path = self.state / "browser-session.token"
        token_path.write_text(self.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        providers_path = self.state / "providers.json"
        providers_path.write_text("{}", encoding="utf-8")
        providers_path.chmod(0o600)
        self.fake_gh = self.fake_bin / "gh"
        self.fake_gh.write_text(
            self._fake_gh_source(self.gh_fixture, self.gh_log),
            encoding="utf-8",
        )
        self.fake_gh.chmod(0o755)
        self.port = free_port()
        self.base = "http://127.0.0.1:%d" % self.port
        self.log_path = self.root / "bridge.log"
        self.env = self._environment(providers_path)
        self.git_env = dict(self.env)
        self.git_env.update({
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_TERMINAL_PROMPT": "0",
            "LC_ALL": "C",
            "LANG": "C",
        })
        self.proc = None

    @staticmethod
    def _fake_gh_source(fixture_path, log_path):
        return (
            "#!" + sys.executable + "\n"
            "import json, os, sys, time\n"
            "FIXTURE = " + repr(str(fixture_path)) + "\n"
            "LOG = " + repr(str(log_path)) + "\n"
            "args = sys.argv[1:]\n"
            "repo = os.path.basename(os.getcwd())\n"
            "with open(LOG, 'a', encoding='utf-8') as handle:\n"
            "    handle.write(json.dumps({\n"
            "        'args': args,\n"
            "        'cwd': os.getcwd(),\n"
            "        'envKeys': sorted(os.environ.keys()),\n"
            "    }, ensure_ascii=False) + '\\n')\n"
            "try:\n"
            "    with open(FIXTURE, encoding='utf-8') as handle:\n"
            "        data = json.load(handle)\n"
            "except Exception:\n"
            "    data = {}\n"
            "spec = data.get(repo) or data.get('*') or {}\n"
            "if len(args) >= 2 and args[0] == 'pr' and args[1] == 'list':\n"
            "    if spec.get('listError'):\n"
            "        sys.stderr.write(str(spec.get('listStderr') or 'list failed'))\n"
            "        sys.exit(int(spec.get('listExit') or 1))\n"
            "    json.dump(spec.get('list') or [], sys.stdout)\n"
            "    sys.exit(0)\n"
            "if len(args) >= 2 and args[0] == 'pr' and args[1] == 'create':\n"
            "    create = spec.get('create') or {}\n"
            "    delay = float(create.get('delay') or 0)\n"
            "    if delay:\n"
            "        time.sleep(delay)\n"
            "    if create.get('exit'):\n"
            "        sys.stderr.write(str(create.get('stderr') or 'create failed'))\n"
            "        sys.exit(int(create.get('exit')))\n"
            "    url = create.get('url') or (\n"
            "        'https://github.com/acme/%s/pull/%d' % (\n"
            "            repo, 100 + sum(ord(ch) for ch in repo) % 800))\n"
            "    sys.stdout.write(str(url) + '\\n')\n"
            "    sys.exit(0)\n"
            "sys.stderr.write('unexpected gh invocation: ' + repr(args))\n"
            "sys.exit(2)\n"
        )

    @staticmethod
    def _environment(providers_path):
        base = {
            key: value for key, value in os.environ.items()
            if not key.startswith(SENSITIVE_PREFIXES) and
            key not in (
                "BRIDGE_TOKEN", "BRIDGE_STATE_DIR", "BRIDGE_STATE",
                "BRIDGE_PROVIDERS", "BRIDGE_TLS_CERT", "BRIDGE_TLS_KEY",
                "BRIDGE_ALLOW_REMOTE", "AGENT_OFFICE_BRIDGE_URL",
                "AGENT_OFFICE_SESSION_HOST_DIR",
                "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
                "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN",
                "AO_GH_BIN", "AO_PR_WATCH_AUTOPOLL",
            ) and
            not key.startswith(("GIT_AUTHOR_", "GIT_COMMITTER_")) and
            key != "EMAIL"
        }
        return base

    def start(self):
        env = dict(self.env)
        env.update({
            "HOME": str(self.home),
            "PATH": str(self.fake_bin) + os.pathsep + (
                self.env.get("PATH") or "/usr/bin:/bin"),
            "PYTHONDONTWRITEBYTECODE": "1",
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_TERMINAL_PROMPT": "0",
            "LC_ALL": "C",
            "LANG": "C",
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(self.root / "state" / "providers.json"),
            "AGENT_OFFICE_BRIDGE_URL": self.base,
            "AGENT_OFFICE_SESSION_HOST_DIR": str(self.state / "session-host"),
            "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART": "1",
            "AO_RUNNER_HEARTBEAT_SEC": "0.2",
            "AO_SESSION_HOST_IDLE_EXIT": "1",
            "AO_GH_BIN": str(self.fake_gh),
            "AO_PR_WATCH_AUTOPOLL": "0",
            "OPENAI_API_KEY": self.secret,
            "ANTHROPIC_AUTH_TOKEN": self.secret,
        })
        with self.log_path.open("ab") as log_handle:
            self.proc = subprocess.Popen(
                [sys.executable, "-I", str(BRIDGE),
                 "--port", str(self.port)],
                cwd=str(self.root),
                env=env,
                stdout=log_handle,
                stderr=subprocess.STDOUT,
            )

        def healthy():
            status, _payload, _headers = self.request_full(
                "/health", session=False, origin=None, timeout=1.0)
            return status == 200

        try:
            wait_until(healthy, timeout=30.0, message="bridge health")
        except Exception:
            self.stop()
            self.tmp.cleanup()
            raise
        return self

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)

    def close(self):
        self.stop()
        self.tmp.cleanup()

    def request_full(self, path, method="GET", body=None, session=True,
                     origin=DEFAULT_ORIGIN, headers=None, timeout=30):
        data = None if body is None else json.dumps(
            body, ensure_ascii=False).encode("utf-8")
        request_headers = {"Content-Type": "application/json"}
        if origin is not None:
            request_headers["Origin"] = origin
        if session is True:
            request_headers["X-Agent-Office-Session"] = self.session
        request_headers.update(headers or {})
        conn = http.client.HTTPConnection(
            "127.0.0.1", self.port, timeout=timeout)
        try:
            conn.request(method, path, body=data, headers=request_headers)
            response = conn.getresponse()
            raw = response.read()
            response_headers = {
                key.lower(): value
                for key, value in response.getheaders()
            }
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else None
            except (ValueError, UnicodeDecodeError):
                payload = raw.decode("utf-8", errors="replace")
            return response.status, payload, response_headers
        finally:
            conn.close()

    def api(self, path, method="GET", body=None, **kwargs):
        status, payload, _headers = self.request_full(
            path, method=method, body=body, **kwargs)
        return status, payload

    def git(self, cwd, *args, check=True):
        result = subprocess.run(
            ["git", "-C", str(cwd)] + list(args),
            env=self.git_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
        )
        if check and result.returncode != 0:
            raise AssertionError(
                "git %s failed: %s" % (
                    " ".join(args), result.stderr or result.stdout))
        return result

    def make_repo_with_remote(self, parent, name):
        base = parent.parent / ("remote-" + name + "-" + secrets.token_hex(3))
        base.mkdir(parents=True)
        remote = base / (name + ".git")
        subprocess.run(
            ["git", "init", "-q", "--bare", str(remote)],
            env=self.git_env,
            check=True,
            capture_output=True,
            text=True,
            timeout=30,
        )
        repo = parent / name
        repo.mkdir()
        self.git(repo, "init", "-q")
        self.git(repo, "checkout", "-qb", "main")
        self.git(repo, "config", "user.name", "Rollup Test")
        self.git(repo, "config", "user.email", "rollup@example.test")
        (repo / "README.md").write_text(
            name + " base\n", encoding="utf-8")
        self.git(repo, "add", "-A")
        self.git(repo, "commit", "-qm", "base")
        self.git(repo, "remote", "add", "origin", str(remote))
        self.git(repo, "push", "-qu", "origin", "main")
        return repo.resolve(), remote.resolve()

    def set_gh(self, repo_name, spec):
        try:
            data = json.loads(self.gh_fixture.read_text("utf-8"))
        except (OSError, ValueError):
            data = {}
        data[repo_name] = spec
        tmp = self.gh_fixture.with_name(
            ".gh-fixture-" + uuid.uuid4().hex + ".json")
        tmp.write_text(json.dumps(data, ensure_ascii=False), "utf-8")
        os.replace(tmp, self.gh_fixture)

    def reset_gh_log(self):
        self.gh_log.write_text("", encoding="utf-8")

    def gh_invocations(self):
        try:
            lines = self.gh_log.read_text(
                encoding="utf-8").splitlines()
        except OSError:
            return []
        rows = []
        for line in lines:
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
        return rows

    def state_text(self):
        try:
            return (self.state / "multi-repos.json").read_text(
                encoding="utf-8")
        except OSError:
            return ""


class MultiRepoPrRollupTest(unittest.TestCase):
    def setUp(self):
        self.harness = RollupHarness().start()

    def tearDown(self):
        self.harness.close()

    def make_project(self, h):
        parent = h.root / "fixtures" / ("project-" + secrets.token_hex(4))
        parent.mkdir(parents=True)
        ready, ready_remote = h.make_repo_with_remote(parent, "repo-ready")
        unpushed, _unpushed_remote = h.make_repo_with_remote(
            parent, "repo-unpushed")
        dirty, _dirty_remote = h.make_repo_with_remote(parent, "repo-dirty")
        docs = parent / "docs"
        docs.mkdir()
        (docs / "README.md").write_text("shared\n", encoding="utf-8")
        status, payload = h.api("/multi-repo/projects", "POST", {
            "root": str(parent),
            "members": [
                {"name": "repo-ready"},
                {"name": "repo-unpushed"},
                {"name": "repo-dirty"},
                {"name": "docs"},
            ],
        })
        self.assertEqual(status, 201, payload)
        project = payload["project"]
        branch = "feature/pr-rollup"
        status, created = h.api(
            "/multi-repo/projects/%s/task-folders" % project["id"],
            "POST", {"branch": branch})
        self.assertEqual(status, 201, created)
        folder = created["taskFolder"]
        member_paths = {
            row["name"]: Path(row["path"]) for row in folder["members"]
        }
        return {
            "project": project,
            "folder": folder,
            "branch": branch,
            "ready": ready,
            "readyRemote": ready_remote,
            "unpushed": unpushed,
            "dirty": dirty,
            "paths": member_paths,
        }

    def commit_and_optionally_push(self, h, project, name, content,
                                   push=True):
        path = project["paths"][name]
        (path / "feature.txt").write_text(content, encoding="utf-8")
        h.git(path, "add", "-A")
        h.git(path, "commit", "-qm", "add " + name + " feature")
        if push:
            h.git(path, "push", "-qu", "origin", project["branch"])

    def test_01_read_only_rollup_reports_stats_remote_and_reasons(self):
        h = self.harness
        project = self.make_project(h)
        self.commit_and_optionally_push(
            h, project, "repo-ready", "alpha\nbeta\n", push=True)
        self.commit_and_optionally_push(
            h, project, "repo-unpushed", "pending\n", push=False)
        self.commit_and_optionally_push(
            h, project, "repo-dirty", "first\n", push=True)
        dirty_path = project["paths"]["repo-dirty"]
        (dirty_path / "feature.txt").write_text(
            "first\nuncommitted\n", encoding="utf-8")
        before_state = h.state_text()

        status, payload = h.api(
            "/multi-repo/task-folders/%s/pr-rollup" %
            project["folder"]["id"])
        self.assertEqual(status, 200, payload)
        rollup = payload["rollup"]
        self.assertTrue(rollup["clean"] is False)
        members = {row["name"]: row for row in rollup["members"]}
        ready = members["repo-ready"]
        self.assertEqual(ready["branch"], project["branch"])
        self.assertEqual(ready["ahead"], 1)
        self.assertEqual(len(ready["commits"]), 1)
        self.assertIn("add repo-ready feature", ready["commits"][0]["subject"])
        self.assertGreaterEqual(ready["changes"]["files"], 1)
        self.assertGreaterEqual(ready["changes"]["additions"], 2)
        self.assertEqual(ready["remoteStatus"], "present")
        self.assertTrue(ready["remoteBranchExists"])
        self.assertEqual(ready["remoteHead"], ready["headSha"].lower())
        self.assertTrue(ready["remoteMatchesHead"])
        self.assertEqual(ready["prState"], "ready")
        self.assertTrue(ready["createable"])
        self.assertEqual(ready["reason"], "")

        unpushed = members["repo-unpushed"]
        self.assertEqual(unpushed["remoteStatus"], "missing")
        self.assertFalse(unpushed["createable"])
        self.assertEqual(unpushed["reason"], "not_pushed")

        dirty = members["repo-dirty"]
        self.assertTrue(dirty["dirty"])
        self.assertIn("feature.txt", dirty["dirtyFiles"])
        self.assertEqual(dirty["reason"], "dirty_worktree")

        docs = members["docs"]
        self.assertEqual(docs["kind"], "dir")
        self.assertEqual(docs["prState"], "non_git")
        self.assertEqual(docs["reason"], "non_git")

        self.assertEqual(rollup["summary"]["createable"], 1)
        self.assertEqual(rollup["summary"]["dirty"], 1)
        self.assertEqual(rollup["summary"]["git"], 3)
        self.assertEqual(h.gh_invocations(), [])
        self.assertEqual(h.state_text(), before_state)
        self.assertIsNone(rollup["lastRollup"])

        self.assertEqual(
            multi_repo._safe_change_path("../outside.txt"), "")
        self.assertEqual(
            multi_repo._safe_change_path("/absolute/file.txt"), "")
        self.assertEqual(
            multi_repo._safe_change_path("safe/path.txt"),
            "safe/path.txt")

    def test_02_create_confirm_partial_failure_redaction_and_idempotency(self):
        h = self.harness
        project = self.make_project(h)
        self.commit_and_optionally_push(
            h, project, "repo-ready", "ready\n", push=True)
        self.commit_and_optionally_push(
            h, project, "repo-unpushed", "pending\n", push=False)
        self.commit_and_optionally_push(
            h, project, "repo-dirty", "dirty base\n", push=True)
        ready_url = "https://github.com/acme/repo-ready/pull/41"
        h.set_gh("repo-ready", {
            "create": {"url": ready_url},
        })
        h.set_gh("repo-dirty", {
            "create": {
                "exit": 1,
                "stderr": "fatal token=" + h.secret + " gh_failed",
            },
        })
        endpoint = (
            "/multi-repo/task-folders/%s/pr-rollup" %
            project["folder"]["id"])

        status, payload = h.api(endpoint, "POST", {})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "confirmation_required")
        self.assertEqual(h.gh_invocations(), [])

        status, payload = h.api(endpoint, "POST", {"confirm": True})
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["code"], "pr_rollup_failed")
        results = {row["name"]: row for row in payload["results"]}
        self.assertEqual(results["repo-ready"]["status"], "created")
        self.assertEqual(results["repo-ready"]["prUrl"], ready_url)
        self.assertEqual(results["repo-dirty"]["status"], "failed")
        self.assertEqual(results["repo-dirty"]["reason"], "gh_failed")
        self.assertNotIn(h.secret, json.dumps(payload, ensure_ascii=False))
        self.assertIn("[redacted]", results["repo-dirty"]["error"])
        self.assertEqual(results["repo-unpushed"]["status"], "skipped")
        self.assertEqual(results["repo-unpushed"]["reason"], "not_pushed")
        self.assertEqual(results["docs"]["status"], "skipped")
        self.assertEqual(results["docs"]["reason"], "non_git")

        state_path = h.state / "multi-repos.json"
        self.assertEqual(stat.S_IMODE(state_path.stat().st_mode), 0o600)
        state_text = state_path.read_text(encoding="utf-8")
        self.assertNotIn(h.secret, state_text)
        self.assertIn(ready_url, state_text)
        self.assertIn("prRollups", state_text)

        invocations = h.gh_invocations()
        self.assertTrue(invocations)
        for invocation in invocations:
            self.assertNotIn("OPENAI_API_KEY", invocation["envKeys"])
            self.assertNotIn("ANTHROPIC_AUTH_TOKEN", invocation["envKeys"])
            self.assertNotIn("GH_TOKEN", invocation["envKeys"])
            self.assertIn("GH_PROMPT_DISABLED", invocation["envKeys"])
        create_calls = [
            row for row in invocations
            if row["args"][:2] == ["pr", "create"]
        ]
        self.assertTrue(any("--head" in row["args"] for row in create_calls))

        h.set_gh("repo-dirty", {
            "create": {
                "url": "https://github.com/acme/repo-dirty/pull/52",
            },
        })
        h.reset_gh_log()
        status, second = h.api(endpoint, "POST", {"confirm": True})
        self.assertEqual(status, 200, second)
        second_results = {row["name"]: row for row in second["results"]}
        self.assertEqual(
            second_results["repo-ready"]["status"], "existing")
        self.assertEqual(
            second_results["repo-ready"]["reason"], "idempotent_replay")
        self.assertEqual(
            second_results["repo-ready"]["prUrl"], ready_url)
        self.assertEqual(second_results["repo-dirty"]["status"], "created")
        self.assertEqual(
            second_results["repo-dirty"]["prUrl"],
            "https://github.com/acme/repo-dirty/pull/52")
        second_calls = h.gh_invocations()
        self.assertFalse(any(
            row["cwd"].endswith("/repo-ready") and
            row["args"][:2] == ["pr", "create"]
            for row in second_calls))
        self.assertTrue(any(
            row["cwd"].endswith("/repo-dirty") and
            row["args"][:2] == ["pr", "create"]
            for row in second_calls))

        h.reset_gh_log()
        status, third = h.api(endpoint, "POST", {"confirm": True})
        self.assertEqual(status, 200, third)
        third_results = {row["name"]: row for row in third["results"]}
        self.assertEqual(
            third_results["repo-ready"]["reason"], "idempotent_replay")
        self.assertEqual(
            third_results["repo-dirty"]["reason"], "idempotent_replay")
        self.assertEqual(h.gh_invocations(), [])
        self.assertEqual(
            stat.S_IMODE(state_path.stat().st_mode), 0o600)

        existing_url = "https://github.com/acme/repo-ready/pull/99"
        ready_path = project["paths"]["repo-ready"]
        (ready_path / "feature.txt").write_text(
            "ready\nfollow-up\n", encoding="utf-8")
        h.git(ready_path, "add", "-A")
        h.git(ready_path, "commit", "-qm", "follow up")
        status, stale = h.api(endpoint)
        self.assertEqual(status, 200, stale)
        stale_member = next(
            row for row in stale["rollup"]["members"]
            if row["name"] == "repo-ready")
        self.assertFalse(stale_member["remoteMatchesHead"])
        self.assertEqual(stale_member["reason"], "not_pushed")
        h.set_gh("repo-ready", {
            "list": [{
                "url": existing_url,
                "state": "OPEN",
                "headRefName": project["branch"],
                "number": 99,
            }],
        })
        h.reset_gh_log()
        status, fourth = h.api(endpoint, "POST", {"confirm": True})
        self.assertEqual(status, 200, fourth)
        fourth_results = {row["name"]: row for row in fourth["results"]}
        self.assertEqual(fourth_results["repo-ready"]["status"], "existing")
        self.assertEqual(fourth_results["repo-ready"]["reason"], "existing_pr")
        self.assertEqual(fourth_results["repo-ready"]["prUrl"], existing_url)
        self.assertFalse(any(
            row["cwd"].endswith("/repo-ready") and
            row["args"][:2] == ["pr", "create"]
            for row in h.gh_invocations()))

    def test_03_rejects_unsafe_pr_urls_and_gh_errors_without_leaks(self):
        with self.assertRaises(multi_repo.MultiRepoError) as ctx:
            multi_repo._validate_pr_url(
                "https://user:pass@github.com/acme/demo/pull/1")
        self.assertEqual(ctx.exception.code, "unsafe_pr_url")
        for bad in (
                "http://github.com/acme/demo/pull/1",
                "https://github.com/acme/demo/issues/1",
                "https://github.com/acme/demo/pull/1?x=1",
                "javascript:alert(1)"):
            with self.assertRaises(multi_repo.MultiRepoError):
                multi_repo._validate_pr_url(bad)
        self.assertEqual(
            multi_repo._extract_safe_pr_url(
                "created http://github.com/acme/demo/pull/7"),
            "")

        h = self.harness
        project = self.make_project(h)
        self.commit_and_optionally_push(
            h, project, "repo-ready", "ready\n", push=True)
        h.set_gh("repo-ready", {
            "create": {"url": "http://evil.example/acme/demo/pull/1"},
        })
        endpoint = (
            "/multi-repo/task-folders/%s/pr-rollup" %
            project["folder"]["id"])
        status, payload = h.api(endpoint, "POST", {"confirm": True})
        self.assertEqual(status, 409, payload)
        result = next(
            row for row in payload["results"]
            if row["name"] == "repo-ready")
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["reason"], "unsafe_pr_url")
        self.assertNotIn("prUrl", result)
        self.assertNotIn("evil.example", json.dumps(payload))
        self.assertNotIn("evil.example", h.state_text())

    def test_04_concurrent_create_is_serialized_and_idempotent(self):
        h = self.harness
        project = self.make_project(h)
        self.commit_and_optionally_push(
            h, project, "repo-ready", "ready\n", push=True)
        url = "https://github.com/acme/repo-ready/pull/77"
        h.set_gh("repo-ready", {
            "create": {"url": url, "delay": 0.3},
        })
        endpoint = (
            "/multi-repo/task-folders/%s/pr-rollup" %
            project["folder"]["id"])
        barrier = threading.Barrier(2)
        results = []

        def create_once():
            barrier.wait(timeout=5)
            results.append(h.api(endpoint, "POST", {"confirm": True}))

        threads = [
            threading.Thread(target=create_once) for _ in range(2)
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=20)
        self.assertEqual(len(results), 2)
        self.assertTrue(all(status == 200 for status, _ in results), results)
        ready_results = []
        for _status, payload in results:
            ready_results.append(next(
                row for row in payload["results"]
                if row["name"] == "repo-ready"))
        self.assertEqual(
            sorted(row["status"] for row in ready_results),
            ["created", "existing"])
        self.assertTrue(all(row["prUrl"] == url for row in ready_results))
        create_calls = [
            row for row in h.gh_invocations()
            if row["cwd"].endswith("/repo-ready") and
            row["args"][:2] == ["pr", "create"]
        ]
        self.assertEqual(len(create_calls), 1)


if __name__ == "__main__":
    unittest.main()
