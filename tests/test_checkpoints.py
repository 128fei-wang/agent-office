#!/usr/bin/env python3
"""Run 检查点与回溯的真实 bridge 集成测试。"""
from __future__ import annotations

import json
import os
import secrets
import shlex
import signal
import socket
import sqlite3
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
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import checkpoints  # noqa: E402


BRIDGE = ROOT / "bridge.py"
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
        except Exception as exc:  # noqa: BLE001 - 保留最后错误用于断言
            last_error = exc
        time.sleep(interval)
    if last_error is not None:
        raise AssertionError("%s: %r" % (message, last_error))
    raise AssertionError("timed out waiting for " + message)


def pid_alive(pid):
    try:
        pid = int(pid or 0)
        if pid <= 0:
            return False
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def group_alive(pgid):
    try:
        pgid = int(pgid or 0)
        if pgid <= 0:
            return False
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def git(repo, *args, check=True, timeout=20):
    result = subprocess.run(
        ["git", "-C", str(repo)] + list(args),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env={
            "PATH": os.environ.get("PATH") or "/usr/bin:/bin",
            "HOME": str(Path(repo).parent),
            "LANG": "C",
            "LC_ALL": "C",
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_TERMINAL_PROMPT": "0",
        },
    )
    if check and result.returncode != 0:
        raise AssertionError(
            "git %s failed (%d): %s" % (
                " ".join(args), result.returncode,
                (result.stderr or result.stdout).strip()))
    return result


def tree_files(worktree):
    """读取临时 worktree 内文件与符号链接，跳过 .git 元数据。"""
    worktree = Path(worktree)
    out = {}
    for dirpath, dirnames, filenames in os.walk(worktree):
        current = Path(dirpath)
        kept_dirs = []
        for name in sorted(dirnames):
            if name == ".git":
                continue
            path = current / name
            if path.is_symlink():
                rel = path.relative_to(worktree).as_posix()
                out[rel] = ("symlink", os.readlink(path))
                continue
            kept_dirs.append(name)
        dirnames[:] = kept_dirs
        for name in sorted(filenames):
            if name == ".git":
                continue
            path = current / name
            rel = path.relative_to(worktree).as_posix()
            if path.is_symlink():
                out[rel] = ("symlink", os.readlink(path))
            else:
                out[rel] = ("file", path.read_bytes())
    return out


class CheckpointBridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="ao-checkpoints-")
        cls.root = Path(cls.tmp.name)
        cls.state = cls.root / "state"
        cls.state.mkdir(mode=0o700)
        cls.home = cls.root / "home"
        cls.home.mkdir()
        cls.secret = "sk-ao-checkpoint-secret-sentinel-000000"
        cls.session = secrets.token_hex(32)
        token_path = cls.state / "browser-session.token"
        token_path.write_text(cls.session + "\n", encoding="utf-8")
        token_path.chmod(0o600)
        providers_path = cls.state / "providers.json"
        providers_path.write_text("{}", encoding="utf-8")
        providers_path.chmod(0o600)
        cls.port = free_port()
        cls.base = "http://127.0.0.1:%d" % cls.port
        env = {
            key: value for key, value in os.environ.items()
            if not key.startswith(SENSITIVE_PREFIXES) and key not in (
                "BRIDGE_TOKEN", "BRIDGE_STATE_DIR", "BRIDGE_STATE",
                "BRIDGE_PROVIDERS", "AGENT_OFFICE_BRIDGE_URL",
                "AGENT_OFFICE_SESSION_HOST_DIR",
                "AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART",
            )
        }
        env.update({
            "HOME": str(cls.home),
            "PYTHONDONTWRITEBYTECODE": "1",
            "BRIDGE_STATE_DIR": str(cls.state),
            "BRIDGE_STATE": str(cls.state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(providers_path),
            "AGENT_OFFICE_BRIDGE_URL": cls.base,
            "AO_RUNNER_HEARTBEAT_SEC": "0.2",
            "AO_SESSION_HOST_IDLE_EXIT": "1",
            "OPENAI_API_KEY": cls.secret,
            "ANTHROPIC_AUTH_TOKEN": cls.secret,
        })
        log_path = cls.root / "bridge.log"
        with log_path.open("ab") as log:
            cls.proc = subprocess.Popen(
                [sys.executable, "-I", str(BRIDGE),
                 "--port", str(cls.port)],
                cwd=str(cls.root),
                env=env,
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
    def tearDownClass(cls):
        if getattr(cls, "proc", None) and cls.proc.poll() is None:
            cls.proc.terminate()
            try:
                cls.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.proc.kill()
                cls.proc.wait(timeout=5)
        cls._cleanup_temp_processes()
        cls.tmp.cleanup()

    @classmethod
    def _cleanup_temp_processes(cls):
        pids = set()
        pgids = set()
        raw_code = {}
        code_file = cls.state / "code-workspaces.json"
        if code_file.exists():
            try:
                raw_code = json.loads(code_file.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                raw_code = {}
        for run in raw_code.get("runs") or []:
            pid = int(run.get("pid") or 0)
            pgid = int(run.get("pidPgid") or 0)
            if pid > 0:
                pids.add(pid)
            if pgid > 0:
                pgids.add(pgid)
        db_path = cls.state / "agent-office.db"
        if db_path.exists():
            try:
                conn = sqlite3.connect(str(db_path), timeout=2)
                try:
                    for row in conn.execute(
                            "SELECT session_pgid FROM runs").fetchall():
                        pgid = int(row[0] or 0)
                        if pgid > 0:
                            pgids.add(pgid)
                finally:
                    conn.close()
            except sqlite3.Error:
                pass
        for path in (cls.state / "session-host" / "sessions").glob("*.json"):
            try:
                row = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            for key in ("pid", "pgid", "wrapperPid"):
                value = int(row.get(key) or 0)
                if value > 0:
                    if key == "pgid":
                        pgids.add(value)
                    else:
                        pids.add(value)
        own_pid = os.getpid()
        own_pgid = os.getpgrp()
        for pgid in pgids:
            if pgid != own_pgid and group_alive(pgid):
                try:
                    os.killpg(pgid, signal.SIGKILL)
                except OSError:
                    pass
        for pid in pids:
            if pid not in (0, own_pid) and pid_alive(pid):
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
        daemon_path = cls.state / "session-host" / "daemon.json"
        if daemon_path.exists():
            try:
                daemon = json.loads(daemon_path.read_text(encoding="utf-8"))
                pid = int(daemon.get("pid") or 0)
                if pid > 0 and pid != own_pid and pid_alive(pid):
                    os.kill(pid, signal.SIGTERM)
            except (OSError, ValueError):
                pass
        try:
            wait_until(
                lambda: not any(
                    group_alive(pgid) for pgid in pgids
                    if pgid != own_pgid) and
                not any(
                    pid_alive(pid) for pid in pids
                    if pid not in (0, own_pid)),
                timeout=5.0,
                interval=0.05,
                message="checkpoint worker cleanup",
            )
        except AssertionError:
            pass

    def _request(self, path, method="GET", body=None, headers=None,
                 timeout=30):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={
                "Content-Type": "application/json",
                "Origin": "http://127.0.0.1:5173",
                "X-Agent-Office-Session": self.session,
                **(headers or {}),
            },
        )
        try:
            with OPENER.open(req, timeout=timeout) as response:
                raw = response.read().decode("utf-8")
                return (response.status,
                        json.loads(raw) if raw.startswith(("{", "["))
                        else raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8")
            return (exc.code,
                    json.loads(raw) if raw.startswith(("{", "[")) else raw)

    def _request_raw(self, path, method="GET", body=None, timeout=30):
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
                return (response.status,
                        dict(response.headers.items()),
                        response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return (exc.code, dict(exc.headers.items()),
                    exc.read().decode("utf-8"))

    def _make_repo(self, name):
        repo = self.root / ("%s-%s" % (name, secrets.token_hex(4)))
        repo.mkdir()
        git(repo, "init", "-q")
        git(repo, "config", "user.name", "Checkpoint Test")
        git(repo, "config", "user.email", "checkpoint@example.test")
        (repo / ".gitignore").write_text("ignored.log\n", encoding="utf-8")
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        (repo / "keep.txt").write_text("keep me\n", encoding="utf-8")
        git(repo, "add", "-A")
        git(repo, "commit", "-qm", "base")
        return repo

    def _create_workspace(self, repo, project_mode="git"):
        status, data = self._request(
            "/code/workspaces", "POST",
            {"path": str(repo), "name": repo.name,
             "projectMode": project_mode})
        self.assertEqual(status, 201, data)
        return data["workspace"]

    def _create_run(self, workspace_id, **overrides):
        body = {
            "objective": "checkpoint test",
            "workspaceId": workspace_id,
            "agentCmd": "printf 'worker\\n' > worker.txt",
            "autoReleaseSeconds": 3600,
            "concurrency": 1,
        }
        body.update(overrides)
        status, data = self._request("/orchestration/runs", "POST", body)
        self.assertEqual(status, 201, data)
        return data["run"]

    def _dispatch_task(self, run_id, worker_body=None, title="Task"):
        status, task = self._request(
            "/orchestration/runs/%s/tasks" % run_id, "POST",
            {"title": title, "spec": "checkpoint fixture"})
        self.assertEqual(status, 201, task)
        task_id = task["task"]["id"]
        status, started = self._request(
            "/orchestration/tasks/%s/dispatch" % task_id, "POST",
            worker_body or {})
        self.assertEqual(status, 201, started)
        return task_id, started["dispatch"]

    def _wait_dispatch(self, run_id, dispatch_id, timeout=30):
        def settled():
            status, snap = self._request(
                "/orchestration/runs/%s?diff=1" % run_id)
            self.assertEqual(status, 200, snap)
            row = next(
                (item for item in snap.get("dispatches") or []
                 if item.get("id") == dispatch_id), None)
            if row and row.get("status") in (
                    "completed", "failed", "stopped", "superseded"):
                return row
            return None

        return wait_until(
            settled, timeout=timeout, interval=0.15,
            message="dispatch settlement")

    def _quick_worktree(self, name, **run_overrides):
        repo = self._make_repo(name)
        workspace = self._create_workspace(repo)
        run = self._create_run(workspace["id"], **run_overrides)
        task_id, started = self._dispatch_task(run["id"])
        dispatch_id = started["id"]
        dispatch = self._wait_dispatch(run["id"], dispatch_id)
        self.assertEqual(dispatch.get("status"), "completed", dispatch)
        code_run_id = dispatch.get("codeRunId") or ""
        self.assertTrue(code_run_id)
        status, code_data = self._request("/code/runs/" + code_run_id)
        self.assertEqual(status, 200, code_data)
        worktree = Path(code_data["run"]["worktree"])
        self.assertTrue(worktree.is_dir())
        worker_marker = worktree / "worker.txt"
        if worker_marker.exists():
            worker_marker.unlink()
        return {
            "repo": repo,
            "workspace": workspace,
            "run": run,
            "runId": run["id"],
            "taskId": task_id,
            "dispatchId": dispatch_id,
            "dispatch": dispatch,
            "codeRunId": code_run_id,
            "worktree": worktree,
            "head": git(worktree, "rev-parse", "HEAD").stdout.strip(),
            "branch": git(
                worktree, "symbolic-ref", "--short", "HEAD"
            ).stdout.strip(),
        }

    def _create_checkpoint(self, run_id, label=None, body=None):
        payload = {} if body is None else dict(body)
        if label is not None:
            payload["label"] = label
        return self._request(
            "/orchestration/runs/%s/checkpoints" % run_id, "POST", payload)

    def _checkpoint_state(self):
        path = self.state / "checkpoints.json"
        return json.loads(path.read_text(encoding="utf-8"))

    def _stop_dispatch(self, dispatch_id, run_id):
        status, payload = self._request(
            "/orchestration/dispatches/%s/stop" % dispatch_id, "POST", {})
        self.assertEqual(status, 200, payload)
        return self._wait_dispatch(
            run_id, dispatch_id, timeout=20)

    def test_snapshot_preserves_real_index_worktree_head_and_branch(self):
        env = self._quick_worktree("snapshot")
        wt = env["worktree"]
        (wt / "README.md").write_text("snapshot readme\n", encoding="utf-8")
        git(wt, "add", "README.md")
        (wt / "keep.txt").unlink()
        (wt / "new_file.txt").write_text("new\n", encoding="utf-8")
        (wt / "scratch.txt").write_text("scratch\n", encoding="utf-8")
        (wt / "ignored.log").write_text("ignored\n", encoding="utf-8")

        index_path = Path(git(wt, "rev-parse", "--git-path", "index")
                          .stdout.strip())
        if not index_path.is_absolute():
            index_path = (wt / index_path).resolve()
        index_before = index_path.read_bytes()
        index_listing_before = git(wt, "ls-files", "-s").stdout
        files_before = tree_files(wt)
        head_before = git(wt, "rev-parse", "HEAD").stdout.strip()
        branch_before = git(
            wt, "symbolic-ref", "--short", "HEAD").stdout.strip()
        status_before = git(
            wt, "status", "--porcelain", "--untracked-files=all").stdout

        status, payload = self._create_checkpoint(
            env["runId"], label="  first snapshot  ")
        self.assertEqual(status, 201, payload)
        cp = payload["checkpoint"]
        self.assertEqual(cp["runId"], env["runId"])
        self.assertEqual(cp["label"], "first snapshot")
        self.assertEqual(cp["kind"], "manual")
        self.assertEqual(cp["head"], head_before)
        self.assertEqual(cp["branch"], branch_before)
        self.assertEqual(cp["restoredAt"], "")
        self.assertEqual(
            cp["ref"],
            "refs/agent-office/checkpoints/%s/%s" % (
                env["runId"], cp["id"]))
        self.assertEqual(cp["fileCount"], 4)
        summary = {row["path"]: row["status"] for row in cp["files"]}
        self.assertEqual(summary.get("README.md"), "modified")
        self.assertEqual(summary.get("keep.txt"), "deleted")
        self.assertEqual(summary.get("new_file.txt"), "added")
        self.assertEqual(summary.get("scratch.txt"), "added")
        self.assertNotIn("ignored.log", summary)

        self.assertEqual(git(wt, "rev-parse", "HEAD").stdout.strip(),
                         head_before)
        self.assertEqual(
            git(wt, "symbolic-ref", "--short", "HEAD").stdout.strip(),
            branch_before)
        self.assertEqual(index_path.read_bytes(), index_before)
        self.assertEqual(git(wt, "ls-files", "-s").stdout,
                         index_listing_before)
        self.assertEqual(tree_files(wt), files_before)
        self.assertEqual(
            git(wt, "status", "--porcelain",
                "--untracked-files=all").stdout,
            status_before)
        self.assertEqual(
            git(wt, "rev-parse", "--verify", cp["ref"]).stdout.strip(),
            cp["commit"])
        parent = git(wt, "rev-parse", cp["commit"] + "^").stdout.strip()
        self.assertEqual(parent, head_before)
        self.assertEqual(
            git(wt, "symbolic-ref", "--short", "HEAD").stdout.strip(),
            branch_before)

        state_path = self.state / "checkpoints.json"
        self.assertEqual(stat.S_IMODE(state_path.stat().st_mode), 0o600)
        raw_state = state_path.read_text(encoding="utf-8")
        self.assertNotIn(self.secret, raw_state)

    def test_restore_matches_snapshot_and_safety_preserves_changes(self):
        env = self._quick_worktree("restore")
        wt = env["worktree"]
        (wt / "README.md").write_text(
            "snapshot version\n", encoding="utf-8")
        (wt / "keep.txt").unlink()
        (wt / "new_file.txt").write_text("from snapshot\n", encoding="utf-8")
        (wt / "scratch.txt").write_text(
            "snapshot scratch\n", encoding="utf-8")
        (wt / "ignored.log").write_text(
            "ignore me\n", encoding="utf-8")
        status, created = self._create_checkpoint(
            env["runId"], label="restore target")
        self.assertEqual(status, 201, created)
        cp = created["checkpoint"]
        target_tree = git(
            wt, "rev-parse", cp["commit"] + "^{tree}").stdout.strip()
        expected_snapshot = tree_files(wt)
        expected_snapshot.pop("ignored.log", None)

        # 快照后的改动必须由 safety 检查点保存。
        (wt / "README.md").write_text("after snapshot\n", encoding="utf-8")
        (wt / "new_file.txt").unlink()
        (wt / "scratch.txt").write_text("changed scratch\n", encoding="utf-8")
        (wt / "after-only.txt").write_text(
            "must be saved\n", encoding="utf-8")
        (wt / "ignored.log").write_text(
            "ignored survives\n", encoding="utf-8")
        outside = self.root / ("outside-" + secrets.token_hex(4))
        outside.mkdir()
        victim = outside / "victim.txt"
        victim.write_text("do not delete outside\n", encoding="utf-8")
        escape_link = wt / "escape-link"
        escape_link.symlink_to(outside, target_is_directory=True)

        expected_pre_restore = tree_files(wt)
        expected_pre_restore.pop("ignored.log", None)

        status, restored_payload = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], cp["id"]), "POST", {})
        self.assertEqual(status, 200, restored_payload)
        self.assertEqual(restored_payload["restored"]["id"], cp["id"])
        self.assertTrue(restored_payload["restored"]["restoredAt"])
        self.assertEqual(restored_payload["head"], env["head"])
        safety = restored_payload["safetyCheckpoint"]
        self.assertIsNotNone(safety)
        self.assertEqual(safety["kind"], "safety")
        self.assertEqual(safety["label"], "恢复前自动保存")
        self.assertEqual(safety["runId"], env["runId"])
        self.assertNotEqual(safety["commit"], cp["commit"])

        self.assertEqual(git(wt, "rev-parse", "HEAD").stdout.strip(),
                         env["head"])
        self.assertEqual(
            git(wt, "symbolic-ref", "--short", "HEAD").stdout.strip(),
            env["branch"])
        self.assertEqual(git(wt, "write-tree").stdout.strip(), target_tree)
        self.assertEqual(git(wt, "diff", "--quiet", "--",
                             check=False).returncode, 0)
        visible = tree_files(wt)
        visible.pop("ignored.log", None)
        self.assertEqual(visible, expected_snapshot)
        self.assertEqual(
            (wt / "ignored.log").read_text(encoding="utf-8"),
            "ignored survives\n")
        self.assertTrue((wt / ".git").exists())
        self.assertTrue(wt.is_dir())
        self.assertEqual(
            git(wt, "rev-parse", "--is-inside-work-tree").stdout.strip(),
            "true")
        self.assertTrue(victim.exists())
        self.assertEqual(
            victim.read_text(encoding="utf-8"),
            "do not delete outside\n")
        self.assertFalse((wt / "after-only.txt").exists())
        self.assertFalse(escape_link.exists())
        self.assertEqual(
            git(wt, "ls-files", "--others", "--exclude-standard").stdout,
            "")
        status, after_restore_list = self._request(
            "/orchestration/runs/%s/checkpoints" % env["runId"])
        self.assertEqual(status, 200, after_restore_list)
        restored_row = next(
            row for row in after_restore_list["checkpoints"]
            if row["id"] == cp["id"])
        self.assertEqual(
            restored_row["restoredAt"],
            restored_payload["restored"]["restoredAt"])

        # 当前状态已与检查点一致时不应重复生成 safety。
        status, again = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], cp["id"]), "POST", {})
        self.assertEqual(status, 200, again)
        self.assertIsNone(again["safetyCheckpoint"])
        self.assertEqual(again["head"], env["head"])

        # 从 safety 再恢复，确认恢复前改动与新增文件没有丢失。
        status, recovered = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], safety["id"]), "POST", {})
        self.assertEqual(status, 200, recovered)
        self.assertEqual(recovered["restored"]["id"], safety["id"])
        self.assertIsNotNone(recovered["safetyCheckpoint"])
        visible = tree_files(wt)
        visible.pop("ignored.log", None)
        self.assertEqual(visible, expected_pre_restore)
        self.assertEqual(
            (wt / "README.md").read_text(encoding="utf-8"),
            "after snapshot\n")
        self.assertEqual(
            (wt / "after-only.txt").read_text(encoding="utf-8"),
            "must be saved\n")
        self.assertFalse((wt / "new_file.txt").exists())
        self.assertEqual(
            (wt / "ignored.log").read_text(encoding="utf-8"),
            "ignored survives\n")
        self.assertTrue(victim.exists())
        self.assertEqual(git(wt, "rev-parse", "HEAD").stdout.strip(),
                         env["head"])
        self.assertEqual(
            git(wt, "symbolic-ref", "--short", "HEAD").stdout.strip(),
            env["branch"])

    def test_list_labels_delete_html_safety_and_audit(self):
        env = self._quick_worktree("labels")
        status, initial = self._request(
            "/orchestration/runs/%s/checkpoints" % env["runId"])
        self.assertEqual(status, 200, initial)
        self.assertEqual(initial["runId"], env["runId"])
        self.assertEqual(initial["checkpoints"], [])
        self.assertEqual(
            initial["limits"], {"max": 30, "labelMax": 120})
        self.assertEqual(initial["audit"], [])

        status, default_cp = self._create_checkpoint(env["runId"])
        self.assertEqual(status, 201, default_cp)
        self.assertEqual(
            default_cp["checkpoint"]["label"], "手动检查点")

        html_label = "  Review <script>alert(1)</script>  "
        status, raw_status, raw_body = self._request_raw(
            "/orchestration/runs/%s/checkpoints" % env["runId"],
            "POST", {"label": html_label})
        self.assertEqual(status, 201, raw_body)
        self.assertIn("application/json",
                      raw_status.get("Content-Type", "").lower())
        html_cp = json.loads(raw_body)["checkpoint"]
        self.assertEqual(
            html_cp["label"], "Review <script>alert(1)</script>")
        self.assertEqual(
            git(env["worktree"], "log", "-1", "--format=%B",
                html_cp["commit"]).stdout.strip(),
            "agent-office checkpoint manual")

        status, blank_cp = self._create_checkpoint(
            env["runId"], label="   ")
        self.assertEqual(status, 201, blank_cp)
        self.assertEqual(blank_cp["checkpoint"]["label"], "手动检查点")

        status, too_long = self._create_checkpoint(
            env["runId"], label="x" * 121)
        self.assertEqual(status, 400, too_long)
        self.assertEqual(too_long["code"], "bad_label")
        status, bad_type = self._create_checkpoint(
            env["runId"], body={"label": 123})
        self.assertEqual(status, 400, bad_type)
        self.assertEqual(bad_type["code"], "bad_label")

        status, listing = self._request(
            "/orchestration/runs/%s/checkpoints" % env["runId"])
        self.assertEqual(status, 200, listing)
        self.assertEqual(len(listing["checkpoints"]), 3)
        self.assertEqual(
            listing["limits"], {"max": 30, "labelMax": 120})
        labels = [row["label"] for row in listing["checkpoints"]]
        self.assertEqual(labels[0], "手动检查点")
        self.assertEqual(labels[1], html_cp["label"])
        self.assertEqual(labels[2], "手动检查点")
        self.assertTrue(all(
            set(row) >= {
                "id", "runId", "label", "kind", "createdAt", "head",
                "commit", "branch", "fileCount", "files", "restoredAt"}
            for row in listing["checkpoints"]))
        actions = [entry["action"] for entry in listing["audit"]]
        self.assertEqual(actions, ["create", "create", "create"])

        status, deleted = self._request(
            "/orchestration/runs/%s/checkpoints/%s" % (
                env["runId"], html_cp["id"]), "DELETE")
        self.assertEqual(status, 200, deleted)
        self.assertEqual(deleted, {"deleted": True})
        self.assertNotEqual(
            git(env["worktree"], "rev-parse", "--verify",
                html_cp["ref"], check=False).returncode, 0)
        status, again = self._request(
            "/orchestration/runs/%s/checkpoints/%s" % (
                env["runId"], html_cp["id"]), "DELETE")
        self.assertEqual(status, 404, again)
        self.assertEqual(again["code"], "not_found")
        status, after_delete = self._request(
            "/orchestration/runs/%s/checkpoints" % env["runId"])
        self.assertEqual(status, 200, after_delete)
        self.assertEqual(len(after_delete["checkpoints"]), 2)
        self.assertEqual(after_delete["audit"][-1]["action"], "delete")

    def test_unknown_run_no_worktree_non_git_and_no_head(self):
        for method, path in (
                ("GET", "/orchestration/runs/run-missing/checkpoints"),
                ("POST", "/orchestration/runs/run-missing/checkpoints"),
                ("POST",
                 "/orchestration/runs/run-missing/checkpoints/"
                 "cp-missing/restore"),
                ("DELETE",
                 "/orchestration/runs/run-missing/checkpoints/cp-missing")):
            status, payload = self._request(
                path, method, {} if method != "GET" else None)
            self.assertEqual(status, 404, (method, path, payload))
            self.assertEqual(payload["code"], "not_found")

        repo = self._make_repo("no-worktree")
        workspace = self._create_workspace(repo)
        run = self._create_run(workspace["id"])
        status, listing = self._request(
            "/orchestration/runs/%s/checkpoints" % run["id"])
        self.assertEqual(status, 200, listing)
        self.assertEqual(listing["checkpoints"], [])
        status, unavailable = self._create_checkpoint(run["id"])
        self.assertEqual(status, 409, unavailable)
        self.assertEqual(unavailable["code"], "worktree_unavailable")
        status, missing_cp = self._request(
            "/orchestration/runs/%s/checkpoints/cp-missing/restore" % (
                run["id"]), "POST", {})
        self.assertEqual(status, 404, missing_cp)
        self.assertEqual(missing_cp["code"], "not_found")

        folder = self.root / ("folder-" + secrets.token_hex(4))
        folder.mkdir()
        (folder / "note.txt").write_text("folder\n", encoding="utf-8")
        folder_ws = self._create_workspace(folder, project_mode="folder")
        folder_run = self._create_run(folder_ws["id"], agentCmd="true")
        _, folder_dispatch = self._dispatch_task(folder_run["id"])
        folder_settled = self._wait_dispatch(
            folder_run["id"], folder_dispatch["id"])
        self.assertIn(
            folder_settled.get("status"),
            ("completed", "failed", "stopped"))
        status, non_git = self._create_checkpoint(folder_run["id"])
        self.assertEqual(status, 409, non_git)
        self.assertEqual(non_git["code"], "worktree_unavailable")

        no_head_env = self._quick_worktree("no-head")
        git(no_head_env["worktree"], "update-ref", "-d", "HEAD")
        status, no_head = self._create_checkpoint(no_head_env["runId"])
        self.assertEqual(status, 409, no_head)
        self.assertEqual(no_head["code"], "worktree_unavailable")
        self.assertIn("HEAD", no_head["error"])
        with OPENER.open(self.base + "/health", timeout=2) as response:
            self.assertEqual(response.status, 200)

    def test_path_and_id_traversal_rejected(self):
        env = self._quick_worktree("path-ids")
        status, created = self._create_checkpoint(env["runId"])
        self.assertEqual(status, 201, created)
        cp_id = created["checkpoint"]["id"]
        for method, path, body in (
                ("GET",
                 "/orchestration/runs/..%2F..%2Fsecret/checkpoints", None),
                ("POST",
                 "/orchestration/runs/..%2F..%2Fsecret/checkpoints", {}),
                ("POST",
                 "/orchestration/runs/%s/checkpoints/"
                 "..%%2F..%%2Fescape/restore" % env["runId"], {}),
                ("DELETE",
                 "/orchestration/runs/%s/checkpoints/"
                 "..%%2F..%%2Fescape" % env["runId"], None)):
            status, payload = self._request(path, method, body)
            self.assertEqual(status, 400, (method, path, payload))
            self.assertEqual(payload["code"], "bad_id")
        status, unknown = self._request(
            "/orchestration/runs/%s/checkpoints/cp-unknown/restore" % (
                env["runId"]), "POST", {})
        self.assertEqual(status, 404, unknown)
        self.assertEqual(unknown["code"], "not_found")
        self.assertEqual(
            git(env["worktree"], "rev-parse", "--verify",
                created["checkpoint"]["ref"], check=False).returncode, 0)

    def test_run_busy_rejects_create_and_restore_during_active_workers(self):
        repo = self._make_repo("busy")
        workspace = self._create_workspace(repo)
        run = self._create_run(workspace["id"], agentCmd="sleep 15")
        _, active_dispatch = self._dispatch_task(
            run["id"], {"agentCmd": "sleep 15"})

        status, busy_create = self._create_checkpoint(run["id"])
        self.assertEqual(status, 409, busy_create)
        self.assertEqual(busy_create["code"], "run_busy")
        self.assertTrue(
            (busy_create.get("details") or {}).get("reason", "")
            .startswith("active_dispatch"))

        stopped = self._stop_dispatch(active_dispatch["id"], run["id"])
        self.assertEqual(stopped.get("status"), "stopped", stopped)
        status, created = self._create_checkpoint(run["id"])
        self.assertEqual(status, 201, created)
        cp_id = created["checkpoint"]["id"]

        _, second_dispatch = self._dispatch_task(
            run["id"], {"agentCmd": "sleep 15"}, title="Second")
        status, busy_restore = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                run["id"], cp_id), "POST", {})
        self.assertEqual(status, 409, busy_restore)
        self.assertEqual(busy_restore["code"], "run_busy")
        self.assertTrue(
            (busy_restore.get("details") or {}).get("reason", "")
            .startswith("active_dispatch"))
        stopped_second = self._stop_dispatch(
            second_dispatch["id"], run["id"])
        self.assertEqual(stopped_second.get("status"), "stopped")

        _, failed_dispatch = self._dispatch_task(
            run["id"], {"agentCmd": "printf 'boom\\n' >&2; exit 3"},
            title="Fails")
        failed = self._wait_dispatch(
            run["id"], failed_dispatch["id"])
        self.assertEqual(failed.get("status"), "failed", failed)
        status, after_failed = self._create_checkpoint(
            run["id"], label="after failed")
        self.assertEqual(status, 201, after_failed)
        self.assertEqual(after_failed["checkpoint"]["kind"], "manual")
        self.assertNotEqual(
            after_failed["checkpoint"]["id"], cp_id)

    def test_run_busy_during_coordinator_turn(self):
        repo = self._make_repo("coordinator")
        workspace = self._create_workspace(repo)
        marker = self.root / ("coord-marker-" + secrets.token_hex(4))
        script = self.root / ("coord-script-" + secrets.token_hex(4) + ".py")
        script.write_text(
            "import pathlib, sys, time\n"
            "pathlib.Path(sys.argv[1]).write_text("
            "str(time.time_ns()), encoding='utf-8')\n"
            "time.sleep(2)\n",
            encoding="utf-8")
        coordinator_cmd = "%s %s %s" % (
            shlex.quote(sys.executable),
            shlex.quote(str(script)),
            shlex.quote(str(marker)))
        run = self._create_run(
            workspace["id"],
            objective="coordinator checkpoint busy",
            coordinatorCmd=coordinator_cmd,
            agentCmd="true",
            autoReleaseSeconds=3600)
        run_id = run["id"]

        wait_until(marker.exists, timeout=10, message="coordinator start")

        def coordinator_active():
            status, snap = self._request(
                "/orchestration/runs/%s" % run_id)
            self.assertEqual(status, 200, snap)
            row = snap.get("run") or {}
            return row if (
                row.get("coordinatorSessionActive") or
                row.get("coordinatorStatus") in ("working", "waking")
            ) else None

        wait_until(coordinator_active, timeout=10,
                   message="coordinator active")
        status, busy_create = self._create_checkpoint(run_id)
        self.assertEqual(status, 409, busy_create)
        self.assertEqual(busy_create["code"], "run_busy")
        self.assertEqual(
            (busy_create.get("details") or {}).get("reason"),
            "active_coordinator")

        def coordinator_idle():
            status, snap = self._request(
                "/orchestration/runs/%s" % run_id)
            self.assertEqual(status, 200, snap)
            row = snap.get("run") or {}
            return row if (
                not row.get("coordinatorSessionActive") and
                row.get("coordinatorStatus") not in ("working", "waking")
            ) else None

        wait_until(coordinator_idle, timeout=15,
                   message="first coordinator turn")
        first_marker = marker.read_text(encoding="utf-8")
        status, paused = self._request(
            "/orchestration/runs/%s/pause" % run_id, "POST", {})
        self.assertEqual(status, 200, paused)
        _, started = self._dispatch_task(
            run_id, {"agentCmd": "true"})
        self._wait_dispatch(run_id, started["id"])
        status, created = self._create_checkpoint(
            run_id, label="between turns")
        self.assertEqual(status, 201, created)
        cp_id = created["checkpoint"]["id"]

        status, resumed = self._request(
            "/orchestration/runs/%s/start" % run_id, "POST", {})
        self.assertEqual(status, 200, resumed)

        def second_turn_started():
            if not marker.exists():
                return False
            if marker.read_text(encoding="utf-8") == first_marker:
                return False
            return coordinator_active()

        wait_until(second_turn_started, timeout=10,
                   message="second coordinator turn")
        status, busy_restore = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                run_id, cp_id), "POST", {})
        self.assertEqual(status, 409, busy_restore)
        self.assertEqual(busy_restore["code"], "run_busy")
        self.assertEqual(
            (busy_restore.get("details") or {}).get("reason"),
            "active_coordinator")
        wait_until(coordinator_idle, timeout=15,
                   message="second coordinator turn")
        status, after_idle = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                run_id, cp_id), "POST", {})
        self.assertEqual(status, 200, after_idle)
        self._request(
            "/orchestration/runs/%s/pause" % run_id, "POST", {})
        self._request(
            "/orchestration/runs/%s" % run_id, "DELETE")

    def test_worktree_shared_rejects_restore_until_other_run_settles(self):
        env = self._quick_worktree("shared")
        status, created = self._create_checkpoint(
            env["runId"], label="shared target")
        self.assertEqual(status, 201, created)
        cp = created["checkpoint"]

        other_run = self._create_run(
            env["workspace"]["id"], agentCmd="sleep 15")
        _, other_dispatch = self._dispatch_task(
            other_run["id"], {
                "agentCmd": "sleep 15",
                "worktreeMode": "reuse",
                "worktree": str(env["worktree"]),
            }, title="Share worktree")
        self.assertEqual(
            Path(other_dispatch.get("worktree") or "").resolve(),
            env["worktree"].resolve())

        status, shared = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], cp["id"]), "POST", {})
        self.assertEqual(status, 409, shared)
        self.assertEqual(shared["code"], "worktree_shared")

        stopped = self._stop_dispatch(
            other_dispatch["id"], other_run["id"])
        self.assertEqual(stopped.get("status"), "stopped")
        status, restored = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], cp["id"]), "POST", {})
        self.assertEqual(status, 200, restored)
        self.assertEqual(restored["restored"]["id"], cp["id"])

    def test_missing_ref_or_mismatched_commit_rejected(self):
        env = self._quick_worktree("missing")
        wt = env["worktree"]
        (wt / "README.md").write_text("saved\n", encoding="utf-8")
        status, created = self._create_checkpoint(env["runId"])
        self.assertEqual(status, 201, created)
        cp = created["checkpoint"]
        git(wt, "update-ref", "-d", cp["ref"])
        status, missing = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], cp["id"]), "POST", {})
        self.assertEqual(status, 409, missing)
        self.assertEqual(missing["code"], "checkpoint_missing")
        self.assertEqual(
            (wt / "README.md").read_text(encoding="utf-8"), "saved\n")

        git(wt, "update-ref", cp["ref"], cp["head"])
        status, mismatch = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], cp["id"]), "POST", {})
        self.assertEqual(status, 409, mismatch)
        self.assertEqual(mismatch["code"], "checkpoint_missing")
        status, deleted = self._request(
            "/orchestration/runs/%s/checkpoints/%s" % (
                env["runId"], cp["id"]), "DELETE")
        self.assertEqual(status, 200, deleted)

    def test_restore_creates_safety_on_head_difference(self):
        env = self._quick_worktree("head-diff")
        wt = env["worktree"]
        (wt / "README.md").write_text(
            "checkpoint content\n", encoding="utf-8")
        status, created = self._create_checkpoint(env["runId"])
        self.assertEqual(status, 201, created)
        cp = created["checkpoint"]
        target_tree = git(
            wt, "rev-parse", cp["commit"] + "^{tree}").stdout.strip()
        git(wt, "add", "README.md")
        git(wt, "-c", "user.name=Checkpoint Test",
            "-c", "user.email=checkpoint@example.test",
            "commit", "-qm", "move head")
        moved_head = git(wt, "rev-parse", "HEAD").stdout.strip()
        self.assertNotEqual(moved_head, cp["head"])
        self.assertEqual(git(wt, "write-tree").stdout.strip(), target_tree)

        status, restored = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], cp["id"]), "POST", {})
        self.assertEqual(status, 200, restored)
        self.assertIsNotNone(restored["safetyCheckpoint"])
        self.assertEqual(restored["head"], moved_head)
        self.assertEqual(git(wt, "rev-parse", "HEAD").stdout.strip(),
                         moved_head)
        self.assertEqual(
            git(wt, "symbolic-ref", "--short", "HEAD").stdout.strip(),
            env["branch"])
        self.assertEqual(git(wt, "write-tree").stdout.strip(), target_tree)
        self.assertEqual(
            git(wt, "diff", "--quiet", "--", check=False).returncode, 0)

    def test_restore_refuses_ignored_file_tree_conflict(self):
        env = self._quick_worktree("ignore-conflict")
        wt = env["worktree"]
        (wt / ".gitignore").write_text(
            "ignored.log\nconflict/secret.log\n", encoding="utf-8")
        (wt / "conflict").write_text("target file\n", encoding="utf-8")
        status, created = self._create_checkpoint(
            env["runId"], label="file target")
        self.assertEqual(status, 201, created)
        cp = created["checkpoint"]

        (wt / "conflict").unlink()
        (wt / "conflict").mkdir()
        secret = wt / "conflict" / "secret.log"
        secret.write_text("precious ignored\n", encoding="utf-8")
        status, blocked = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], cp["id"]), "POST", {})
        self.assertEqual(status, 409, blocked)
        self.assertEqual(blocked["code"], "worktree_conflict")
        self.assertTrue(secret.exists())
        self.assertEqual(
            secret.read_text(encoding="utf-8"), "precious ignored\n")
        self.assertEqual(git(wt, "rev-parse", "HEAD").stdout.strip(),
                         env["head"])
        status, listing = self._request(
            "/orchestration/runs/%s/checkpoints" % env["runId"])
        self.assertEqual(status, 200, listing)
        self.assertEqual(len(listing["checkpoints"]), 1)
        self.assertEqual(
            listing["checkpoints"][0]["id"], cp["id"])

    def test_more_than_30_checkpoints_prunes_oldest_and_keeps_audit(self):
        env = self._quick_worktree("prune")
        wt = env["worktree"]
        created = []
        for index in range(31):
            status, payload = self._create_checkpoint(
                env["runId"], label="cp-%02d" % index)
            self.assertEqual(status, 201, payload)
            created.append(payload["checkpoint"])

        status, listing = self._request(
            "/orchestration/runs/%s/checkpoints" % env["runId"])
        self.assertEqual(status, 200, listing)
        self.assertEqual(len(listing["checkpoints"]), 30)
        self.assertEqual(listing["checkpoints"][0]["label"], "cp-30")
        self.assertEqual(listing["checkpoints"][-1]["label"], "cp-01")
        self.assertNotIn(
            created[0]["id"],
            [row["id"] for row in listing["checkpoints"]])
        self.assertNotEqual(
            git(wt, "rev-parse", "--verify",
                created[0]["ref"], check=False).returncode, 0)
        self.assertEqual(
            git(wt, "rev-parse", "--verify",
                created[-1]["ref"]).stdout.strip(),
            created[-1]["commit"])

        state = self._checkpoint_state()
        rows = [
            row for row in state["checkpoints"]
            if row["runId"] == env["runId"]
        ]
        self.assertEqual(len(rows), 30)
        audit = [
            row for row in state["audit"]
            if row["runId"] == env["runId"]
        ]
        self.assertEqual(
            sum(1 for row in audit if row["action"] == "create"), 31)
        self.assertEqual(
            sum(1 for row in audit if row["action"] == "prune"), 1)
        pruned = next(row for row in audit if row["action"] == "prune")
        self.assertEqual(pruned["checkpointId"], created[0]["id"])
        self.assertEqual(stat.S_IMODE(
            (self.state / "checkpoints.json").stat().st_mode), 0o600)

        # 恢复最旧保留检查点时，safety 裁剪不能删掉正在恢复的目标。
        (wt / "README.md").write_text("before protected restore\n",
                                      encoding="utf-8")
        status, protected = self._request(
            "/orchestration/runs/%s/checkpoints/%s/restore" % (
                env["runId"], created[1]["id"]), "POST", {})
        self.assertEqual(status, 200, protected)
        self.assertIsNotNone(protected["safetyCheckpoint"])
        status, after_protected = self._request(
            "/orchestration/runs/%s/checkpoints" % env["runId"])
        self.assertEqual(status, 200, after_protected)
        ids_after = [row["id"] for row in after_protected["checkpoints"]]
        self.assertEqual(len(ids_after), 30)
        self.assertIn(created[1]["id"], ids_after)
        self.assertIn(protected["safetyCheckpoint"]["id"], ids_after)
        self.assertNotIn(created[2]["id"], ids_after)
        self.assertEqual(
            git(wt, "rev-parse", "--verify", created[1]["ref"]).stdout.strip(),
            created[1]["commit"])
        self.assertNotEqual(
            git(wt, "rev-parse", "--verify",
                created[2]["ref"], check=False).returncode, 0)

    def test_secret_env_not_leaked_to_checkpoint_state_or_errors(self):
        env = self._quick_worktree("secrets")
        status, created = self._create_checkpoint(
            env["runId"], label="secret check")
        self.assertEqual(status, 201, created)
        status, raw_status, raw_body = self._request_raw(
            "/orchestration/runs/%s/checkpoints" % env["runId"])
        self.assertEqual(status, 200, raw_body)
        self.assertNotIn(self.secret, raw_body)
        self.assertNotIn(
            self.secret,
            (self.state / "checkpoints.json").read_text(encoding="utf-8"))
        status, error = self._create_checkpoint(
            env["runId"], label="x" * 121)
        self.assertEqual(status, 400)
        self.assertNotIn(self.secret, json.dumps(error))
        self.assertNotIn(self.secret, raw_status.get("Content-Type", ""))


class CheckpointStoreUnitTest(unittest.TestCase):
    def test_label_id_validation_redaction_and_bounded_audit(self):
        with tempfile.TemporaryDirectory(prefix="ao-checkpoint-unit-") as tmp:
            state = Path(tmp) / "state"
            state.mkdir()
            store = checkpoints.CheckpointStore(
                state, audit_limit=3)
            self.assertEqual(
                checkpoints._validate_label(None), "手动检查点")
            self.assertEqual(
                checkpoints._validate_label("  标签  "), "标签")
            self.assertEqual(
                checkpoints._validate_label("   "), "手动检查点")
            with self.assertRaises(checkpoints.CheckpointError) as raised:
                checkpoints._validate_label("x" * 121)
            self.assertEqual(raised.exception.code, "bad_label")
            for bad in ("../escape", "run/bad", ".hidden", "", "a b"):
                with self.assertRaises(checkpoints.CheckpointError) as exc:
                    checkpoints._validate_id(bad, "runId")
                self.assertEqual(exc.exception.code, "bad_id")
            secret_source = "Bearer sk-unit-secret-123456"
            for index in range(5):
                store._append_audit_locked(
                    "create", "run-unit", "cp-%d" % index,
                    kind="manual", source=secret_source)
            self.assertEqual(len(store.data["audit"]), 3)
            self.assertEqual(
                [row["checkpointId"] for row in store.data["audit"]],
                ["cp-2", "cp-3", "cp-4"])
            for row in store.data["audit"]:
                self.assertNotIn("sk-unit-secret-123456", row["source"])
            store._save()
            raw = (state / "checkpoints.json").read_text(encoding="utf-8")
            self.assertNotIn("sk-unit-secret-123456", raw)
            self.assertEqual(stat.S_IMODE(
                (state / "checkpoints.json").stat().st_mode), 0o600)

    def test_untracked_cleanup_does_not_follow_symlink_or_touch_git(self):
        with tempfile.TemporaryDirectory(prefix="ao-checkpoint-links-") as tmp:
            root = Path(tmp)
            state = root / "state"
            state.mkdir()
            worktree = root / "worktree"
            worktree.mkdir()
            outside = root / "outside"
            outside.mkdir()
            victim = outside / "victim.txt"
            victim.write_text("outside\n", encoding="utf-8")
            (worktree / "escape").symlink_to(
                outside, target_is_directory=True)
            link = worktree / "link.txt"
            link.symlink_to(victim)
            nested = worktree / "nested"
            (nested / ".git").mkdir(parents=True)
            nested_file = nested / "data.txt"
            nested_file.write_text("nested\n", encoding="utf-8")
            store = checkpoints.CheckpointStore(state)

            self.assertFalse(
                store._unlink_path_no_follow(
                    worktree, "escape/victim.txt"))
            self.assertTrue(victim.exists())
            self.assertTrue(
                store._unlink_path_no_follow(worktree, "link.txt"))
            self.assertFalse(link.exists())
            self.assertTrue(victim.exists())
            self.assertFalse(
                store._unlink_path_no_follow(
                    worktree, "nested/data.txt"))
            self.assertTrue(nested_file.exists())
            self.assertFalse(
                store._unlink_path_no_follow(
                    worktree, "../outside/victim.txt"))
            self.assertFalse(
                store._unlink_path_no_follow(
                    worktree, ".git/config"))
            self.assertTrue(victim.exists())


if __name__ == "__main__":
    unittest.main()
