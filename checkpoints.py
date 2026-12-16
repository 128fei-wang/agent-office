#!/usr/bin/env python3
"""Run 级工作树检查点与回溯。

检查点只写入私有 Git 引用，不移动 HEAD/分支，也不产生可见提交历史；
恢复时通过 ``git read-tree --reset -u`` 把工作区与 index 对齐到检查点树，
同时保留 HEAD/分支，并先把当前状态自动保存为 safety 检查点。
"""
from __future__ import annotations

import datetime
import errno
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import threading
from pathlib import Path


MAX_CHECKPOINTS_PER_RUN = 30
LABEL_MAX = 120
AUDIT_LIMIT = 200
FILES_SUMMARY_LIMIT = 200
GIT_TIMEOUT = 30
DEFAULT_LABEL = "手动检查点"
SAFETY_LABEL = "恢复前自动保存"

ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$")
REF_PREFIX = "refs/agent-office/checkpoints"
DISPATCH_ACTIVE = ("queued", "starting", "running")
CODE_RUN_TERMINAL = (
    "done", "waiting_approval", "committed", "failed", "stopped")
FILE_STATUS = {
    "A": "added",
    "M": "modified",
    "D": "deleted",
    "T": "typechanged",
}

_CREDENTIAL_RE = re.compile(
    r"(?i)(?:bearer\s+)[A-Za-z0-9._~+/=-]+|"
    r"(?:sk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{6,}|"
    r"(?:token|secret|password|api[_-]?key)=([^&\s]+)")


class CheckpointError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400,
                 details=None):
        super().__init__(message)
        self.code = code
        self.status = status
        self.details = details if isinstance(details, dict) else {}


def _now():
    return datetime.datetime.now(
        datetime.timezone.utc).replace(microsecond=0).isoformat().replace(
            "+00:00", "Z")


def redact_text(value, limit=300):
    """移除常见凭据形态并限制长度，用于错误与审计字段。"""
    text = _CREDENTIAL_RE.sub(
        lambda match: match.group(0).split("=")[0] + "=[redacted]"
        if "=" in match.group(0) else "[redacted]",
        str(value or ""))
    return text.replace("\x00", "")[:limit]


def _safe_source(value):
    source = redact_text(str(value or "").strip(), 160)
    return source or "browser"


def _validate_id(value, name):
    if not isinstance(value, str) or not ID_RE.fullmatch(value):
        raise CheckpointError(
            "%s must use letters, digits, underscore or hyphen "
            "(max 120 chars)" % name,
            "bad_id", 400)
    return value


def _validate_label(value):
    if value is None:
        return DEFAULT_LABEL
    if not isinstance(value, str):
        raise CheckpointError(
            "label must be a string up to %d characters" % LABEL_MAX,
            "bad_label", 400)
    label = value.strip()
    if not label:
        return DEFAULT_LABEL
    if "\x00" in label or len(label) > LABEL_MAX:
        raise CheckpointError(
            "label must be up to %d characters" % LABEL_MAX,
            "bad_label", 400)
    return label


def _positive_int(value, default):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return number if number > 0 else default


def _resolved_path(value):
    try:
        return Path(str(value or "")).expanduser().resolve()
    except OSError:
        return Path(str(value or "")).expanduser()


def active_run_reason(run, dispatches=None, code_workspaces=None):
    """返回 run 的忙碌原因；空闲返回空字符串。

    已完成/失败/停止的 dispatch 不视为活跃。若 dispatch 状态仍为 active，
    但对应 code run 的进程已经退出且状态为终态，也按空闲处理，避免把
    尚未结算的历史 dispatch 误判为正在写入 worktree。
    """
    run = run if isinstance(run, dict) else {}
    if run.get("removed"):
        return ""
    mode = str(run.get("mode") or "").strip().lower()
    coordinator_status = str(
        run.get("coordinatorStatus") or "").strip().lower()
    if (mode == "coordinator" and
            (bool(run.get("coordinatorSessionActive")) or
             coordinator_status in ("working", "waking"))):
        return "active_coordinator"
    for dispatch in dispatches or []:
        if not isinstance(dispatch, dict) or dispatch.get("removed"):
            continue
        if (dispatch.get("fenced") or dispatch.get("abandoned") or
                dispatch.get("released") or dispatch.get("releasedAt")):
            continue
        status = str(dispatch.get("status") or "").strip().lower()
        if status not in DISPATCH_ACTIVE:
            continue
        code_run_id = str(dispatch.get("codeRunId") or "").strip()
        if code_run_id and code_workspaces is not None:
            try:
                liveness = code_workspaces.process_liveness(code_run_id)
            except Exception:
                liveness = None
            if isinstance(liveness, dict):
                state = str(liveness.get("state") or "").strip().lower()
                code_status = str(
                    liveness.get("status") or "").strip().lower()
                if state == "exited" and code_status in CODE_RUN_TERMINAL:
                    continue
        return "active_dispatch:" + str(dispatch.get("id") or "")
    return ""


class CheckpointStore:
    """持久化检查点元数据，并负责私有 Git 引用的快照与恢复。"""

    def __init__(self, state_dir, orchestration=None, code_workspaces=None,
                 audit_limit=None):
        self.state_dir = Path(state_dir).expanduser()
        self.file = self.state_dir / "checkpoints.json"
        self.orchestration = orchestration
        self.code_workspaces = code_workspaces
        self.lock = threading.RLock()
        self.audit_limit = _positive_int(audit_limit, AUDIT_LIMIT)
        self._save_version = 0
        self.data = self._load()

    # ---------------------------------------------------------------- 存储

    def _empty(self):
        return {"version": 1, "checkpoints": [], "audit": []}

    def _load(self):
        try:
            raw = json.loads(self.file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return self._empty()
        if not isinstance(raw, dict):
            return self._empty()
        out = self._empty()
        rows = raw.get("checkpoints")
        if isinstance(rows, list):
            for item in rows:
                row = self._normalize_checkpoint(item)
                if row:
                    out["checkpoints"].append(row)
        audit = raw.get("audit")
        if isinstance(audit, list):
            out["audit"] = [
                self._normalize_audit(item) for item in audit
                if isinstance(item, dict)
            ][-self.audit_limit:]
        return out

    def _normalize_checkpoint(self, item):
        if not isinstance(item, dict):
            return None
        cp_id = str(item.get("id") or "")
        run_id = str(item.get("runId") or "")
        if not ID_RE.fullmatch(cp_id) or not ID_RE.fullmatch(run_id):
            return None
        kind = str(item.get("kind") or "manual").strip().lower()
        if kind not in ("manual", "safety"):
            kind = "manual"
        files = []
        raw_files = item.get("files")
        if isinstance(raw_files, list):
            for entry in raw_files[:FILES_SUMMARY_LIMIT]:
                if isinstance(entry, dict):
                    path = str(entry.get("path") or "")[:1000]
                    status = str(entry.get("status") or "modified")[:20]
                    if path:
                        files.append({"path": path, "status": status})
        try:
            file_count = max(0, int(item.get("fileCount") or 0))
        except (TypeError, ValueError):
            file_count = len(files)
        return {
            "id": cp_id,
            "runId": run_id,
            "label": str(item.get("label") or DEFAULT_LABEL)[:LABEL_MAX],
            "kind": kind,
            "createdAt": str(item.get("createdAt") or ""),
            "head": str(item.get("head") or ""),
            "commit": str(item.get("commit") or ""),
            "branch": str(item.get("branch") or "")[:200],
            "ref": str(item.get("ref") or self._checkpoint_ref(
                run_id, cp_id)),
            "fileCount": file_count,
            "files": files,
            "restoredAt": str(item.get("restoredAt") or ""),
        }

    def _normalize_audit(self, item):
        return {
            "at": str(item.get("at") or ""),
            "action": str(item.get("action") or "")[:40],
            "runId": str(item.get("runId") or ""),
            "checkpointId": str(item.get("checkpointId") or ""),
            "kind": str(item.get("kind") or "")[:20],
            "source": redact_text(item.get("source"), 160) or "browser",
            "safetyCheckpointId": str(
                item.get("safetyCheckpointId") or ""),
        }

    def _save(self):
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.lock:
            self._save_version += 1
            version = self._save_version
            payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(self.state_dir), prefix=".checkpoints-", suffix=".json")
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

    def _append_audit_locked(self, action, run_id, checkpoint_id="",
                             kind="", source="browser",
                             safety_checkpoint_id=""):
        self.data["audit"].append({
            "at": _now(),
            "action": str(action or "")[:40],
            "runId": run_id,
            "checkpointId": checkpoint_id,
            "kind": kind,
            "source": _safe_source(source),
            "safetyCheckpointId": safety_checkpoint_id,
        })
        if len(self.data["audit"]) > self.audit_limit:
            self.data["audit"] = self.data["audit"][-self.audit_limit:]

    def _public_checkpoint(self, row):
        return {
            "id": row.get("id") or "",
            "runId": row.get("runId") or "",
            "label": row.get("label") or DEFAULT_LABEL,
            "kind": row.get("kind") or "manual",
            "createdAt": row.get("createdAt") or "",
            "head": row.get("head") or "",
            "commit": row.get("commit") or "",
            "branch": row.get("branch") or "",
            "ref": row.get("ref") or self._checkpoint_ref(
                row.get("runId") or "", row.get("id") or ""),
            "fileCount": int(row.get("fileCount") or 0),
            "files": [
                {"path": item.get("path") or "",
                 "status": item.get("status") or "modified"}
                for item in (row.get("files") or [])
                if isinstance(item, dict)
            ],
            "restoredAt": row.get("restoredAt") or "",
        }

    @staticmethod
    def _checkpoint_ref(run_id, checkpoint_id):
        return "%s/%s/%s" % (REF_PREFIX, run_id, checkpoint_id)

    # -------------------------------------------------------------- 查询与状态

    def _require_run(self, run_id):
        _validate_id(run_id, "runId")
        if not self.orchestration:
            raise CheckpointError(
                "orchestration is not available", "no_orchestration", 503)
        with self.orchestration.lock:
            run = self.orchestration._run(run_id)
            if not run:
                raise CheckpointError("run not found", "not_found", 404)
            return dict(run)

    def _dispatches_for_run(self, run_id):
        if not self.orchestration:
            return []
        with self.orchestration.lock:
            return [
                dict(row)
                for row in (self.orchestration.data.get("dispatches") or [])
                if row.get("runId") == run_id and not row.get("removed")
            ]

    def _all_runs_and_dispatches(self):
        if not self.orchestration:
            return [], []
        with self.orchestration.lock:
            runs = [
                dict(row)
                for row in (self.orchestration.data.get("runs") or [])
                if not row.get("removed")
            ]
            dispatches = [
                dict(row)
                for row in (self.orchestration.data.get("dispatches") or [])
                if not row.get("removed")
            ]
        return runs, dispatches

    def _find_checkpoint_locked(self, run_id, checkpoint_id):
        _validate_id(checkpoint_id, "checkpointId")
        for row in self.data["checkpoints"]:
            if (row.get("runId") == run_id and
                    row.get("id") == checkpoint_id):
                return row
        return None

    def _run_busy_reason(self, run, dispatches):
        return active_run_reason(run, dispatches, self.code_workspaces)

    def _workspace_for_run(self, run):
        if not self.code_workspaces:
            raise CheckpointError(
                "Code Workspace is not available",
                "worktree_unavailable", 409)
        workspace_id = str(run.get("workspaceId") or "")
        workspace = self.code_workspaces.get_workspace(workspace_id)
        if not workspace:
            raise CheckpointError(
                "run workspace is not available",
                "worktree_unavailable", 409)
        project_mode = (
            workspace.get("projectMode")
            if workspace.get("projectMode") in ("git", "folder") else "git")
        if project_mode == "folder":
            raise CheckpointError(
                "folder projects run in place and have no Git worktree",
                "worktree_unavailable", 409)
        repo = Path(str(workspace.get("path") or "")).expanduser()
        if not repo.is_dir():
            raise CheckpointError(
                "run workspace directory is missing",
                "worktree_unavailable", 409)
        try:
            repo = repo.resolve()
        except OSError:
            raise CheckpointError(
                "could not resolve run workspace",
                "worktree_unavailable", 409)
        return repo

    def _worktree_path_for_dispatch(self, dispatch):
        raw = str((dispatch or {}).get("worktree") or "").strip()
        if raw:
            return raw
        if not self.code_workspaces:
            return ""
        code_run_id = str((dispatch or {}).get("codeRunId") or "").strip()
        if not code_run_id:
            return ""
        try:
            code_run = self.code_workspaces.get_run(code_run_id)
        except Exception:
            return ""
        return str((code_run or {}).get("worktree") or "").strip()

    def _candidate_worktree(self, dispatches):
        for dispatch in reversed(dispatches or []):
            if dispatch.get("removed"):
                continue
            host_id = str(dispatch.get("hostId") or "local").strip().lower()
            if (dispatch.get("remoteJobId") or
                    (host_id and host_id != "local")):
                continue
            if (dispatch.get("projectMode") == "folder" or
                    dispatch.get("worktreeMode") == "folder"):
                continue
            raw = self._worktree_path_for_dispatch(dispatch)
            if raw:
                return raw
        return ""

    def _git_common_dir(self, repo):
        result = self._git(
            repo,
            ["rev-parse", "--path-format=absolute", "--git-common-dir"])
        if result.returncode != 0:
            result = self._git(repo, ["rev-parse", "--git-common-dir"])
        if result.returncode != 0 or not result.stdout.strip():
            return None
        raw = Path(result.stdout.strip()).expanduser()
        if not raw.is_absolute():
            raw = repo / raw
        try:
            return raw.resolve()
        except OSError:
            return raw

    def _registered_worktree_paths(self, repo):
        listed = self._git(repo, ["worktree", "list", "--porcelain"])
        if listed.returncode != 0:
            return set()
        paths = set()
        for line in (listed.stdout or "").splitlines():
            if not line.startswith("worktree "):
                continue
            raw = line[len("worktree "):].strip()
            if raw:
                paths.add(_resolved_path(raw))
        return paths

    def _resolve_run_worktree(self, run, dispatches):
        repo = self._workspace_for_run(run)
        raw = self._candidate_worktree(dispatches)
        if not raw:
            raise CheckpointError(
                "run has no available worktree",
                "worktree_unavailable", 409)
        raw_path = Path(raw).expanduser()
        if not raw_path.is_absolute():
            raise CheckpointError(
                "worktree path must be absolute",
                "worktree_unavailable", 409)
        if raw_path.is_symlink():
            raise CheckpointError(
                "worktree path must not be a symbolic link",
                "worktree_unavailable", 409)
        try:
            path = raw_path.resolve(strict=True)
        except OSError:
            raise CheckpointError(
                "worktree does not exist",
                "worktree_unavailable", 409)
        if not path.is_dir():
            raise CheckpointError(
                "worktree is not a directory",
                "worktree_unavailable", 409)
        if path == repo:
            raise CheckpointError(
                "cannot checkpoint the main repository working tree",
                "worktree_unavailable", 409)
        repo_common = self._git_common_dir(repo)
        if repo_common is None:
            raise CheckpointError(
                "run workspace is not a Git repository",
                "worktree_unavailable", 409)
        inside = self._git(
            path, ["rev-parse", "--is-inside-work-tree"])
        if inside.returncode != 0 or \
                (inside.stdout or "").strip().lower() != "true":
            raise CheckpointError(
                "worktree is not a Git working tree",
                "worktree_unavailable", 409)
        top = self._git(path, ["rev-parse", "--show-toplevel"])
        if top.returncode != 0 or not top.stdout.strip() or \
                _resolved_path(top.stdout.strip()) != path:
            raise CheckpointError(
                "path is not a Git worktree root",
                "worktree_unavailable", 409)
        wt_common = self._git_common_dir(path)
        if wt_common is None or wt_common != repo_common:
            raise CheckpointError(
                "worktree does not belong to the run workspace",
                "worktree_unavailable", 409)
        registered = self._registered_worktree_paths(repo)
        if registered and path not in registered:
            raise CheckpointError(
                "worktree is not registered in the run workspace",
                "worktree_unavailable", 409)
        head_result = self._git(
            path, ["rev-parse", "--verify", "HEAD^{commit}"])
        head = (head_result.stdout or "").strip()
        if head_result.returncode != 0 or not head:
            raise CheckpointError(
                "worktree has no HEAD commit",
                "worktree_unavailable", 409)
        branch_result = self._git(
            path, ["symbolic-ref", "--short", "-q", "HEAD"])
        branch = (
            (branch_result.stdout or "").strip()
            if branch_result.returncode == 0 else "")
        return {
            "path": path,
            "repo": repo,
            "commonDir": repo_common,
            "head": head,
            "branch": branch,
        }

    def _worktree_shared_by(self, run_id, worktree, dispatches):
        """返回共享同一 worktree 的其他活跃 run（不存在则返回 None）。"""
        if not self.orchestration:
            return None
        target = _resolved_path(worktree)
        own_code_runs = {
            str(row.get("codeRunId") or "")
            for row in dispatches
            if row.get("codeRunId")
        }
        runs, all_dispatches = self._all_runs_and_dispatches()
        by_run = {}
        for dispatch in all_dispatches:
            by_run.setdefault(dispatch.get("runId") or "", []).append(dispatch)
        for other in runs:
            other_id = str(other.get("id") or "")
            if not other_id or other_id == run_id:
                continue
            other_dispatches = by_run.get(other_id) or []
            reason = self._run_busy_reason(other, other_dispatches)
            if not reason:
                continue
            for dispatch in other_dispatches:
                raw = self._worktree_path_for_dispatch(dispatch)
                if raw and _resolved_path(raw) == target:
                    return {
                        "runId": other_id,
                        "dispatchId": dispatch.get("id") or "",
                        "reason": reason,
                    }
        if self.code_workspaces:
            try:
                code_runs = self.code_workspaces.list_runs("")
            except Exception:
                code_runs = []
            code_run_to_orchestration = {}
            for dispatch in all_dispatches:
                code_run_id = str(dispatch.get("codeRunId") or "")
                if code_run_id:
                    code_run_to_orchestration[code_run_id] = str(
                        dispatch.get("runId") or "")
            for code_run in code_runs:
                if code_run.get("id") in own_code_runs:
                    continue
                status = str(code_run.get("status") or "").lower()
                if status not in DISPATCH_ACTIVE:
                    continue
                if (code_run.get("worktreeReleasedAt") or
                        code_run.get("worktreeState") == "released"):
                    continue
                raw = str(code_run.get("worktree") or "")
                if raw and _resolved_path(raw) == target:
                    code_run_id = code_run.get("id") or ""
                    return {
                        "runId": code_run_to_orchestration.get(
                            code_run_id, code_run_id),
                        "dispatchId": "",
                        "reason": "active_code_run",
                    }
        return None

    # ---------------------------------------------------------------- Git

    def _git_env(self, index_file=None):
        env = {
            "PATH": os.environ.get(
                "PATH") or "/usr/local/bin:/usr/bin:/bin:/bin",
            "HOME": str(self.state_dir),
            "LANG": "C",
            "LC_ALL": "C",
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_TERMINAL_PROMPT": "0",
        }
        if index_file:
            env["GIT_INDEX_FILE"] = str(index_file)
        for key in ("SYSTEMROOT", "COMSPEC"):
            if os.environ.get(key):
                env[key] = os.environ[key]
        return env

    def _git(self, cwd, args, timeout=GIT_TIMEOUT, index_file=None):
        try:
            return subprocess.run(
                ["git", "-C", str(cwd)] + list(args),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=self._git_env(index_file),
                timeout=timeout,
                shell=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise CheckpointError(
                "git command failed: " + redact_text(str(exc)),
                "checkpoint_git_failed", 500)

    def _snapshot_tree(self, worktree, error_code="checkpoint_create_failed"):
        """用临时 index 生成当前工作树对应的 tree OID。"""
        temp_root = Path(tempfile.mkdtemp(prefix="ao-checkpoint-index-"))
        index_file = temp_root / "index"
        try:
            read = self._git(
                worktree, ["read-tree", "HEAD"], index_file=index_file)
            if read.returncode != 0:
                raise CheckpointError(
                    "git read-tree failed: " +
                    redact_text(read.stderr or read.stdout),
                    error_code, 500)
            added = self._git(
                worktree, ["add", "-A"], index_file=index_file)
            if added.returncode != 0:
                raise CheckpointError(
                    "git add failed: " +
                    redact_text(added.stderr or added.stdout),
                    error_code, 500)
            tree = self._git(
                worktree, ["write-tree"], index_file=index_file)
            if tree.returncode != 0 or not tree.stdout.strip():
                raise CheckpointError(
                    "git write-tree failed: " +
                    redact_text(tree.stderr or tree.stdout),
                    error_code, 500)
            return tree.stdout.strip()
        finally:
            shutil.rmtree(temp_root, ignore_errors=True)

    def _current_index_tree(self, worktree):
        result = self._git(worktree, ["write-tree"])
        if result.returncode != 0 or not result.stdout.strip():
            return ""
        return result.stdout.strip()

    def _files_summary(self, worktree, head, tree):
        result = self._git(
            worktree,
            ["diff-tree", "--no-commit-id", "-r", "--no-renames",
             "--name-status", "-z", head, tree])
        if result.returncode != 0:
            raise CheckpointError(
                "git diff-tree failed: " +
                redact_text(result.stderr or result.stdout),
                "checkpoint_create_failed", 500)
        tokens = (result.stdout or "").split("\x00")
        files = []
        index = 0
        while index + 1 < len(tokens):
            code = tokens[index].strip()
            rel = tokens[index + 1]
            index += 2
            if not code or not rel:
                continue
            files.append({
                "path": rel[:1000],
                "status": FILE_STATUS.get(code[:1], "modified"),
            })
        total = len(files)
        return total, files[:FILES_SUMMARY_LIMIT]

    def _verify_checkpoint_commit(self, worktree, row):
        ref = str(row.get("ref") or self._checkpoint_ref(
            row.get("runId") or "", row.get("id") or ""))
        commit = str(row.get("commit") or "").strip()
        if not commit or not re.fullmatch(r"[0-9a-fA-F]{7,64}", commit):
            raise CheckpointError(
                "checkpoint ref or commit is missing",
                "checkpoint_missing", 409)
        ref_result = self._git(
            worktree, ["rev-parse", "--verify", ref + "^{commit}"])
        if ref_result.returncode != 0:
            raise CheckpointError(
                "checkpoint ref is missing",
                "checkpoint_missing", 409)
        actual = (ref_result.stdout or "").strip()
        if actual != commit:
            raise CheckpointError(
                "checkpoint ref does not match stored metadata",
                "checkpoint_missing", 409)
        commit_result = self._git(
            worktree, ["cat-file", "-e", commit + "^{commit}"])
        if commit_result.returncode != 0:
            raise CheckpointError(
                "checkpoint commit is missing",
                "checkpoint_missing", 409)
        tree_result = self._git(
            worktree, ["rev-parse", commit + "^{tree}"])
        tree = (tree_result.stdout or "").strip()
        if tree_result.returncode != 0 or not tree:
            raise CheckpointError(
                "checkpoint tree is missing",
                "checkpoint_missing", 409)
        return ref, commit, tree

    def _delete_ref(self, cwd, ref):
        result = self._git(cwd, ["update-ref", "-d", ref])
        if result.returncode != 0:
            raise CheckpointError(
                "could not delete checkpoint ref: " +
                redact_text(result.stderr or result.stdout),
                "checkpoint_delete_failed", 500)

    def _delete_ref_best_effort(self, run, dispatches, ref):
        candidates = []
        raw = self._candidate_worktree(dispatches)
        if raw:
            raw_path = Path(raw).expanduser()
            try:
                if not raw_path.is_symlink():
                    candidates.append(raw_path.resolve())
            except OSError:
                pass
        if self.code_workspaces:
            try:
                ws = self.code_workspaces.get_workspace(
                    str(run.get("workspaceId") or ""))
                if ws and ws.get("path"):
                    ws_path = Path(str(ws["path"])).expanduser()
                    if not ws_path.is_symlink():
                        candidates.append(ws_path.resolve())
            except OSError:
                pass
        errors = []
        seen = set()
        for cwd in candidates:
            if str(cwd) in seen:
                continue
            seen.add(str(cwd))
            if not cwd.is_dir():
                continue
            probe = self._git(cwd, ["rev-parse", "--git-dir"])
            if probe.returncode != 0:
                continue
            result = self._git(cwd, ["update-ref", "-d", ref])
            if result.returncode == 0:
                return True
            errors.append(redact_text(result.stderr or result.stdout))
        if errors:
            raise CheckpointError(
                "could not delete checkpoint ref: " + errors[-1],
                "checkpoint_delete_failed", 500)
        return False

    # -------------------------------------------------------- 恢复时的清理

    @staticmethod
    def _relative_parts(value):
        if not isinstance(value, str) or not value or "\x00" in value:
            return None
        if value.startswith("/"):
            return None
        parts = Path(value).parts
        if not parts:
            return None
        for part in parts:
            if part in ("", ".", "..", ".git"):
                return None
        return parts

    def _untracked_paths(self, worktree):
        result = self._git(
            worktree,
            ["ls-files", "--others", "--exclude-standard", "-z"])
        if result.returncode != 0:
            raise CheckpointError(
                "could not list untracked files: " +
                redact_text(result.stderr or result.stdout),
                "checkpoint_restore_failed", 500)
        return [item for item in (result.stdout or "").split("\x00") if item]

    def _unlink_path_no_follow(self, worktree, rel):
        """只在 worktree 内删除文件或符号链接本身，绝不跟随链接。"""
        parts = self._relative_parts(rel)
        if not parts:
            return False
        has_dir_fd = (
            hasattr(os, "supports_dir_fd") and
            os.unlink in os.supports_dir_fd and
            os.open in os.supports_dir_fd)
        if has_dir_fd:
            flags = os.O_RDONLY
            flags |= getattr(os, "O_DIRECTORY", 0)
            flags |= getattr(os, "O_NOFOLLOW", 0)
            root_fd = None
            current_fd = None
            try:
                root_fd = os.open(str(worktree), flags)
                current_fd = os.dup(root_fd)
                for part in parts[:-1]:
                    next_fd = os.open(part, flags, dir_fd=current_fd)
                    if current_fd != root_fd:
                        os.close(current_fd)
                    current_fd = next_fd
                    try:
                        os.stat(".git", dir_fd=current_fd,
                                follow_symlinks=False)
                        return False
                    except FileNotFoundError:
                        pass
                name = parts[-1]
                try:
                    st = os.stat(
                        name, dir_fd=current_fd, follow_symlinks=False)
                except FileNotFoundError:
                    return False
                if stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode):
                    return False
                os.unlink(name, dir_fd=current_fd)
                return True
            except FileNotFoundError:
                return False
            except OSError as exc:
                if getattr(exc, "errno", None) in (
                        errno.ENOENT, errno.ENOTDIR, errno.ELOOP):
                    return False
                raise CheckpointError(
                    "could not remove untracked file " +
                    redact_text(rel, 200) + ": " +
                    redact_text(str(exc)),
                    "checkpoint_restore_failed", 500)
            finally:
                if current_fd is not None and current_fd != root_fd:
                    try:
                        os.close(current_fd)
                    except OSError:
                        pass
                if root_fd is not None:
                    try:
                        os.close(root_fd)
                    except OSError:
                        pass
        current = worktree
        for part in parts[:-1]:
            current = current / part
            try:
                st = os.lstat(current)
            except FileNotFoundError:
                return False
            if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
                return False
            if (current / ".git").exists():
                return False
        target = current / parts[-1]
        try:
            st = os.lstat(target)
        except FileNotFoundError:
            return False
        if stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode):
            return False
        try:
            parent_real = Path(os.path.realpath(str(current)))
            parent_real.relative_to(worktree)
        except (OSError, ValueError):
            return False
        try:
            os.unlink(target)
            return True
        except FileNotFoundError:
            return False
        except OSError as exc:
            raise CheckpointError(
                "could not remove untracked file " +
                redact_text(rel, 200) + ": " +
                redact_text(str(exc)),
                "checkpoint_restore_failed", 500)

    def _clean_untracked(self, worktree):
        for rel in self._untracked_paths(worktree):
            self._unlink_path_no_follow(worktree, rel)

    def _ignored_conflicts(self, worktree, commit):
        """返回目标树会覆盖/删除的当前忽略文件列表。"""
        ignored = self._git(
            worktree,
            ["ls-files", "--others", "--ignored", "--exclude-standard",
             "-z"])
        if ignored.returncode != 0:
            raise CheckpointError(
                "could not inspect ignored files: " +
                redact_text(ignored.stderr or ignored.stdout),
                "checkpoint_restore_failed", 500)
        ignored_paths = [
            item for item in (ignored.stdout or "").split("\x00") if item
        ]
        if not ignored_paths:
            return []
        listed = self._git(
            worktree, ["ls-tree", "-r", "-z", "--name-only", commit])
        if listed.returncode != 0:
            raise CheckpointError(
                "could not inspect checkpoint tree: " +
                redact_text(listed.stderr or listed.stdout),
                "checkpoint_restore_failed", 500)
        target_paths = {
            item for item in (listed.stdout or "").split("\x00") if item
        }
        target_dirs = set()
        for path in target_paths:
            parts = path.split("/")
            for index in range(1, len(parts)):
                target_dirs.add("/".join(parts[:index]))
        conflicts = []
        for rel in ignored_paths:
            parts = rel.split("/")
            ancestor_conflict = any(
                "/".join(parts[:index]) in target_paths
                for index in range(1, len(parts)))
            if (rel in target_paths or rel in target_dirs or
                    ancestor_conflict):
                conflicts.append(rel)
        return conflicts

    # ------------------------------------------------------------ 检查点操作

    def _prune_locked(self, run_id, worktree, protected_ids=None, source=""):
        protected = set(protected_ids or ())
        rows = [
            row for row in self.data["checkpoints"]
            if row.get("runId") == run_id
        ]
        pruned = []
        while len(rows) > MAX_CHECKPOINTS_PER_RUN:
            victim = next(
                (row for row in rows if row.get("id") not in protected),
                None)
            if victim is None:
                break
            rows.remove(victim)
            self.data["checkpoints"].remove(victim)
            pruned.append(victim)
        for victim in pruned:
            ref = str(victim.get("ref") or self._checkpoint_ref(
                run_id, victim.get("id") or ""))
            if worktree is not None:
                try:
                    self._delete_ref(worktree, ref)
                except CheckpointError:
                    # 元数据仍需裁剪到上限；删除失败不阻塞新检查点。
                    pass
            self._append_audit_locked(
                "prune", run_id, victim.get("id") or "",
                kind=victim.get("kind") or "", source=source)
        return pruned

    def _create_checkpoint_locked(self, run, worktree_info, label, kind,
                                  source,
                                  protected_ids=None):
        worktree = worktree_info["path"]
        head = worktree_info["head"]
        branch = worktree_info["branch"]
        tree = self._snapshot_tree(worktree)
        commit_message = "agent-office checkpoint " + (
            "safety" if kind == "safety" else "manual")
        commit_result = self._git(
            worktree,
            ["-c", "user.name=Agent Office",
             "-c", "user.email=agent-office@localhost",
             "commit-tree", tree, "-p", head, "-m", commit_message])
        if commit_result.returncode != 0 or \
                not (commit_result.stdout or "").strip():
            raise CheckpointError(
                "git commit-tree failed: " +
                redact_text(commit_result.stderr or commit_result.stdout),
                "checkpoint_create_failed", 500)
        commit = commit_result.stdout.strip()
        existing_ids = {
            row.get("id") for row in self.data["checkpoints"]
            if row.get("runId") == run["id"]
        }
        cp_id = ""
        while not cp_id or cp_id in existing_ids:
            cp_id = "cp-" + os.urandom(6).hex()
        ref = self._checkpoint_ref(run["id"], cp_id)
        updated = self._git(worktree, ["update-ref", ref, commit])
        if updated.returncode != 0:
            raise CheckpointError(
                "git update-ref failed: " +
                redact_text(updated.stderr or updated.stdout),
                "checkpoint_create_failed", 500)
        file_count, files = self._files_summary(worktree, head, tree)
        now = _now()
        row = {
            "id": cp_id,
            "runId": run["id"],
            "label": label,
            "kind": kind,
            "createdAt": now,
            "head": head,
            "commit": commit,
            "branch": branch,
            "ref": ref,
            "fileCount": file_count,
            "files": files,
            "restoredAt": "",
        }
        self.data["checkpoints"].append(row)
        self._append_audit_locked(
            "create", run["id"], cp_id, kind=kind, source=source)
        self._prune_locked(
            run["id"], worktree, protected_ids=protected_ids, source=source)
        self._save()
        return row

    def list_checkpoints(self, run_id):
        with self.lock:
            self._require_run(run_id)
            rows = [
                row for row in self.data["checkpoints"]
                if row.get("runId") == run_id
            ]
            rows.reverse()
            audit = [
                dict(entry) for entry in self.data["audit"]
                if entry.get("runId") == run_id
            ]
            return {
                "runId": run_id,
                "checkpoints": [
                    self._public_checkpoint(row) for row in rows
                ],
                "limits": {
                    "max": MAX_CHECKPOINTS_PER_RUN,
                    "labelMax": LABEL_MAX,
                },
                "audit": audit,
            }

    def create_checkpoint(self, run_id, label=None, source="browser"):
        with self.lock:
            run = self._require_run(run_id)
            label = _validate_label(label)
            dispatches = self._dispatches_for_run(run_id)
            busy = self._run_busy_reason(run, dispatches)
            if busy:
                raise CheckpointError(
                    "run has active workers or coordinator",
                    "run_busy", 409,
                    {"reason": busy})
            worktree_info = self._resolve_run_worktree(run, dispatches)
            row = self._create_checkpoint_locked(
                run, worktree_info, label, "manual", source)
            return self._public_checkpoint(row)

    def restore_checkpoint(self, run_id, checkpoint_id, source="browser"):
        with self.lock:
            run = self._require_run(run_id)
            _validate_id(checkpoint_id, "checkpointId")
            row = self._find_checkpoint_locked(run_id, checkpoint_id)
            if not row:
                raise CheckpointError(
                    "checkpoint not found", "not_found", 404)
            dispatches = self._dispatches_for_run(run_id)
            busy = self._run_busy_reason(run, dispatches)
            if busy:
                raise CheckpointError(
                    "run has active workers or coordinator",
                    "run_busy", 409,
                    {"reason": busy})
            worktree_info = self._resolve_run_worktree(run, dispatches)
            shared = self._worktree_shared_by(
                run_id, worktree_info["path"], dispatches)
            if shared:
                raise CheckpointError(
                    "worktree is in use by another active run: " +
                    str(shared.get("runId") or ""),
                    "worktree_shared", 409,
                    shared)
            worktree = worktree_info["path"]
            _ref, commit, target_tree = self._verify_checkpoint_commit(
                worktree, row)
            conflicts = self._ignored_conflicts(worktree, commit)
            if conflicts:
                raise CheckpointError(
                    "restore would overwrite ignored file(s): " +
                    ", ".join(redact_text(item, 160)
                              for item in conflicts[:5]),
                    "worktree_conflict", 409,
                    {"files": conflicts[:20]})
            current_head = worktree_info["head"]
            current_tree = self._snapshot_tree(
                worktree, error_code="checkpoint_restore_failed")
            current_index_tree = self._current_index_tree(worktree)
            differs = (
                current_head != str(row.get("head") or "") or
                current_tree != target_tree or
                current_index_tree != target_tree)
            safety_public = None
            safety_id = ""
            if differs:
                safety_row = self._create_checkpoint_locked(
                    run, worktree_info, SAFETY_LABEL,
                    "safety", source, protected_ids={checkpoint_id})
                safety_id = safety_row.get("id") or ""
                safety_public = self._public_checkpoint(safety_row)
            read_tree = self._git(
                worktree, ["read-tree", "--reset", "-u", commit])
            if read_tree.returncode != 0:
                raise CheckpointError(
                    "could not restore checkpoint tree: " +
                    redact_text(read_tree.stderr or read_tree.stdout),
                    "checkpoint_restore_failed", 500)
            self._clean_untracked(worktree)
            index_tree = self._current_index_tree(worktree)
            if index_tree != target_tree:
                raise CheckpointError(
                    "restored index does not match checkpoint tree",
                    "checkpoint_restore_failed", 500)
            diff = self._git(worktree, ["diff", "--quiet", "--"])
            if diff.returncode != 0:
                raise CheckpointError(
                    "restored worktree does not match checkpoint tree",
                    "checkpoint_restore_failed", 500)
            now = _now()
            row["restoredAt"] = now
            self._append_audit_locked(
                "restore", run_id, checkpoint_id,
                kind=row.get("kind") or "",
                source=source, safety_checkpoint_id=safety_id)
            self._save()
            head_result = self._git(
                worktree, ["rev-parse", "--verify", "HEAD^{commit}"])
            head = (
                (head_result.stdout or "").strip()
                if head_result.returncode == 0 else current_head)
            return {
                "restored": self._public_checkpoint(row),
                "safetyCheckpoint": safety_public,
                "head": head or current_head,
            }

    def delete_checkpoint(self, run_id, checkpoint_id, source="browser"):
        with self.lock:
            run = self._require_run(run_id)
            _validate_id(checkpoint_id, "checkpointId")
            row = self._find_checkpoint_locked(run_id, checkpoint_id)
            if not row:
                raise CheckpointError(
                    "checkpoint not found", "not_found", 404)
            dispatches = self._dispatches_for_run(run_id)
            ref = str(row.get("ref") or self._checkpoint_ref(
                run_id, checkpoint_id))
            self._delete_ref_best_effort(run, dispatches, ref)
            self.data["checkpoints"].remove(row)
            self._append_audit_locked(
                "delete", run_id, checkpoint_id,
                kind=row.get("kind") or "", source=source)
            self._save()
            return {"deleted": True}
