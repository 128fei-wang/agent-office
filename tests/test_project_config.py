#!/usr/bin/env python3
"""Unit and integration tests for orca.yaml and .worktreeinclude."""
import json
import os
import shutil
import stat
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import code_workspace
import project_config


class ProjectConfigParsingTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-project-config-"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_config(self, text):
        path = self.tmp / project_config.PROJECT_CONFIG_FILENAME
        path.write_text(text, encoding="utf-8")
        return path

    def load(self):
        return project_config.load_project_config(self.tmp)

    def test_missing_config_returns_empty_result(self):
        result = self.load()
        self.assertEqual(result["config"], {})
        self.assertEqual(result["errors"], [])
        self.assertEqual(result["unknownKeys"], [])

    def test_parses_supported_fields_quotes_comments_and_lists(self):
        self.write_config(
            "# project defaults\n"
            "\n"
            "setup:\n"
            "  - \"printf one\"\n"
            "  - 'printf two'\n"
            "setupMode: skip\n"
            "baseBranch: \"release/1.0\"\n"
            "runCommand: \"npm run dev\"\n"
            "savePolicy: never\n"
            "testCommand: 'python3 -m unittest'\n"
            "readinessCommand: \"printf 'http://127.0.0.1:8080/#ok'\"\n"
            "readinessTimeout: 12.5\n"
            "allowedPaths: [src, \"tests/unit\", './scripts']\n"
            "worktreeInclude:\n"
            "  - shared/\n"
            "  - \"*.env\"\n"
            "concurrency: 3\n"
        )
        result = self.load()
        self.assertEqual(result["errors"], [])
        self.assertEqual(result["unknownKeys"], [])
        config = result["config"]
        self.assertEqual(
            config["setupCommand"],
            "set -e\nprintf one\nprintf two")
        self.assertEqual(config["setupMode"], "skip")
        self.assertEqual(config["baseBranch"], "release/1.0")
        self.assertEqual(config["runCommand"], "npm run dev")
        self.assertEqual(config["savePolicy"], "never")
        self.assertEqual(config["testCommand"], "python3 -m unittest")
        self.assertEqual(
            config["readinessCommand"],
            "printf 'http://127.0.0.1:8080/#ok'")
        self.assertEqual(config["readinessTimeout"], 12.5)
        self.assertEqual(
            config["allowedPaths"], ["src", "tests/unit", "./scripts"])
        self.assertEqual(config["worktreeInclude"], ["shared/", "*.env"])
        self.assertEqual(config["concurrency"], 3)

    def test_setup_block_and_alias_are_normalized(self):
        self.write_config(
            "setup: |\n"
            "  printf one\n"
            "  printf two\n"
        )
        result = self.load()
        self.assertEqual(result["errors"], [])
        self.assertEqual(
            result["config"]["setupCommand"],
            "set -e\nprintf one\nprintf two")

        self.write_config("setup: \"printf one\\nprintf two\"\n")
        result = self.load()
        self.assertEqual(
            result["config"]["setupCommand"],
            "set -e\nprintf one\nprintf two")

        self.write_config(
            "setupCommand: \"npm ci\"\n"
            "readinessTimeout: 1\n"
            "worktreeInclude: ['.env', \"shared/\"]\n"
        )
        result = self.load()
        self.assertEqual(result["errors"], [])
        self.assertEqual(result["config"]["setupCommand"], "npm ci")
        self.assertEqual(result["config"]["worktreeInclude"],
                         [".env", "shared/"])

        self.write_config(
            "setup: echo one\n"
            "setupCommand: echo two\n"
        )
        conflict = self.load()
        self.assertEqual(conflict["config"], {})
        self.assertEqual(conflict["errors"][0]["code"], "duplicate_key")

    def test_unknown_top_level_keys_are_ignored_and_recorded(self):
        self.write_config(
            "description: ignored\n"
            "extra:\n"
            "  - one\n"
            "  - two\n"
            "notes: |\n"
            "  not executed\n"
            "setup: \"printf ok\"\n"
        )
        result = self.load()
        self.assertEqual(result["errors"], [])
        self.assertEqual(
            result["unknownKeys"], ["description", "extra", "notes"])
        self.assertEqual(result["config"], {"setupCommand": "printf ok"})

    def test_rejects_tags_anchors_nested_maps_and_multidoc(self):
        marker = self.tmp / "must-not-exist"
        payloads = {
            "python-tag":
                "setup: !!python/object/apply:os.system "
                "['touch %s']\n" % marker,
            "anchor": "setup: &anchor \"echo ok\"\n",
            "alias": "setup: *alias\n",
            "nested-map": "extra:\n  child: value\n",
            "nested-list-map":
                "allowedPaths:\n  - child: value\n",
            "flow-map": "setup: {command: echo ok}\n",
            "folded-scalar": "setup: >\n  echo ok\n",
            "multi-doc": "---\nsetup: echo ok\n",
        }
        for name, payload in payloads.items():
            with self.subTest(name=name):
                self.write_config(payload)
                result = self.load()
                self.assertEqual(result["config"], {})
                self.assertTrue(result["errors"], result)
                self.assertIn(
                    result["errors"][0]["code"],
                    ("yaml_unsupported", "yaml_syntax"))
        self.assertFalse(marker.exists())

    def test_rejects_oversized_and_non_utf8_config(self):
        self.write_config("setup: \"printf too large\"\n")
        with mock.patch.object(
                project_config, "MAX_PROJECT_CONFIG_BYTES", 16):
            result = self.load()
        self.assertEqual(result["config"], {})
        self.assertEqual(result["errors"][0]["code"], "config_too_large")

        path = self.tmp / project_config.PROJECT_CONFIG_FILENAME
        path.write_bytes(b"\xff\xfe\x00invalid")
        result = self.load()
        self.assertEqual(result["config"], {})
        self.assertEqual(result["errors"][0]["code"], "config_invalid_utf8")

    def test_validates_field_types_and_ranges(self):
        cases = (
            ("baseBranch: \"bad branch;rm\"\n", "bad_base_branch"),
            ("baseBranch: -bad\n", "bad_base_branch"),
            ("setupMode: reuse\n", "bad_setup_mode"),
            ("savePolicy: automatic\n", "bad_save_policy"),
            ("runCommand: [echo, ok]\n", "bad_config_type"),
            ("readinessTimeout: \"fast\"\n", "bad_config_type"),
            ("readinessTimeout: 0\n", "bad_readiness_timeout"),
            ("readinessTimeout: true\n", "bad_config_type"),
            ("concurrency: 5\n", "bad_concurrency"),
            ("allowedPaths: src\n", "bad_config_type"),
            ("testCommand: [echo, ok]\n", "bad_config_type"),
            ("setup: true\n", "bad_config_type"),
        )
        for payload, expected_code in cases:
            with self.subTest(payload=payload, expected=expected_code):
                self.write_config(payload)
                result = self.load()
                self.assertEqual(result["config"], {})
                self.assertEqual(
                    result["errors"][0]["code"], expected_code, result)

    def test_config_defaults_never_override_explicit_body_fields(self):
        config = {
            "setupCommand": "echo config",
            "setupMode": "run",
            "baseBranch": "release",
            "runCommand": "npm run dev",
            "savePolicy": "on_accept",
            "testCommand": "config-test",
            "readinessCommand": "config-ready",
            "readinessTimeout": 5.0,
            "allowedPaths": ["config"],
        }
        body = {
            "setupCommand": "",
            "setup": "skip",
            "base_branch": "main",
            "runCommand": "",
            "savePolicy": "manual",
            "testCommand": "",
            "readyCommand": "",
            "readyTimeout": 9,
            "expectedPaths": [],
        }
        defaults = project_config.config_defaults_for_run(config, body)
        self.assertEqual(defaults, {})


class WorktreeIncludeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-worktree-include-"))
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Include Test")
        self.git("config", "user.email", "include@example.test")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def git(self, *args, cwd=None):
        result = subprocess.run(
            ["git", "-C", str(cwd or self.repo), *args],
            capture_output=True, text=True, timeout=20)
        if result.returncode != 0:
            self.fail(result.stderr or result.stdout)
        return result

    def commit_all(self, message="base"):
        self.git("add", "-A")
        self.git("commit", "-qm", message)

    def test_parse_comments_dedup_directory_and_inline_merge(self):
        (self.repo / ".worktreeinclude").write_text(
            "# comment line\n"
            "\n"
            "shared/ # directory comment\n"
            ".env.local\n"
            "\\#literal.txt\n"
            "shared/\n",
            encoding="utf-8",
        )
        patterns = project_config.parse_worktree_include(
            self.repo, extra_patterns=["cache.txt", "shared/", "cache.txt"])
        self.assertEqual(
            patterns,
            ["shared/", ".env.local", "#literal.txt", "cache.txt"])

    def test_parse_limits_pattern_count_and_length(self):
        (self.repo / ".worktreeinclude").write_text(
            "one\ntwo\nthree\n", encoding="utf-8")
        with mock.patch.object(
                project_config, "MAX_WORKTREE_INCLUDE_PATTERNS", 2):
            with self.assertRaises(project_config.ProjectConfigError) as raised:
                project_config.parse_worktree_include(self.repo)
        self.assertEqual(
            raised.exception.code, "too_many_worktree_include_patterns")

        (self.repo / ".worktreeinclude").write_text(
            "abcdef\n", encoding="utf-8")
        with mock.patch.object(
                project_config, "MAX_WORKTREE_INCLUDE_PATTERN_LENGTH", 5):
            with self.assertRaises(project_config.ProjectConfigError) as raised:
                project_config.parse_worktree_include(self.repo)
        self.assertEqual(
            raised.exception.code, "worktree_include_pattern_too_long")

    def test_copy_only_gitignored_regular_files_with_security_skips(self):
        (self.repo / ".gitignore").write_text(
            "shared/\n"
            ".env.local\n"
            "cache.txt\n"
            "other-ignored.txt\n"
            "outside-link\n"
            "large.bin\n",
            encoding="utf-8",
        )
        (self.repo / "tracked.txt").write_text("tracked\n", encoding="utf-8")
        (self.repo / "visible.txt").write_text("visible\n", encoding="utf-8")
        self.commit_all()

        outside = self.tmp / "outside"
        outside.mkdir()
        secret = outside / "secret.txt"
        secret.write_text("OUTSIDE_SECRET_VALUE", encoding="utf-8")
        (self.tmp / "outside-secret").write_text(
            "TRAVERSAL_SECRET_VALUE", encoding="utf-8")

        shared = self.repo / "shared"
        shared.mkdir()
        (shared / "sub").mkdir()
        shared_file = shared / "a.txt"
        shared_file.write_text("shared-a\n", encoding="utf-8")
        os.chmod(shared_file, 0o640)
        os.utime(shared_file, (1700000000, 1700000000))
        (shared / "sub" / "b.txt").write_text("shared-b\n", encoding="utf-8")
        (shared / "link.txt").symlink_to(secret)
        (self.repo / "outside-link").symlink_to(secret)
        (self.repo / ".env.local").write_text(
            "ENV_SECRET_VALUE", encoding="utf-8")
        (self.repo / "cache.txt").write_text("cache\n", encoding="utf-8")
        (self.repo / "other-ignored.txt").write_text(
            "not-listed\n", encoding="utf-8")
        (self.repo / "large.bin").write_bytes(b"x" * 64)
        (self.repo / ".worktreeinclude").write_text(
            "# only listed patterns are copied\n"
            "shared/\n"
            ".env.local\n"
            "cache.txt\n"
            "tracked.txt\n"
            "visible.txt\n"
            "outside-link\n"
            "../outside-secret\n"
            "missing.txt\n"
            ".git/config\n"
            "large.bin\n",
            encoding="utf-8",
        )

        target = self.tmp / "target"
        target.mkdir()
        (target / "cache.txt").write_text(
            "existing-target\n", encoding="utf-8")
        with mock.patch.object(
                project_config, "MAX_WORKTREE_COPY_FILE_BYTES", 32):
            result = project_config.copy_worktree_includes(
                self.repo, target)

        copied = set(result["copied"])
        self.assertEqual(result["count"], 3)
        self.assertEqual(
            copied,
            {"shared/a.txt", "shared/sub/b.txt", ".env.local"})
        self.assertEqual(
            (target / "shared" / "a.txt").read_text("utf-8"),
            "shared-a\n")
        self.assertEqual(
            (target / "shared" / "sub" / "b.txt").read_text("utf-8"),
            "shared-b\n")
        self.assertEqual(
            (target / ".env.local").read_text("utf-8"),
            "ENV_SECRET_VALUE")
        self.assertEqual(
            (target / "cache.txt").read_text("utf-8"),
            "existing-target\n")
        self.assertEqual(
            stat.S_IMODE((target / "shared" / "a.txt").stat().st_mode),
            0o640)
        self.assertEqual(
            int((target / "shared" / "a.txt").stat().st_mtime),
            1700000000)
        self.assertFalse((target / "tracked.txt").exists())
        self.assertFalse((target / "visible.txt").exists())
        self.assertFalse((target / "outside-link").exists())
        self.assertFalse((target / "shared" / "link.txt").exists())
        self.assertFalse((target / "large.bin").exists())
        self.assertFalse((target / "other-ignored.txt").exists())
        self.assertTrue(all(
            not os.path.isabs(item) and ".." not in Path(item).parts
            for item in result["copied"]))

        skipped = {(item["path"], item["reason"])
                   for item in result["skipped"]}
        self.assertIn(("shared/link.txt", "symlink"), skipped)
        self.assertIn(("outside-link", "symlink"), skipped)
        self.assertIn(("../outside-secret", "path_traversal"), skipped)
        self.assertIn(("missing.txt", "not_found"), skipped)
        self.assertIn((".git/config", "git_metadata"), skipped)
        self.assertIn(("cache.txt", "exists"), skipped)
        self.assertIn(("tracked.txt", "tracked_or_not_ignored"), skipped)
        self.assertIn(("visible.txt", "tracked_or_not_ignored"), skipped)
        self.assertIn(("large.bin", "too_large"), skipped)

        serialized = json.dumps(result)
        self.assertNotIn("ENV_SECRET_VALUE", serialized)
        self.assertNotIn("OUTSIDE_SECRET_VALUE", serialized)
        self.assertNotIn("TRAVERSAL_SECRET_VALUE", serialized)
        self.assertNotIn(str(self.tmp), json.dumps(result["copied"]))
        self.assertNotIn(str(self.tmp), json.dumps(result["skipped"]))

        with mock.patch.object(
                project_config, "MAX_WORKTREE_COPY_FILE_BYTES", 32):
            repeated = project_config.copy_worktree_includes(
                self.repo, target)
        self.assertEqual(repeated["count"], 0)
        self.assertEqual(
            (target / "cache.txt").read_text("utf-8"),
            "existing-target\n")

    def test_copy_enforces_size_total_and_count_limits(self):
        (self.repo / ".gitignore").write_text(
            "*.bin\nmany/\n", encoding="utf-8")
        self.commit_all()
        (self.repo / "big.bin").write_bytes(b"x" * 12)
        (self.repo / "one.bin").write_bytes(b"y" * 8)
        (self.repo / "two.bin").write_bytes(b"z" * 8)
        (self.repo / "many").mkdir()
        for name in ("a.bin", "b.bin", "c.bin"):
            (self.repo / "many" / name).write_bytes(b"q")
        (self.repo / ".worktreeinclude").write_text(
            "big.bin\none.bin\ntwo.bin\nmany/\n", encoding="utf-8")

        target = self.tmp / "target-size"
        with mock.patch.object(
                project_config, "MAX_WORKTREE_COPY_FILE_BYTES", 10), \
                mock.patch.object(
                    project_config, "MAX_WORKTREE_COPY_TOTAL_BYTES", 15):
            result = project_config.copy_worktree_includes(
                self.repo, target)
        reasons = {item["path"]: item["reason"] for item in result["skipped"]}
        self.assertIn("big.bin", reasons)
        self.assertEqual(reasons["big.bin"], "too_large")
        self.assertIn("one.bin", result["copied"])
        self.assertEqual(reasons["two.bin"], "total_too_large")

        target_count = self.tmp / "target-count"
        with mock.patch.object(
                project_config, "MAX_WORKTREE_COPY_FILES", 2):
            counted = project_config.copy_worktree_includes(
                self.repo, target_count, patterns=["many/"])
        self.assertEqual(counted["count"], 2)
        reason_pairs = {
            (item["path"], item["reason"]) for item in counted["skipped"]}
        self.assertIn(("many/c.bin", "too_many"), reason_pairs)

    def test_copy_skips_conservatively_when_git_check_ignore_fails(self):
        (self.repo / ".gitignore").write_text("shared/\n", encoding="utf-8")
        self.commit_all()
        (self.repo / "shared").mkdir()
        (self.repo / "shared" / "a.txt").write_text("secret", encoding="utf-8")
        (self.repo / ".worktreeinclude").write_text(
            "shared/\n", encoding="utf-8")
        target = self.tmp / "target-git-fail"
        failed = subprocess.CompletedProcess(
            ["git"], 128, stdout=b"", stderr=b"fatal: not a repo")
        with mock.patch.object(
                project_config.subprocess, "run", return_value=failed):
            result = project_config.copy_worktree_includes(
                self.repo, target)
        self.assertEqual(result["copied"], [])
        self.assertEqual(result["count"], 0)
        self.assertIn(
            {"path": "shared/a.txt", "reason": "git_check_failed"},
            result["skipped"])
        self.assertFalse(target.exists())

    def test_copy_does_not_follow_target_symlink(self):
        (self.repo / ".gitignore").write_text("shared/\n", encoding="utf-8")
        self.commit_all()
        (self.repo / "shared").mkdir()
        (self.repo / "shared" / "a.txt").write_text("data", encoding="utf-8")
        (self.repo / ".worktreeinclude").write_text(
            "shared/\n", encoding="utf-8")
        target = self.tmp / "target-link"
        outside = self.tmp / "target-outside"
        target.mkdir()
        outside.mkdir()
        (target / "shared").symlink_to(outside, target_is_directory=True)
        result = project_config.copy_worktree_includes(self.repo, target)
        self.assertEqual(result["count"], 0)
        self.assertIn(
            {"path": "shared/a.txt", "reason": "unsafe_target"},
            result["skipped"])
        self.assertFalse((outside / "a.txt").exists())

    def test_copy_without_patterns_or_file_is_noop(self):
        target = self.tmp / "target-empty"
        result = project_config.copy_worktree_includes(self.repo, target)
        self.assertEqual(
            result, {"copied": [], "skipped": [], "count": 0})
        self.assertFalse(target.exists())


class CodeWorkspaceProjectConfigIntegrationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ao-cw-project-integration-"))
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Project Test")
        self.git("config", "user.email", "project@example.test")
        (self.repo / "README.md").write_text("base\n", encoding="utf-8")
        self.commit_all("base")
        self.base_branch = self.git(
            "symbolic-ref", "--short", "HEAD").stdout.strip()
        self.state = self.tmp / "state"
        self.runner_log = self.tmp / "runner-args.json"
        self.fake_runner = self.tmp / "fake-runner.py"
        self.fake_runner.write_text(
            "import json, pathlib, sys\n"
            "pathlib.Path(%r).write_text(json.dumps(sys.argv), "
            "encoding='utf-8')\n" % str(self.runner_log),
            encoding="utf-8",
        )
        self.store = code_workspace.CodeWorkspaceStore(
            self.state, runner_path=self.fake_runner)
        self.workspace = self.store.add_workspace(str(self.repo), "Repo")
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
        if result.returncode != 0:
            self.fail(result.stderr or result.stdout)
        return result

    def commit_all(self, message="commit"):
        self.git("add", "-A")
        self.git("commit", "-qm", message)

    def start(self, workspace_id=None, **body):
        payload = {
            "prompt": "project config integration",
            "agentCmd": "true",
            "permission": "review",
        }
        payload.update(body)
        run = self.store.start_run(
            workspace_id or self.workspace["id"], payload)
        self.pids.append(int(run.get("pid") or 0))
        return run

    def retire(self, run):
        pid = int(run.get("pid") or 0)
        if pid:
            try:
                os.waitpid(pid, 0)
            except (ChildProcessError, OSError):
                pass
        deadline = time.time() + 5
        current = run
        while time.time() < deadline:
            current = self.store.get_run(run["id"])
            if current.get("status") not in ("starting", "running", "queued"):
                break
            time.sleep(0.05)
        return current

    def test_new_worktree_applies_defaults_copies_includes_before_setup(self):
        (self.repo / ".gitignore").write_text(
            "shared/\n"
            ".env.local\n"
            "cache.txt\n"
            "extra-ignored.txt\n",
            encoding="utf-8",
        )
        (self.repo / project_config.PROJECT_CONFIG_FILENAME).write_text(
            "setup: \"test -f shared/config.txt && "
            "printf setup-ok > setup-ran.txt\"\n"
            "setupMode: run\n"
            "testCommand: \"python3 -m unittest\"\n"
            "readinessCommand: \"true\"\n"
            "readinessTimeout: 5.5\n"
            "allowedPaths: [src, tests]\n"
            "worktreeInclude: [extra-ignored.txt]\n",
            encoding="utf-8",
        )
        (self.repo / project_config.WORKTREE_INCLUDE_FILENAME).write_text(
            "shared/\n.env.local\nREADME.md\n", encoding="utf-8")
        self.commit_all("project config")
        (self.repo / "shared" / "nested").mkdir(parents=True)
        (self.repo / "shared" / "config.txt").write_text(
            "shared\n", encoding="utf-8")
        (self.repo / "shared" / "nested" / "deep.txt").write_text(
            "deep\n", encoding="utf-8")
        (self.repo / ".env.local").write_text(
            "TOP_SECRET_VALUE", encoding="utf-8")
        (self.repo / "extra-ignored.txt").write_text(
            "extra\n", encoding="utf-8")

        run = self.start()
        current = self.retire(run)
        worktree = Path(run["worktree"])
        self.assertEqual(current["setupCommand"],
                         "test -f shared/config.txt && "
                         "printf setup-ok > setup-ran.txt")
        self.assertEqual(current["setupMode"], "run")
        self.assertEqual(current["testCommand"], "python3 -m unittest")
        self.assertEqual(current["readinessCommand"], "true")
        self.assertEqual(current["readinessTimeout"], 5.5)
        self.assertEqual(current["allowedPaths"], ["src", "tests"])
        self.assertTrue(current["worktreeIncludeApplied"])
        self.assertEqual(current["worktreeIncludeError"], "")
        self.assertEqual(current["worktreeInclude"]["copiedCount"], 4)
        self.assertEqual(
            (worktree / "shared" / "config.txt").read_text("utf-8"),
            "shared\n")
        self.assertEqual(
            (worktree / "shared" / "nested" / "deep.txt").read_text(
                "utf-8"), "deep\n")
        self.assertTrue((worktree / ".env.local").is_file())
        self.assertTrue((worktree / "extra-ignored.txt").is_file())
        self.assertTrue((worktree / "setup-ran.txt").is_file())
        self.assertEqual(
            (worktree / "setup-ran.txt").read_text("utf-8"), "setup-ok")
        skipped = {(item["path"], item["reason"])
                   for item in current["worktreeInclude"]["skipped"]}
        self.assertIn(("README.md", "tracked_or_not_ignored"), skipped)
        serialized = json.dumps(current["worktreeInclude"])
        self.assertNotIn("TOP_SECRET_VALUE", serialized)
        self.assertNotIn("shared\\n", serialized)

        argv = json.loads(self.runner_log.read_text("utf-8"))
        expected_index = argv.index("--expected-paths")
        self.assertEqual(
            json.loads(argv[expected_index + 1]), ["src", "tests"])

    def test_explicit_body_overrides_orca_defaults(self):
        self.git("checkout", "-qb", "release")
        (self.repo / "release.txt").write_text("release\n", encoding="utf-8")
        self.commit_all("release")
        release_head = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("checkout", "-q", self.base_branch)
        (self.repo / project_config.PROJECT_CONFIG_FILENAME).write_text(
            "baseBranch: release\n"
            "setup: \"printf config > config-setup.txt\"\n"
            "setupMode: run\n"
            "testCommand: config-test\n"
            "readinessCommand: \"printf config-ready\"\n"
            "readinessTimeout: 12\n"
            "allowedPaths: [config-only]\n",
            encoding="utf-8",
        )
        self.commit_all("orca config")
        run = self.start(
            baseBranch=self.base_branch,
            setupCommand="printf explicit > explicit-setup.txt",
            setupMode="skip",
            testCommand="explicit-test",
            readinessCommand="printf explicit-ready",
            readinessTimeout=7,
            allowedPaths=["explicit-only"],
        )
        current = self.retire(run)
        self.assertEqual(current["baseBranch"], self.base_branch)
        self.assertNotEqual(current["baseCommit"], release_head)
        self.assertEqual(
            current["setupCommand"], "printf explicit > explicit-setup.txt")
        self.assertEqual(current["setupMode"], "skip")
        self.assertFalse(current["setupExecuted"])
        self.assertEqual(current["testCommand"], "explicit-test")
        self.assertEqual(current["readinessCommand"], "printf explicit-ready")
        self.assertEqual(current["readinessTimeout"], 7.0)
        self.assertEqual(current["allowedPaths"], ["explicit-only"])
        self.assertIn("explicit-ready", current["readinessOutput"])
        argv = json.loads(self.runner_log.read_text("utf-8"))
        expected_index = argv.index("--expected-paths")
        self.assertEqual(
            json.loads(argv[expected_index + 1]), ["explicit-only"])

    def test_invalid_config_blocks_run_before_worktree_creation(self):
        marker = self.tmp / "config-must-not-run"
        (self.repo / project_config.PROJECT_CONFIG_FILENAME).write_text(
            "setup: !!python/object/apply:os.system ['touch %s']\n" % marker,
            encoding="utf-8",
        )
        before = len(self.store.data["runs"])
        with self.assertRaises(code_workspace.CodeWorkspaceError) as raised:
            self.start()
        self.assertEqual(raised.exception.code, "project_config_invalid")
        self.assertEqual(raised.exception.stage, "project_config")
        self.assertEqual(len(self.store.data["runs"]), before)
        self.assertFalse((self.state / "code" / "worktrees").exists())
        self.assertFalse(marker.exists())

    def test_reuse_does_not_recopy_or_overwrite_shared_files(self):
        (self.repo / ".gitignore").write_text(
            "shared/\n", encoding="utf-8")
        (self.repo / project_config.PROJECT_CONFIG_FILENAME).write_text(
            "setupMode: skip\n", encoding="utf-8")
        (self.repo / project_config.WORKTREE_INCLUDE_FILENAME).write_text(
            "shared/\n", encoding="utf-8")
        self.commit_all("include config")
        (self.repo / "shared").mkdir()
        (self.repo / "shared" / "config.txt").write_text(
            "from-source\n", encoding="utf-8")

        first = self.start()
        first_done = self.retire(first)
        self.assertTrue(first_done["worktreeIncludeApplied"])
        worktree = Path(first["worktree"])
        self.assertEqual(
            (worktree / "shared" / "config.txt").read_text("utf-8"),
            "from-source\n")
        (worktree / "shared" / "config.txt").write_text(
            "worktree-local\n", encoding="utf-8")

        second = self.start(
            worktreeMode="reuse", worktree=first["worktree"])
        second_done = self.retire(second)
        self.assertTrue(second_done["worktreeReused"])
        self.assertFalse(second_done["worktreeIncludeApplied"])
        self.assertEqual(second_done["worktreeInclude"]["copiedCount"], 0)
        self.assertEqual(
            (worktree / "shared" / "config.txt").read_text("utf-8"),
            "worktree-local\n")

    def test_base_branch_default_does_not_break_reuse_placement(self):
        self.git("checkout", "-qb", "release")
        (self.repo / "release.txt").write_text("release\n", encoding="utf-8")
        self.commit_all("release")
        self.git("checkout", "-q", self.base_branch)
        (self.repo / project_config.PROJECT_CONFIG_FILENAME).write_text(
            "baseBranch: release\nsetupMode: skip\n", encoding="utf-8")
        self.commit_all("orca base")

        first = self.start()
        first_done = self.retire(first)
        self.assertEqual(first_done["baseBranch"], "release")
        reused = self.start(
            worktreeMode="reuse", worktree=first["worktree"])
        reused_done = self.retire(reused)
        self.assertTrue(reused_done["worktreeReused"])
        self.assertEqual(reused_done["baseBranch"], "")

    def test_folder_project_applies_defaults_without_copying(self):
        folder = self.tmp / "folder-project"
        folder.mkdir()
        (folder / project_config.PROJECT_CONFIG_FILENAME).write_text(
            "setup: \"printf folder > folder-setup.txt\"\n",
            encoding="utf-8",
        )
        (folder / project_config.WORKTREE_INCLUDE_FILENAME).write_text(
            "notes.txt\n", encoding="utf-8")
        (folder / "notes.txt").write_text("plain\n", encoding="utf-8")
        folder_workspace = self.store.add_workspace(
            str(folder), "Folder", project_mode="folder")
        run = self.start(folder_workspace["id"])
        current = self.retire(run)
        self.assertEqual(current["projectMode"], "folder")
        self.assertEqual(current["worktreeMode"], "folder")
        self.assertEqual(
            current["setupCommand"], "printf folder > folder-setup.txt")
        self.assertTrue((folder / "folder-setup.txt").is_file())
        self.assertFalse(current["worktreeIncludeApplied"])
        self.assertEqual(current["worktreeInclude"]["copiedCount"], 0)
        self.assertEqual(current["worktreeIncludeError"], "")
        self.assertFalse((folder / ".git").exists())


if __name__ == "__main__":
    unittest.main()
