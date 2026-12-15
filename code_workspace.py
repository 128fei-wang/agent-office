#!/usr/bin/env python3
"""Local Git worktree control plane for coding agents.

This is the bridge-side layer behind the Code Workspace panel. It owns three
things that the existing mission runner intentionally does not:

1. register a local Git repository as a workspace;
2. create one linked worktree per run and launch ``runner.py`` there;
3. expose a review surface for the collected diff, tests, commit, push and PR.

The runner remains the authority for evidence, test gates, receipt hashes and
the worktree freeze. This module only orchestrates it and stores the small
amount of UI metadata that is not part of the run evidence (prompt, command,
permission choice and push/PR state).

All paths are local. No repository content is sent anywhere by this module.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

import agentdb

try:
    import local_agents
except Exception:  # local agent detection is optional
    local_agents = None


class CodeWorkspaceError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400):
        super().__init__(message)
        self.code = code
        self.status = status


PERMISSION_MODES = ("supervised", "auto-edits", "auto", "full")
DEFAULT_PERMISSION_MODE = "auto-edits"


def _validate_permission_mode(value):
    if not isinstance(value, str) or value not in PERMISSION_MODES:
        raise CodeWorkspaceError(
            "permissionMode must be one of: " + ", ".join(PERMISSION_MODES),
            "bad_permission_mode", 400)
    return value


def _effective_permission_mode(run):
    value = run.get("permissionMode") if isinstance(run, dict) else None
    if isinstance(value, str) and value in PERMISSION_MODES:
        return value
    return DEFAULT_PERMISSION_MODE


def _now():
    return agentdb.now_iso()


def _text(value, limit=2000):
    return str(value or "").strip()[:limit]


def _safe_ref(value):
    ref = _text(value, 200)
    if not ref:
        return ""
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/@{}~^:+-]*", ref):
        raise CodeWorkspaceError("base must be a Git branch, tag or commit", "bad_base", 400)
    return ref


def _safe_remote(value):
    remote = _text(value or "origin", 80)
    if not re.fullmatch(r"[A-Za-z0-9._-]+", remote):
        raise CodeWorkspaceError("remote name is invalid", "bad_remote", 400)
    return remote


def _compose_prompt(prompt, feedback="", comments=None, limit=12000):
    """Build a continuation prompt without truncating the reviewer's feedback.

    ``start_run`` caps prompts at 12 KB. Appending feedback first and slicing
    afterwards would silently drop it for long task briefs, so reserve the
    tail budget up front and trim the old prompt instead.
    """
    base = _text(prompt, limit)
    feedback = _text(feedback, 6000)
    notes = []
    for comment in (comments or [])[:40]:
        if not isinstance(comment, dict):
            continue
        body = _text(comment.get("body"), 2000)
        if not body:
            continue
        notes.append("- %s:%s (%s): %s" % (
            _text(comment.get("file"), 300), comment.get("line") or 0,
            "old" if comment.get("side") == "old" else "new", body))
    tail = ""
    if feedback:
        tail += "\n\nReview feedback:\n" + feedback
    if notes:
        tail += "\n\nInline review comments:\n" + "\n".join(notes)
    if not tail:
        return base[:limit]
    if len(tail) >= limit:
        # Feedback is first in the tail, so truncation keeps the actionable
        # review request and only drops older inline comments.
        return tail[:limit]
    return base[:limit - len(tail)] + tail


class CodeWorkspaceStore:
    """Persistent workspace metadata plus a thin lifecycle over runner.py."""

    def __init__(self, state_dir, runner_path=None):
        self.state_dir = Path(state_dir).expanduser()
        self.file = self.state_dir / "code-workspaces.json"
        self.root = self.state_dir / "code"
        self.runner_path = Path(runner_path) if runner_path else (
            Path(__file__).resolve().parent / "runner.py")
        self.lock = threading.RLock()
        self._save_version = 0
        self.data = self._load()

    # ---------------------------------------------------------------- storage

    def _load(self):
        try:
            raw = json.loads(self.file.read_text("utf-8"))
            if isinstance(raw, dict):
                workspaces = raw.get("workspaces")
                runs = raw.get("runs")
                return {
                    "version": 1,
                    "workspaces": workspaces if isinstance(workspaces, list) else [],
                    "runs": runs if isinstance(runs, list) else [],
                }
        except (OSError, ValueError):
            pass
        return {"version": 1, "workspaces": [], "runs": []}

    def _save(self):
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.lock:
            self._save_version += 1
            version = self._save_version
            payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(self.state_dir), prefix=".code-workspaces-", suffix=".json")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            with self.lock:
                if version != self._save_version:
                    os.unlink(tmp_name)
                    return
                os.replace(tmp_name, self.file)
            try:
                os.chmod(self.file, 0o600)
            except OSError:
                pass
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    def _find_workspace(self, workspace_id):
        for row in self.data["workspaces"]:
            if row.get("id") == workspace_id:
                return row
        return None

    def _find_run(self, run_id):
        for row in self.data["runs"]:
            if row.get("id") == run_id:
                return row
        return None

    # ------------------------------------------------------------------- git

    def _git(self, cwd, *args, timeout=30):
        try:
            return subprocess.run(
                ["git", "-C", str(cwd), *args], capture_output=True, text=True,
                timeout=timeout)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise CodeWorkspaceError("git failed: " + str(exc)[:200], "git_failed", 500)

    def _repo_toplevel(self, path):
        raw = Path(str(path or "")).expanduser()
        if not raw.is_absolute():
            raise CodeWorkspaceError("repository path must be absolute", "bad_path", 400)
        if not raw.is_dir():
            raise CodeWorkspaceError("repository path does not exist", "bad_path", 404)
        result = self._git(raw, "rev-parse", "--show-toplevel")
        if result.returncode != 0:
            raise CodeWorkspaceError("path is not a Git repository", "not_git", 400)
        top = result.stdout.strip()
        if not top:
            raise CodeWorkspaceError("could not resolve the repository root", "not_git", 400)
        return Path(top).resolve()

    def _resolve_base(self, repo, base):
        ref = _safe_ref(base) or "HEAD"
        result = self._git(repo, "rev-parse", "--verify", ref + "^{commit}")
        if result.returncode != 0:
            raise CodeWorkspaceError("base ref not found: " + ref, "bad_base", 409)
        return result.stdout.strip()

    # ------------------------------------------------------------- workspaces

    def list_workspaces(self):
        with self.lock:
            runs = self.data["runs"]
            out = []
            for workspace in self.data["workspaces"]:
                related = [r for r in runs if r.get("workspaceId") == workspace.get("id")]
                last = max((r.get("createdAt") or "" for r in related), default="")
                out.append(self._public_workspace(workspace, len(related), last))
            out.sort(key=lambda item: item.get("lastRunAt") or item.get("createdAt") or "",
                     reverse=True)
            return out

    def add_workspace(self, path, name=""):
        repo = self._repo_toplevel(path)
        with self.lock:
            for row in self.data["workspaces"]:
                if Path(row.get("path") or "").resolve() == repo:
                    return self._public_workspace(
                        row,
                        sum(1 for r in self.data["runs"] if r.get("workspaceId") == row["id"]),
                        max((r.get("createdAt") or "" for r in self.data["runs"]
                             if r.get("workspaceId") == row["id"]), default=""))
            branch = self._git(repo, "symbolic-ref", "--short", "-q", "HEAD").stdout.strip()
            remote = self._git(repo, "remote").stdout.splitlines()
            row = {
                "id": "ws-" + uuid.uuid4().hex[:10],
                "name": _text(name, 80) or repo.name or "Repository",
                "path": str(repo),
                "base": branch or "HEAD",
                "remote": remote[0] if remote else "origin",
                "createdAt": _now(),
                "updatedAt": _now(),
            }
            self.data["workspaces"].append(row)
            self._save()
            return self._public_workspace(row, 0, "")

    def _public_workspace(self, row, run_count=0, last_run_at=""):
        return {
            "id": row.get("id"),
            "name": row.get("name"),
            "path": row.get("path"),
            "base": row.get("base") or "HEAD",
            "remote": row.get("remote") or "origin",
            "createdAt": row.get("createdAt"),
            "updatedAt": row.get("updatedAt"),
            "runCount": run_count,
            "lastRunAt": last_run_at or "",
        }

    # ------------------------------------------------------------------ runs

    def list_runs(self, workspace_id=""):
        with self.lock:
            changed = False
            for row in self.data["runs"]:
                if not workspace_id or row.get("workspaceId") == workspace_id:
                    try:
                        changed = self._reconcile(row) or changed
                    except Exception:
                        pass
            if changed:
                self._save()
            rows = [
                self._public_run(row)
                for row in self.data["runs"]
                if not workspace_id or row.get("workspaceId") == workspace_id
            ]
            rows.sort(key=lambda row: row.get("createdAt") or "", reverse=True)
            return rows

    def start_run(self, workspace_id, body, auto_callback=None):
        body = body if isinstance(body, dict) else {}
        permission_mode = (
            _validate_permission_mode(body.get("permissionMode"))
            if "permissionMode" in body else DEFAULT_PERMISSION_MODE)
        with self.lock:
            workspace = self._find_workspace(workspace_id)
            if not workspace:
                raise CodeWorkspaceError("workspace not found", "not_found", 404)
            repo = Path(workspace["path"])
            if not repo.is_dir():
                raise CodeWorkspaceError("workspace repository is missing", "bad_path", 409)
            executor = "native" if str(body.get("executor") or "") == "native" else "cli"
            provider_id = _text(body.get("providerId") or "nvidia", 40)
            agent_cmd = _text(body.get("agentCmd"), 4000)
            if executor == "native":
                native = Path(__file__).resolve().parent / "native_coder.py"
                if not native.is_file():
                    raise CodeWorkspaceError("native coder is not installed", "native_missing", 503)
                agent_cmd = "%s %s --provider %s" % (
                    shlex.quote(sys.executable), shlex.quote(str(native)),
                    shlex.quote(provider_id))
            elif not agent_cmd:
                raise CodeWorkspaceError("agent command is required", "agent_missing", 400)
            if executor == "cli" and local_agents:
                rewrite = getattr(local_agents, "permission_command", None)
                if callable(rewrite):
                    agent_cmd = rewrite(agent_cmd, permission_mode)
            prompt = _text(body.get("prompt"), 12000)
            test_command = _text(body.get("testCommand"), 600)
            permission = "auto" if str(body.get("permission") or "") == "auto" else "review"
            base_commit = self._resolve_base(repo, body.get("base") or workspace.get("base"))
            timeout = body.get("timeout")
            try:
                timeout = max(30, min(3600, float(timeout or 1200)))
            except (TypeError, ValueError):
                timeout = 1200
            run_key = "cr-" + uuid.uuid4().hex[:10]
            branch = "ao/" + run_key
            worktree = self.root / "worktrees" / run_key
            log_path = self.root / "logs" / (run_key + ".log")
            agent_log = self.root / "logs" / (run_key + "-agent.log")
            worktree.parent.mkdir(parents=True, exist_ok=True)
            log_path.parent.mkdir(parents=True, exist_ok=True)
            created = self._git(repo, "worktree", "add", "-b", branch, str(worktree),
                                base_commit, timeout=60)
            if created.returncode != 0:
                raise CodeWorkspaceError(
                    "could not create worktree: " +
                    (created.stderr or created.stdout or "git worktree failed")[:400],
                    "worktree_failed", 409)
            runner_task = "code-" + run_key
            command = [
                sys.executable, str(self.runner_path),
                "--task-id", runner_task,
                "--mission-id", workspace["id"],
                "--worktree", str(worktree),
                "--base-commit", base_commit,
                "--agent-cmd", agent_cmd,
                "--output-log", str(agent_log),
                "--timeout", str(timeout),
            ]
            if test_command:
                command.extend(["--test-command", test_command])
            expected_paths = body.get("expectedPaths")
            if isinstance(expected_paths, list) and expected_paths:
                cleaned = [str(item)[:300] for item in expected_paths
                           if str(item).strip()][:50]
                if cleaned:
                    command.extend(["--expected-paths", json.dumps(cleaned)])
            if body.get("noTests"):
                command.append("--no-tests")
            run = {
                "id": run_key,
                "workspaceId": workspace_id,
                "branch": branch,
                "worktree": str(worktree),
                "baseCommit": base_commit,
                "runnerTaskId": runner_task,
                "runnerRunId": "",
                "status": "starting",
                "prompt": prompt,
                "agentCmd": agent_cmd,
                "testCommand": test_command,
                "executor": executor,
                "providerId": provider_id if executor == "native" else "",
                "permission": permission,
                "permissionMode": permission_mode,
                "missionId": _text(body.get("missionId"), 80),
                "taskId": _text(body.get("taskId"), 80),
                "parentRunId": _text(body.get("parentRunId"), 80),
                "feedback": _text(body.get("feedback"), 6000),
                "timeout": timeout,
                "pid": 0,
                "log": str(log_path),
                "agentLog": str(agent_log),
                "createdAt": _now(),
                "startedAt": _now(),
                "endedAt": "",
                "committedAt": "",
                "mergeCommit": "",
                "pushedAt": "",
                "pushConfirmedAt": "",
                "pushedRemote": "",
                "pushedBranch": "",
                "prUrl": "",
                "reviewReason": "",
                "failReason": "",
                "autoCommittedAt": "",
                "autoError": "",
            }
            self.data["runs"].append(run)
            self._save()
            env = os.environ.copy()
            if local_agents:
                # Finder/app launches often have a minimal PATH; make npm-
                # installed agents (Codex) able to find Node in their runtime.
                env["PATH"] = local_agents.path_env()
            env["BRIDGE_STATE_DIR"] = str(self.state_dir)
            env["AGENT_OFFICE_PROMPT"] = prompt
            env["AGENT_OFFICE_WORKSPACE"] = str(repo)
            env["AGENT_OFFICE_PERMISSION_MODE"] = permission_mode
            if test_command:
                env["AGENT_OFFICE_TEST_COMMAND"] = test_command
            extra_env = body.get("env")
            if isinstance(extra_env, dict):
                for key, value in extra_env.items():
                    key = str(key)
                    if re.match(r"^AGENT_OFFICE_[A-Z0-9_]+$", key):
                        env[key] = str(value)[:4000]
            try:
                with open(log_path, "wb") as log:
                    proc = subprocess.Popen(
                        command, cwd=str(worktree), env=env, stdout=log,
                        stderr=subprocess.STDOUT, start_new_session=True)
                run["pid"] = proc.pid
                self._save()
            except Exception as exc:
                run["status"] = "failed"
                run["failReason"] = "runner_start_failed"
                run["autoError"] = str(exc)[:300]
                self._save()
                try:
                    self._git(repo, "worktree", "remove", "--force", str(worktree))
                except Exception:
                    pass
                raise CodeWorkspaceError(
                    "could not start runner: " + str(exc)[:300], "runner_start_failed", 500)
            public = self._public_run(run)
            if permission == "auto" and auto_callback:
                threading.Thread(
                    target=self._auto_watch, args=(run_key, auto_callback),
                    name="ao-code-auto-" + run_key, daemon=True).start()
            return public

    def _reconcile(self, run):
        if not run.get("runnerTaskId"):
            return False
        db_path = agentdb.default_db_path(self.state_dir)
        if not Path(db_path).exists():
            return self._mark_if_runner_gone(run)
        conn = agentdb.connect(db_path)
        try:
            agentdb.init_schema(conn)
            row = conn.execute(
                "SELECT * FROM runs WHERE task_id=? ORDER BY started_at DESC, id DESC LIMIT 1",
                (run["runnerTaskId"],)).fetchone()
        finally:
            conn.close()
        if not row:
            return self._mark_if_runner_gone(run)
        changed = False
        mapping = {
            "runnerRunId": row["id"],
            "status": row["status"],
            "exitCode": row["exit_code"],
            "diffHash": row["diff_hash"],
            "testOutputHash": row["test_output_hash"],
            "reviewReason": row["review_reason"] or "",
            "failReason": row["fail_reason"] or "",
            "headCommit": row["head_commit"] or "",
            "startedAt": row["started_at"] or run.get("startedAt") or "",
            "endedAt": row["ended_at"] or "",
            "mergedAt": row["merged_at"] or "",
        }
        for key, value in mapping.items():
            if run.get(key) != value:
                run[key] = value
                changed = True
        if run.get("status") == "done" and not run.get("committedAt"):
            run["committedAt"] = row["merged_at"] or _now()
            run["mergeCommit"] = row["head_commit"] or ""
            changed = True
        if changed:
            run["updatedAt"] = _now()
        return changed

    def _mark_if_runner_gone(self, run):
        if run.get("status") not in ("starting", "queued", "running"):
            return False
        pid = int(run.get("pid") or 0)
        if pid:
            try:
                os.kill(pid, 0)
            except OSError:
                run["status"] = "failed"
                run["failReason"] = "runner_exited_without_run"
                run["endedAt"] = _now()
                return True
        return False

    def get_run(self, run_id):
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            changed = self._reconcile(run)
            if changed:
                self._save()
            public = self._public_run(run)
        if public.get("runnerRunId"):
            public["diff"] = self._evidence(public["runnerRunId"], "diff")
            public["testOutput"] = self._evidence(public["runnerRunId"], "test_output")
            public["agentOutput"] = self._evidence(public["runnerRunId"], "agent_output")
            public["logTail"] = self._log_tail(public["agentLog"])
            public["claim"] = self._parse_claim(
                self._evidence(public["runnerRunId"], "claim"))
        else:
            public["diff"] = ""
            public["testOutput"] = ""
            public["agentOutput"] = ""
            public["logTail"] = self._log_tail(public.get("agentLog") or "")
            public["claim"] = {}
        return public

    def _evidence(self, runner_run_id, kind):
        db_path = agentdb.default_db_path(self.state_dir)
        if not Path(db_path).exists():
            return ""
        conn = agentdb.connect(db_path)
        try:
            row = conn.execute(
                "SELECT content FROM run_evidence WHERE run_id=? AND kind=? "
                "ORDER BY created_at DESC LIMIT 1", (runner_run_id, kind)).fetchone()
        finally:
            conn.close()
        return str(row["content"] or "")[:250000] if row else ""

    @staticmethod
    def _log_tail(path, limit=24000):
        try:
            raw = Path(path).read_text("utf-8", "replace") if path else ""
        except OSError:
            return ""
        return raw[-limit:] if len(raw) > limit else raw

    @staticmethod
    def _parse_claim(raw):
        try:
            value = json.loads(raw or "{}")
            return value if isinstance(value, dict) else {}
        except ValueError:
            return {}

    def _public_run(self, run):
        return {
            "id": run.get("id"),
            "workspaceId": run.get("workspaceId"),
            "branch": run.get("branch"),
            "worktree": run.get("worktree"),
            "baseCommit": run.get("baseCommit"),
            "runnerRunId": run.get("runnerRunId") or "",
            "status": run.get("status") or "starting",
            "prompt": run.get("prompt") or "",
            "agentCmd": run.get("agentCmd") or "",
            "testCommand": run.get("testCommand") or "",
            "executor": run.get("executor") or "cli",
            "providerId": run.get("providerId") or "",
            "permission": run.get("permission") or "review",
            "permissionMode": _effective_permission_mode(run),
            "missionId": run.get("missionId") or "",
            "taskId": run.get("taskId") or "",
            "parentRunId": run.get("parentRunId") or "",
            "feedback": run.get("feedback") or "",
            "createdAt": run.get("createdAt") or "",
            "startedAt": run.get("startedAt") or "",
            "endedAt": run.get("endedAt") or "",
            "committedAt": run.get("committedAt") or "",
            "mergeCommit": run.get("mergeCommit") or "",
            "baseMergedAt": run.get("baseMergedAt") or "",
            "baseMergeTarget": run.get("baseMergeTarget") or "",
            "pushedAt": run.get("pushedAt") or "",
            "pushConfirmedAt": run.get("pushConfirmedAt") or "",
            "pushedRemote": run.get("pushedRemote") or "",
            "pushedBranch": run.get("pushedBranch") or "",
            "prUrl": run.get("prUrl") or "",
            "reviewReason": run.get("reviewReason") or "",
            "failReason": run.get("failReason") or "",
            "exitCode": run.get("exitCode"),
            "autoCommittedAt": run.get("autoCommittedAt") or "",
            "autoError": run.get("autoError") or "",
            "log": run.get("log") or "",
            "agentLog": run.get("agentLog") or "",
            "checkpointRef": run.get("checkpointRef") or "",
            "checkpointCommit": run.get("checkpointCommit") or "",
            "checkpointAt": run.get("checkpointAt") or "",
            "continuedBy": run.get("continuedBy") or "",
            "continuedAt": run.get("continuedAt") or "",
            "reviewComments": [
                {
                    "id": comment.get("id") or "",
                    "file": comment.get("file") or "",
                    "line": comment.get("line") if isinstance(comment.get("line"), int) else 0,
                    "side": "old" if comment.get("side") == "old" else "new",
                    "body": comment.get("body") or "",
                    "createdAt": comment.get("createdAt") or "",
                }
                for comment in (run.get("reviewComments") or [])
                if isinstance(comment, dict)
            ],
        }

    def find_by_runner_run(self, runner_run_id):
        with self.lock:
            for run in self.data["runs"]:
                if run.get("runnerRunId") == runner_run_id:
                    return self._public_run(run)
        return None

    def snapshot(self, run_id):
        """Create a hidden checkpoint commit without moving the run's HEAD.

        The commit contains the current worktree state and is referenced under
        ``refs/agent-office/checkpoints/<run>``. It lets the operator continue
        from a reviewed state without committing to the feature branch or
        invalidating the run's approval hashes.
        """
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            self._reconcile(run)
            worktree = Path(run.get("worktree") or "")
            if not worktree.is_dir():
                raise CodeWorkspaceError("worktree is missing", "worktree_missing", 409)
            status = self._git(worktree, "status", "--porcelain")
            head = self._git(worktree, "rev-parse", "HEAD").stdout.strip()
            base_head = str(run.get("baseCommit") or "").strip()
            # An agent may commit its own work, leaving a clean worktree and a
            # HEAD ahead of the run base. That still has a reviewable diff and
            # must be checkpointable; only a clean worktree at the base is
            # genuinely empty.
            if not status.stdout.strip() and (not base_head or head == base_head):
                raise CodeWorkspaceError("run has no changes to checkpoint",
                                         "no_changes", 409)
            # Snapshot through a throw-away index so the run's real index and
            # porcelain/diff hashes remain exactly what the approval bound.
            tmp_index = Path(tempfile.mktemp(prefix="ao-checkpoint-index-"))
            env = os.environ.copy()
            env["GIT_INDEX_FILE"] = str(tmp_index)
            try:
                def git_index(*args):
                    return subprocess.run(
                        ["git", "-C", str(worktree), *args], env=env,
                        capture_output=True, text=True, timeout=30)
                read = git_index("read-tree", "HEAD")
                if read.returncode != 0:
                    raise CodeWorkspaceError("git read-tree failed: " +
                                             (read.stderr or "")[:300],
                                             "checkpoint_failed", 500)
                added = git_index("add", "-A")
                if added.returncode != 0:
                    raise CodeWorkspaceError("git add failed: " +
                                             (added.stderr or "")[:300],
                                             "checkpoint_failed", 500)
                tree = git_index("write-tree")
                if tree.returncode != 0:
                    raise CodeWorkspaceError("git write-tree failed: " +
                                             (tree.stderr or "")[:300],
                                             "checkpoint_failed", 500)
                commit = git_index(
                    "-c", "user.name=Agent Office",
                    "-c", "user.email=agent-office@localhost",
                    "commit-tree", tree.stdout.strip(), "-p", "HEAD",
                    "-m", "agent-office checkpoint " + run_id)
                if commit.returncode != 0:
                    raise CodeWorkspaceError("git commit-tree failed: " +
                                             (commit.stderr or "")[:300],
                                             "checkpoint_failed", 500)
            finally:
                try:
                    tmp_index.unlink()
                except OSError:
                    pass
            ref = "refs/agent-office/checkpoints/" + run_id
            updated = self._git(worktree, "update-ref", ref, commit.stdout.strip())
            if updated.returncode != 0:
                raise CodeWorkspaceError("git update-ref failed: " +
                                         (updated.stderr or "")[:300], "checkpoint_failed", 500)
            run["checkpointRef"] = ref
            run["checkpointCommit"] = commit.stdout.strip()
            run["checkpointAt"] = _now()
            run["updatedAt"] = _now()
            self._save()
            return self._public_run(run)

    def continue_run(self, run_id, body=None, auto_callback=None):
        """Fork a new run from a checkpoint of the selected run."""
        body = body if isinstance(body, dict) else {}
        with self.lock:
            parent = self._find_run(run_id)
            if not parent:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            permission_mode = _effective_permission_mode(parent)
            if "permissionMode" in body:
                permission_mode = _validate_permission_mode(
                    body.get("permissionMode"))
            workspace = self._find_workspace(parent.get("workspaceId") or "")
            if not workspace:
                raise CodeWorkspaceError("workspace not found", "not_found", 404)
            snapshot = self.snapshot(run_id)
            prompt = _text(body.get("prompt"), 12000) or parent.get("prompt") or ""
            feedback = _text(body.get("feedback"), 6000)
            prompt = _compose_prompt(prompt, feedback,
                                     parent.get("reviewComments") or [])
            new_body = {
                "prompt": prompt,
                "parentRunId": run_id,
                "feedback": feedback,
                "base": snapshot.get("checkpointCommit") or snapshot.get("checkpointRef"),
                "executor": parent.get("executor") or "cli",
                "providerId": parent.get("providerId") or "",
                "agentCmd": parent.get("agentCmd") or "",
                "testCommand": parent.get("testCommand") or "",
                "permission": parent.get("permission") or "review",
                "permissionMode": permission_mode,
                "missionId": parent.get("missionId") or "",
                "taskId": parent.get("taskId") or "",
            }
            new_body.update({key: value for key, value in body.items()
                             if key in ("executor", "providerId", "agentCmd",
                                        "testCommand", "permission") and value})
            created = self.start_run(workspace["id"], new_body,
                                     auto_callback=auto_callback)
            parent["continuedBy"] = created.get("id")
            parent["continuedAt"] = _now()
            self._save()
            return {"run": created, "parentId": run_id,
                    "checkpoint": snapshot.get("checkpointCommit") or ""}

    def add_comment(self, run_id, body=None):
        """Attach a line-anchored review comment to a Code Workspace run."""
        body = body if isinstance(body, dict) else {}
        file_name = _text(body.get("file"), 500)
        if (not file_name or file_name.startswith(("/", "\\"))
                or "\x00" in file_name or "\n" in file_name or "\r" in file_name
                or any(part in ("", ".", "..") for part in
                       file_name.replace("\\", "/").split("/"))):
            raise CodeWorkspaceError(
                "comment file must be a relative repository path", "bad_comment", 400)
        try:
            line = int(body.get("line"))
        except (TypeError, ValueError):
            line = -1
        if line < 0 or line > 1000000:
            raise CodeWorkspaceError("comment line is invalid", "bad_comment", 400)
        text = _text(body.get("body"), 2000)
        if not text:
            raise CodeWorkspaceError("comment body is required", "bad_comment", 400)
        side = "old" if str(body.get("side") or "") == "old" else "new"
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            comments = run.get("reviewComments")
            if not isinstance(comments, list):
                comments = []
                run["reviewComments"] = comments
            if len(comments) >= 100:
                raise CodeWorkspaceError("too many review comments", "too_many_comments", 409)
            comments.append({
                "id": "rc-" + uuid.uuid4().hex[:10],
                "file": file_name,
                "line": line,
                "side": side,
                "body": text,
                "createdAt": _now(),
            })
            run["updatedAt"] = _now()
            self._save()
            return self._public_run(run)

    def delete_comment(self, run_id, comment_id):
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            comments = run.get("reviewComments")
            if not isinstance(comments, list):
                comments = []
            kept = [comment for comment in comments
                    if not isinstance(comment, dict) or comment.get("id") != comment_id]
            if len(kept) == len(comments):
                raise CodeWorkspaceError("comment not found", "not_found", 404)
            run["reviewComments"] = kept
            run["updatedAt"] = _now()
            self._save()
            return self._public_run(run)

    def get_workspace(self, workspace_id):
        with self.lock:
            workspace = self._find_workspace(workspace_id)
            return dict(workspace) if workspace else None

    def mark_merged(self, run_id, branch=""):
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            run["baseMergedAt"] = _now()
            run["baseMergeTarget"] = str(branch or "")
            run["updatedAt"] = _now()
            self._save()
            return self._public_run(run)

    def mark_committed(self, run_id, merge_commit=""):
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            run["committedAt"] = _now()
            run["mergeCommit"] = str(merge_commit or "")
            run["status"] = "done"
            run["updatedAt"] = _now()
            self._save()
            return self._public_run(run)

    # ------------------------------------------------------------- auto mode

    def _auto_watch(self, run_key, callback):
        deadline = time.time() + 3600
        while time.time() < deadline:
            with self.lock:
                run = self._find_run(run_key)
                if not run:
                    return
                try:
                    self._reconcile(run)
                except Exception:
                    pass
                status = run.get("status")
                if status in ("failed", "done"):
                    return
                if status == "waiting_approval":
                    if run.get("reviewReason"):
                        run["autoError"] = "gates require human review: " + run["reviewReason"]
                        self._save()
                        return
                    runner_run_id = run.get("runnerRunId") or ""
                    self._save()
                else:
                    runner_run_id = ""
            if status == "waiting_approval" and runner_run_id:
                try:
                    result, payload = callback(runner_run_id)
                except Exception as exc:
                    with self.lock:
                        run = self._find_run(run_key)
                        if run:
                            run["autoError"] = str(exc)[:300]
                            self._save()
                    return
                with self.lock:
                    run = self._find_run(run_key)
                    if run:
                        if result == 200:
                            run["autoCommittedAt"] = _now()
                            run["committedAt"] = _now()
                            run["mergeCommit"] = str((payload or {}).get("mergeCommit") or "")
                            run["status"] = "done"
                        else:
                            run["autoError"] = str((payload or {}).get("error") or
                                                   "auto-commit failed")[:300]
                        run["updatedAt"] = _now()
                        self._save()
                return
            time.sleep(1.0)

    # ----------------------------------------------------------- git actions

    def push_run(self, run_id, body=None):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            if body.get("confirm") is not True:
                raise CodeWorkspaceError(
                    "push requires explicit confirmation (confirm=true)",
                    "push_confirmation_required", 409)
            self._reconcile(run)
            if not run.get("committedAt"):
                raise CodeWorkspaceError(
                    "commit the approved run before pushing", "not_committed", 409)
            worktree = Path(run.get("worktree") or "")
            if not worktree.is_dir():
                raise CodeWorkspaceError("worktree is missing", "worktree_missing", 409)
            remote = _safe_remote(body.get("remote") or "origin")
            branch = str(run.get("branch") or "")
            check = self._git(worktree, "remote", "get-url", remote)
            if check.returncode != 0:
                raise CodeWorkspaceError(
                    "remote not found: " + remote, "no_remote", 409)
            result = self._git(worktree, "push", "-u", remote, branch, timeout=180)
            if result.returncode != 0:
                raise CodeWorkspaceError(
                    "git push failed: " + (result.stderr or result.stdout or "")[:500],
                    "push_failed", 409)
            pushed_at = _now()
            run["pushedAt"] = pushed_at
            run["pushConfirmedAt"] = pushed_at
            run["pushedRemote"] = remote
            run["pushedBranch"] = branch
            run["updatedAt"] = _now()
            self._save()
            return {"run": self._public_run(run),
                    "output": (result.stdout or result.stderr or "")[-2000:]}

    def pr_run(self, run_id, body=None):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            self._reconcile(run)
            if not run.get("pushedAt"):
                raise CodeWorkspaceError(
                    "push the branch before opening a pull request", "not_pushed", 409)
            gh = shutil.which("gh")
            if not gh:
                raise CodeWorkspaceError(
                    "GitHub CLI (gh) is not installed; push the branch and open the PR manually",
                    "gh_missing", 409)
            worktree = Path(run.get("worktree") or "")
            if not worktree.is_dir():
                raise CodeWorkspaceError("worktree is missing", "worktree_missing", 409)
            title = _text(body.get("title"), 160) or (
                "Agent Office: " + (_text(run.get("prompt"), 100) or run_id))
            body_text = _text(body.get("body"), 8000) or (
                "Created from Agent Office Code Workspace.\n\n"
                "Run: `%s`\nBranch: `%s`" % (run_id, run.get("branch") or ""))
            command = [gh, "pr", "create", "--title", title, "--body", body_text,
                       "--head", str(run.get("branch") or "")]
            base = _safe_ref(body.get("base"))
            if base and base != "HEAD":
                command.extend(["--base", base])
            if body.get("draft"):
                command.append("--draft")
            result = self._git(worktree, "rev-parse", "--show-toplevel")
            if result.returncode != 0:
                raise CodeWorkspaceError("worktree is not a Git repository", "not_git", 409)
            try:
                proc = subprocess.run(
                    command, cwd=str(worktree), capture_output=True, text=True,
                    timeout=180)
            except (OSError, subprocess.TimeoutExpired) as exc:
                raise CodeWorkspaceError("gh pr create failed: " + str(exc)[:300],
                                         "pr_failed", 500)
            if proc.returncode != 0:
                raise CodeWorkspaceError(
                    "gh pr create failed: " + (proc.stderr or proc.stdout or "")[:500],
                    "pr_failed", 409)
            url = ""
            match = re.search(r"https://[^\s]+/pull/\d+", proc.stdout or "")
            if match:
                url = match.group(0)
            run["prUrl"] = url
            run["updatedAt"] = _now()
            self._save()
            return {"run": self._public_run(run), "url": url,
                    "output": (proc.stdout or proc.stderr or "")[-2000:]}
